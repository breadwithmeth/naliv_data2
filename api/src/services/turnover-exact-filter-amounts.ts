import type ExcelJS from "exceljs";
import { getTurnoverAmount, type Decimal } from "./turnover-decimal.js";
import { previewUnitKey } from "./turnover-scope-totals.js";
import type { TurnoverStandardReport } from "./turnover-types.js";

type Measure = "cost" | "excess" | "purchase" | "revenue" | "quantity";
type Width = { places: number; limbs: number };
const DIGITS = 6, BASE = 10 ** DIGITS;
type Limit = { integers: number; places: number; count: number };
const widths = new WeakMap<TurnoverStandardReport, Record<Measure, Width[]>>();

// Most reports need no extra columns. Bound every possible subset by the number
// of positions times the largest absolute operand, not the (possibly cancelled) net.
function reportWidths(report: TurnoverStandardReport) {
  const cached = widths.get(report);
  if (cached) return cached;
  const costLimit: Limit = { integers: 0, places: 0, count: report.rows.length };
  const excessLimit: Limit = { integers: 0, places: 0, count: report.rows.length };
  const purchaseLimit: Limit = { integers: 0, places: 0, count: report.rows.length };
  const revenueLimit: Limit = { integers: 0, places: 0, count: report.rows.length };
  const unitLimits = new Map<string | null, Limit>();
  const include = (size: Limit, value: Decimal | null, carry = 0) => {
    if (!value || value.isZero()) return;
    size.integers = Math.max(size.integers, value.e + 1 + carry);
    size.places = Math.max(size.places, value.decimalPlaces());
  };
  for (const row of report.rows) {
    const key = previewUnitKey(row);
    let limit = unitLimits.get(key);
    if (!limit) unitLimits.set(key, limit = { integers: 0, places: 0, count: 0 });
    limit.count++;
    if (key !== null) include(limit, getTurnoverAmount(row.periodSales, "quantity"));
    include(purchaseLimit, getTurnoverAmount(row, "purchaseCost"));
    include(revenueLimit, getTurnoverAmount(row.periodSales, "revenue"));
    const cost = getTurnoverAmount(row.periodSales, "cost");
    if (cost !== null) {
      include(costLimit, cost);
      const closing = getTurnoverAmount(row, "closingCost");
      if (closing?.gt(0) && closing.gt(cost)) {
        // Positive excess never exceeds closing stock. Subtracting positive
        // sales can nevertheless add fractional places to the result.
        include(excessLimit, closing);
        if (cost.gt(0)) excessLimit.places = Math.max(excessLimit.places, cost.decimalPlaces());
      }
    } else {
      // A partial period amount can sum all its known daily costs.
      const carry = Math.ceil(Math.log10(Math.max(1, row.daily.length)));
      for (const day of row.daily) include(costLimit, getTurnoverAmount(day, "salesCost"), carry);
    }
  }
  const width = ({ integers, places, count }: Limit): Width => {
    const carry = Math.ceil(Math.log10(Math.max(1, count)));
    const digits = Math.max(1, integers) + carry + places;
    return { places, limbs: digits > 15 ? Math.ceil(digits / DIGITS) : 0 };
  };
  const result = { cost: [width(costLimit)], excess: [width(excessLimit)], purchase: [width(purchaseLimit)], revenue: [width(revenueLimit)], quantity: Array.from(unitLimits.values(), width) };
  widths.set(report, result);
  return result;
}

/** Excel adds each signed six-digit limb exactly: even 1,048,576 rows fit in 13 digits.
 * Products share a limb bank; summary rows use separate scratch columns. */
export class TurnoverExactFilterAmounts {
  private readonly sizes: readonly Width[];
  private readonly starts: number[] = [];
  readonly nextColumn: number;

  constructor(sheet: ExcelJS.Worksheet, private readonly firstColumn: number, report: TurnoverStandardReport,
    private readonly measure: Measure = "cost") {
    this.sizes = reportWidths(report)[measure];
    let column = firstColumn;
    for (const { limbs } of this.sizes) column = Math.max(column, firstColumn + limbs);
    for (const { limbs } of this.sizes) {
      this.starts.push(column);
      if (limbs) column += 3 * limbs + 14;
    }
    this.nextColumn = column;
    for (let col = firstColumn; col < this.nextColumn; col++) sheet.getColumn(col).hidden = true;
  }

  usesLimbs(slot = 0) { return (this.sizes[slot]?.limbs ?? 0) > 0; }
  places(slot = 0) { return this.sizes[slot]?.places ?? 0; }

  product(row: ExcelJS.Row, amount: Decimal, slot = 0) {
    if (!this.usesLimbs(slot) || amount.isZero()) return;
    const { places } = this.sizes[slot]!;
    const sign = amount.isNegative() ? -1 : 1;
    const digits = amount.abs().toFixed(places).replace(".", "");
    for (let end = digits.length, i = 0; end > 0; end -= DIGITS, i++) {
      const word = Number(digits.slice(Math.max(0, end - DIGITS), end));
      if (word) row.getCell(this.firstColumn + i).value = sign * word;
    }
  }

  /** Sum each limb once. Keep the raw result exact; round only the separate
   * display text used when the raw amount is too precise to store as a number. */
  formula(row: ExcelJS.Row, first: number, last: number, slot: number, eligible: string) {
    const { limbs: n, places } = this.sizes[slot]!;
    if (!n) throw new Error("Exact subtotal requires a digit range");
    const start = this.starts[slot]!;
    const ref = (i: number) => `$${row.worksheet.getColumn(start + i).letter}$${row.number}`;
    const set = (i: number, formula: string) => { row.getCell(start + i).value = { formula }; return ref(i); };
    const sign = `${ref(n - 1)}<0`;
    for (let i = 0; i < n; i++) {
      const letter = row.worksheet.getColumn(this.firstColumn + i).letter;
      const range = `$${letter}$${first}:$${letter}$${last}`;
      const subtotal = `SUMIFS(${range},${eligible})`;
      const carry = i ? `INT(${ref(i - 1)}/${BASE})` : "0";
      set(i, `${subtotal}+${carry}`);
      // Undo the signed carry before normalizing the magnitude. Handles mixed
      // sales/returns, arbitrary borrows and an exact zero after cancellation.
      const signedWord = `${ref(i)}-${carry}`;
      set(n + i, `IF(${sign},-(${signedWord}),${signedWord})${i ? `+INT(${ref(n + i - 1)}/${BASE})` : ""}`);
    }
    let digits = "";
    for (let i = n - 1; i >= 0; i--) {
      const word = `TEXT(MOD(${ref(n + i)},${BASE}),"000000")`;
      digits = set(2 * n + i, digits ? `${digits}&${word}` : word);
    }
    const integer = set(3 * n, places ? `LEFT(${digits},LEN(${digits})-${places})` : digits);
    const trimLeadingZeros = (ref: string) => `IF(SUBSTITUTE(${ref},"0","")="","0",MID(${ref},FIND(LEFT(TRIM(SUBSTITUTE(${ref},"0"," ")),1),${ref}),LEN(${ref})))`;
    const whole = set(3 * n + 1, trimLeadingZeros(integer));
    const fraction = places ? set(3 * n + 2, `RIGHT(${digits},${places})`) : undefined;
    let decimal = whole;
    if (fraction) {
      const lastDigit = set(3 * n + 3, `RIGHT(TRIM(SUBSTITUTE(${fraction},"0"," ")),1)`);
      const length = `LEN(${fraction})-LEN(SUBSTITUTE(${fraction},${lastDigit},""))`;
      const lastSignificant = `FIND("#",SUBSTITUTE(${fraction},${lastDigit},"#",${length}))`;
      decimal += `&IF(${lastDigit}="","","."&LEFT(${fraction},${lastSignificant}))`;
    }
    const text = `IF(${sign},"-","")&${decimal}`;
    // Test significant digits in the *result*: e.g. a filtered 10^13 is exactly
    // representable even when the original scope also contained fractions.
    const nonzero = set(3 * n + 4, `TRIM(SUBSTITUTE(${digits},"0"," "))`);
    const firstDigit = set(3 * n + 5, `IF(${nonzero}="",1,FIND(LEFT(${nonzero},1),${digits}))`);
    const tail = `RIGHT(${nonzero},1)`;
    const occurrences = `LEN(${digits})-LEN(SUBSTITUTE(${digits},${tail},""))`;
    const lastDigit = set(3 * n + 6, `IF(${nonzero}="",1,FIND("#",SUBSTITUTE(${digits},${tail},"#",${occurrences})))`);
    const length = `${lastDigit}-${firstDigit}+1`, exponent = `LEN(${digits})-${firstDigit}-${places}`;
    const number = `IF(${sign},-1,1)*VALUE(MID(${digits},${firstDigit},${length})&"E"&(LEN(${digits})-${lastDigit}-${places}))`;
    const raw = set(3 * n + 7, `IF(${nonzero}="",0,IF(AND(${length}<=15,${exponent}>=-307,${exponent}<=307),${number},${text}))`);

    // Work on strings of digits so a carry through e.g. 999999.999 never
    // converts the large integer part to an Excel number. The extra leading
    // zero guarantees a non-nine digit even when every retained digit is 9.
    const drop = places - 2;
    const scaled = set(3 * n + 8, drop > 0
      ? `"0"&LEFT(${digits},LEN(${digits})-${drop})`
      : `"0"&${digits}&"${"0".repeat(-drop)}"`);
    let cents = scaled;
    if (drop > 0) {
      const carryDigit = set(3 * n + 9, `RIGHT(TRIM(SUBSTITUTE(${scaled},"9"," ")),1)`);
      const occurrences = `LEN(${scaled})-LEN(SUBSTITUTE(${scaled},${carryDigit},""))`;
      const carryAt = set(3 * n + 10, `FIND("#",SUBSTITUTE(${scaled},${carryDigit},"#",${occurrences}))`);
      const roundDigit = `MID(${digits},LEN(${digits})-${drop}+1,1)`;
      cents = set(3 * n + 11,
        `IF(VALUE(${roundDigit})<5,${scaled},LEFT(${scaled},${carryAt}-1)&(VALUE(${carryDigit})+1)&REPT("0",LEN(${scaled})-${carryAt}))`);
    }
    const roundedWhole = set(3 * n + 12, `LEFT(${cents},LEN(${cents})-2)`);
    const hundredths = `RIGHT(${cents},2)`;
    // Read only the separator from FIXED; the exact digits stay text.
    const separator = "MID(FIXED(0.5,1),2,1)";
    const roundedFraction = this.measure !== "quantity" ? `${separator}&${hundredths}`
      : `IF(${hundredths}="00","",${separator}&IF(RIGHT(${hundredths},1)="0",LEFT(${hundredths},1),${hundredths}))`;
    const rounded = set(3 * n + 13,
      `IF(AND(${sign},SUBSTITUTE(${cents},"0","")<>""),"-","")&${trimLeadingZeros(roundedWhole)}&${roundedFraction}`);
    return { raw, rounded };
  }
}
