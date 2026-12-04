import type ExcelJS from "exceljs";
import { D, ZERO_AMOUNT, addTurnoverAmounts, amountNumber, getTurnoverAmount, type Decimal } from "./turnover-decimal.js";
import { TurnoverExactFilterAmounts } from "./turnover-exact-filter-amounts.js";
import { turnoverUnitDisplayName, turnoverUnitLabels } from "./turnover-presentation.js";
import { previewUnitKey } from "./turnover-scope-totals.js";
import type { TurnoverStandardReport, TurnoverStandardRow } from "./turnover-types.js";

const NBSP = "\u00a0";
const EXCEL_NBSP = "_xlfn.UNICHAR(160)";
const NOT_CALCULATED = "Не рассчитано";
const PARTIAL = "Частично: ";
const ESTIMATE = "оценка";
const ESTIMATED = ` ·${NBSP}${ESTIMATE}`;
const EXCLUDED = "—";
const EMPTY = "Нет позиций";
const CURRENCY = "₸";
const MONEY_SUFFIX = `${NBSP}${CURRENCY}`;
const AMOUNT_FORMAT = '#,##0.00" ₸"';

const productField = { visible: 0, idle: 1, cost: 2, partial: 3, estimated: 4, unit: 5, quantity: 6, priced: 7, category: 8, store: 9 } as const;
const summaryField = { count: 10, rawCost: 11, unitStart: 12 } as const;
type CellResult = string | number;
type Amount = { positive: Decimal; negative: Decimal; known: number };
type Bounds = { first: number; last: number };
type UnitAmount = Amount & Bounds & { count: number };
type Membership = { field: typeof productField.category | typeof productField.store; id: number };
type Scope = Bounds & {
  membership?: Membership; count: number; idle: number; money: Amount;
  partial: boolean; estimated: boolean; priced: boolean; units: Map<number, UnitAmount>;
};
type NamedScope = { label: string; scope: Scope };
type StoreScope = { categories: Map<string | null, NamedScope>; total?: NamedScope };
type Layout = { store?: number; category: number; idle: number; quantity: number; money: number };
type Sale = { value: Decimal | null; partial: boolean; estimated: boolean; priced: boolean };
type Measure = { value: CellResult; formula: string; displayLines?: number };
type GridValue = string | Measure;
type GridValues = { store?: string; category: string; idle: GridValue; quantity: GridValue; money: GridValue };
type GridStyle = "title" | "header" | "category" | "subtotal";

function amount(): Amount {
  return { positive: ZERO_AMOUNT, negative: ZERO_AMOUNT, known: 0 };
}

function scope(membership?: Membership): Scope {
  return { membership, count: 0, first: 0, last: 0, idle: 0, money: amount(), partial: false, estimated: false, priced: false, units: new Map() };
}

function namedScope(field: Membership["field"], id: number): NamedScope {
  return { label: "", scope: scope({ field, id }) };
}

function excelValue(value: Decimal): CellResult {
  const numeric = amountNumber(value);
  return numeric !== null && value.eq(numeric.toPrecision(15)) ? numeric : value.toFixed();
}

function recordAmount(entry: Amount, exact: Decimal | null) {
  if (exact === null) return;
  entry.known++;
  const sign = exact.isNegative() ? "negative" : "positive";
  entry[sign] = addTurnoverAmounts(entry[sign], exact);
}

function netAmount(entry: Amount) {
  return addTurnoverAmounts(entry.positive, entry.negative);
}

// Any subset lies between the sum of the negative and the sum of the positive
// operands. Size for either extreme rather than the potentially cancelled net.
function subsetLines(entry: Amount, capacity: number, format: (amount: Decimal) => string) {
  return Math.max(
    entry.positive.isZero() ? 0 : wrappedLines(format(entry.positive), capacity),
    entry.negative.isZero() ? 0 : wrappedLines(format(entry.negative), capacity)
  );
}

function literal(text: string) {
  return `"${text.replaceAll('"', '""')}"`;
}

function comma(value: string) {
  return value.replace(".", ",");
}

function unbreakable(formula: string) {
  return `SUBSTITUTE(${formula}," ",${EXCEL_NBSP})`;
}

// Match the Russian cache display without converting the rounded decimal string to a number.
function russianNumber(value: string) {
  return value.replace(/\d(?=(?:\d{3})+(?:\.|$))/g, `$&${NBSP}`).replace(".", ",");
}

function fixedHundredths(value: Decimal) {
  const rounded = value.toFixed(2, D.ROUND_HALF_UP);
  return rounded === "-0.00" ? "0.00" : rounded;
}

function ifNonempty(count: string, formula: string, empty = '""') {
  return `IF(${count}=0,${empty},${formula})`;
}

function columnCapacity(width: number) {
  // Leave space for cell margins. Excel measures column widths in zero glyphs.
  return Math.max(1, width - 1);
}

function glyphWidth(glyph: string) {
  if (` .,;:·()${NBSP}`.includes(glyph)) return 0.5;
  if (glyph === "%") return 0.9;
  if ("жмшщыюЖМШЩЫЮФ".includes(glyph)) return 1.4;
  return (glyph >= "А" && glyph <= "Я") || glyph === "Ё" || (glyph >= "A" && glyph <= "Z") ? 1.2 : 1;
}

function wrappedLines(value: CellResult, capacity: number) {
  if (typeof value === "number") return 1;
  let lines = 0;
  for (const paragraph of value.split("\n")) {
    lines++;
    let used = 0;
    for (const word of paragraph.split(/[^\S\u00a0]+/u)) {
      if (!word) continue;
      let width = 0;
      let overflow = 0;
      for (const glyph of word) {
        const advance = glyphWidth(glyph);
        if (width && width + advance > capacity) {
          // A single unbreakable token wider than the cell must still fit vertically.
          overflow++;
          width = 0;
        }
        width += advance;
      }
      if (used && (overflow || used + 0.5 + width > capacity)) {
        lines++;
        used = 0;
      }
      lines += overflow;
      used = (used ? used + 0.5 : 0) + width;
    }
  }
  return lines;
}

// Numeric-mode reports guarantee that every possible signed sum of the scaled
// integer operands fits Excel's 15 digits. In exact mode the same column is a
// presence marker while the limb columns store the actual value.
function writeAmount(row: ExcelJS.Row, column: number, value: Decimal, arithmetic: TurnoverExactFilterAmounts, slot = 0) {
  if (arithmetic.usesLimbs(slot)) {
    row.getCell(column).value = 1;
    arithmetic.product(row, value, slot);
  } else {
    row.getCell(column).value = Number(value.toFixed(arithmetic.places(slot)).replace(".", ""));
  }
}

function record(entry: Scope, row: number, idle: boolean, sale: Sale, id: number, quantity: Decimal | null) {
  entry.first ||= row;
  entry.last = row;
  entry.count++;
  if (idle) entry.idle++;
  entry.partial ||= sale.partial;
  entry.estimated ||= sale.estimated;
  entry.priced ||= sale.priced;
  recordAmount(entry.money, sale.value);
  let unit = entry.units.get(id);
  if (!unit) entry.units.set(id, unit = { count: 0, first: row, last: row, ...amount() });
  unit.last = row;
  unit.count++;
  recordAmount(unit, quantity);
}

export class TurnoverFilterSummary {
  private readonly hiddenLetters: readonly string[];
  private readonly sortId: string;
  private readonly sortIdRange: string;
  private readonly exactMoney: TurnoverExactFilterAmounts;
  private readonly exactQuantity: TurnoverExactFilterAmounts;
  private readonly certified: boolean;
  private readonly unitIndexes = new Map<string | null, number>();
  private readonly unitLabels: string[] = [];
  private readonly overall = scope();
  private readonly stores = new Map<string | null, StoreScope>();
  private categoryId = 0;
  private store?: StoreScope;
  private category?: NamedScope;

  constructor(
    private readonly sheet: ExcelJS.Worksheet,
    report: TurnoverStandardReport,
    private readonly firstHelper: number,
    private readonly splitStores: boolean,
    private readonly layout: Layout
  ) {
    this.certified = report.idleStockCertified === true;
    const canonicalLabels = turnoverUnitLabels(report.totals.byUnit);
    for (const row of report.rows) {
      const key = previewUnitKey(row);
      if (this.unitIndexes.has(key)) continue;
      this.unitIndexes.set(key, this.unitLabels.length + 1);
      this.unitLabels.push(key === null ? "Без единицы" : key === "unit:pieces" ? "шт" :
        canonicalLabels.get(key) ?? turnoverUnitDisplayName(row.unit, row.daily[0]?.unitKey));
    }
    this.hiddenLetters = Array.from({ length: summaryField.unitStart + 2 * this.unitLabels.length }, (_, offset) => {
      const column = sheet.getColumn(firstHelper + offset);
      column.hidden = true;
      return column.letter;
    });
    const next = firstHelper + this.hiddenLetters.length;
    this.exactMoney = new TurnoverExactFilterAmounts(sheet, next, report);
    this.exactQuantity = new TurnoverExactFilterAmounts(sheet, this.exactMoney.nextColumn, report, "quantity");
    this.sortId = `$${sheet.getColumn(firstHelper - 1).letter}`;
    const positionLimit = Math.min(1048576, Math.max(2, 1 + report.rows.length * (splitStores ? 6 : 3)));
    this.sortIdRange = `${this.sortId}$2:${this.sortId}$${positionLimit}`;
  }

  product(target: ExcelJS.Row, source: TurnoverStandardRow, sale: Sale) {
    const original = target.number;
    const key = previewUnitKey(source);
    const id = this.unitIndexes.get(key)!;
    const quantity = key === null ? null : getTurnoverAmount(source.periodSales, "quantity");
    const idle = this.certified && source.idleStock === true;
    const storeKey = this.splitStores ? source.storeKey : null;
    let store = this.stores.get(storeKey);
    if (!store) {
      store = { categories: new Map(),
        total: this.splitStores ? namedScope(productField.store, this.stores.size + 1) : undefined };
      this.stores.set(storeKey, store);
    }
    let category = store.categories.get(source.rootGroupKey);
    if (!category) {
      category = namedScope(productField.category, ++this.categoryId);
      store.categories.set(source.rootGroupKey, category);
    }
    this.store = store;
    this.category = category;
    const categoryScope = category.scope;
    this.helper(target, productField.category, categoryScope.membership!.id);
    record(categoryScope, original, idle, sale, id, quantity);
    if (store.total) {
      const storeScope = store.total.scope;
      this.helper(target, productField.store, storeScope.membership!.id);
      record(storeScope, original, idle, sale, id, quantity);
    }
    record(this.overall, original, idle, sale, id, quantity);

    const position = `${this.sortId}$${original}`;
    // Sort moves the position ID with the visible data, not this shadow row.
    // Reuse the direct reference without a lookup when the product has not moved.
    this.helper(target, productField.visible, {
      formula: `IF(${position}=${original},SUBTOTAL(103,${position}),IFERROR(SUBTOTAL(103,INDEX(${this.sortIdRange},MATCH(${original},${this.sortIdRange},0))),0))`,
      result: 1
    });
    if (idle) this.helper(target, productField.idle, 1);
    if (sale.value !== null) {
      writeAmount(target, this.firstHelper + productField.cost, sale.value, this.exactMoney);
      if (sale.partial) this.helper(target, productField.partial, 1);
    }
    if (sale.estimated) this.helper(target, productField.estimated, 1);
    if (sale.priced) this.helper(target, productField.priced, 1);
    this.helper(target, productField.unit, id);
    if (quantity !== null) writeAmount(target, this.firstHelper + productField.quantity, quantity, this.exactQuantity, id - 1);
  }

  endCategory(group: string) {
    this.category!.label ||= group;
  }

  endStore(store: string) {
    this.store!.total!.label ||= store;
  }

  finish() {
    // Keep the entire grid outside the product AutoFilter and sort range.
    this.blank();
    const title = this.sheet.addRow([]);
    title.height = 21;
    this.display(title, this.layout.store ?? this.layout.category, "Итоги", "left", "title");
    title.commit();
    this.grid(this.sheet.addRow([]), {
      store: this.splitStores ? "Магазин" : undefined,
      category: "Категория", idle: "ТБД", quantity: "Количество", money: "Себестоимость, ₸"
    }, "header");

    let first = true;
    for (const { total, categories } of this.stores.values()) {
      if (!first) this.blank();
      first = false;
      for (const { label, scope } of categories.values()) this.writeScope(scope, label, "category", total?.label);
      if (total) this.writeScope(total.scope, "Итого", "subtotal", total.label);
    }
    this.writeScope(this.overall, "Всего", "subtotal");
  }

  private helper(row: ExcelJS.Row, offset: number, value: ExcelJS.CellValue) {
    row.getCell(this.firstHelper + offset).value = value;
  }

  private ref(offset: number, row: number) {
    return `$${this.hiddenLetters[offset]}$${row}`;
  }

  private span(field: number, { first, last }: Bounds) {
    return `${this.ref(field, first)}:${this.ref(field, last)}`;
  }

  private eligible(entry: Scope, bounds: Bounds = entry) {
    const visible = `${this.span(productField.visible, bounds)},1`;
    const key = entry.membership;
    return key ? `${visible},${this.span(key.field, bounds)},${key.id}` : visible;
  }

  private blank() {
    const row = this.sheet.addRow([]);
    row.height = 12;
    row.commit();
  }

  private writeScope(entry: Scope, category: string, style: GridStyle, store?: string) {
    const row = this.sheet.addRow([]);
    if (!entry.count) {
      this.grid(row, { store, category, idle: EMPTY, quantity: EXCLUDED, money: EXCLUDED }, style);
      return;
    }
    const count = this.ref(summaryField.count, row.number);
    const eligible = this.eligible(entry);
    this.helper(row, summaryField.count, { formula: `COUNTIFS(${eligible})`, result: entry.count });
    this.grid(row, {
      store, category,
      idle: this.idle(entry, count, eligible),
      quantity: this.quantities(row, entry, count),
      money: this.money(row, entry, count, eligible)
    }, style);
  }

  private grid(row: ExcelJS.Row, values: GridValues, style: GridStyle) {
    const { store, category, idle, quantity, money } = this.layout;
    const storeLines = store !== undefined && values.store !== undefined
      ? this.display(row, store, values.store, "left", style) : 0;
    const lines = Math.max(style === "header" ? 2 : 1, storeLines,
      this.display(row, category, values.category, "left", style),
      this.display(row, idle, values.idle, "center", style),
      this.display(row, quantity, values.quantity, "right", style),
      this.display(row, money, values.money, "right", style));
    if (style === "header") {
      for (let index = store ?? category; index <= money; index++) {
        if (!this.sheet.getColumn(index).hidden) {
          row.getCell(index).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9EAF7" } };
        }
      }
    } else {
      row.getCell(money).numFmt = AMOUNT_FORMAT;
    }
    // Excel limits row height; the full multiline value is still in the cell.
    row.height = Math.min(409, 15 * lines);
    row.commit();
  }

  private capacity(column: number) {
    return columnCapacity(this.sheet.getColumn(column).width ?? 9);
  }

  private display(row: ExcelJS.Row, index: number, input: GridValue,
    horizontal: "left" | "center" | "right", style: GridStyle) {
    const cell = row.getCell(index);
    const value = typeof input === "string" ? input : input.value;
    cell.value = typeof input === "string" ? input : { formula: input.formula, result: input.value };
    cell.font = { name: "Calibri", size: 11, bold: style !== "category" };
    cell.alignment = { horizontal, wrapText: true, vertical: "middle" };
    if (style === "subtotal") cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
    return Math.max(wrappedLines(value, this.capacity(index)), typeof input === "string" ? 0 : input.displayLines ?? 0);
  }

  private money(row: ExcelJS.Row, entry: Scope, count: string, eligible: string): Measure {
    const arithmetic = this.exactMoney;
    const range = this.span(productField.cost, entry);
    const known = `COUNTIFS(${eligible},${range},"<>")`;
    const partial = `OR(${known}<${count},SUMIFS(${this.span(productField.partial, entry)},${eligible})>0)`;
    const estimated = `SUMIFS(${this.span(productField.estimated, entry)},${eligible})>0`;
    const raw = this.ref(summaryField.rawCost, row.number);
    const net = netAmount(entry.money);
    const exact = excelValue(net);
    const limb = entry.money.known && arithmetic.usesLimbs()
      ? arithmetic.formula(row, entry.first, entry.last, 0, eligible) : undefined;
    if (entry.money.known) {
      const formula = limb?.raw ?? `SUMIFS(${range},${eligible})/1E${arithmetic.places()}`;
      this.helper(row, summaryField.rawCost, { formula, result: exact });
    }
    const numeric = `FIXED(${raw},2)`;
    const text = unbreakable(numeric);
    const fmt = limb ? `IF(ISNUMBER(${raw}),${text},${limb.rounded})` : text;
    const labels = `IF(${partial},"${PARTIAL}","")&${fmt}&${EXCEL_NBSP}&"${CURRENCY}"&IF(${estimated}," ·"&${EXCEL_NBSP}&"${ESTIMATE}","")`;
    const width = this.sheet.getColumn(this.layout.money).width ?? 9;
    const capacity = columnCapacity(width);
    // Keep the stricter limit for numeric cells: Excel renders #### rather than wrapping them.
    const numericCapacity = Math.max(1, Math.floor(width * 0.9) - 1);
    const numericFits = `LEN(${numeric})+${MONEY_SUFFIX.length}<=${numericCapacity}`;
    const needsText = `IF(ISNUMBER(${raw}),OR(${partial},${estimated},NOT(${numericFits})),TRUE)`;
    const usable = `AND(${known}>0,OR(NOT(${partial}),SUMIFS(${this.span(productField.priced, entry)},${eligible})>0))`;
    const formula = ifNonempty(count,
      `IF(${usable},IF(${needsText},${labels},${raw}),"${NOT_CALCULATED}")`, literal(EXCLUDED));
    const isPartial = entry.partial || entry.money.known < entry.count;
    const fixed = fixedHundredths(net);
    const grouped = russianNumber(fixed);
    const value = !entry.money.known || (isPartial && !entry.priced) ? NOT_CALCULATED
      : isPartial || entry.estimated || typeof exact === "string" || grouped.length + MONEY_SUFFIX.length > numericCapacity
        ? `${isPartial ? PARTIAL : ""}${typeof exact === "number" ? grouped : fixed}${MONEY_SUFFIX}${entry.estimated ? ESTIMATED : ""}`
        : exact;
    const displayLines = subsetLines(entry.money, capacity, amount =>
      `${isPartial ? PARTIAL : ""}${amount === net ? grouped : russianNumber(fixedHundredths(amount))}${MONEY_SUFFIX}${entry.estimated ? ESTIMATED : ""}`);
    return { formula, value, displayLines };
  }

  private idle(entry: Scope, count: string, eligible: string): Measure {
    const empty = literal(entry.membership ? EXCLUDED : EMPTY);
    if (!this.certified) return { formula: ifNonempty(count, literal(NOT_CALCULATED), empty), value: NOT_CALCULATED };
    const idle = `SUMIFS(${this.span(productField.idle, entry)},${eligible})`;
    const percent = comma(String(Math.round(10000 * entry.idle / entry.count) / 100));
    return {
      formula: ifNonempty(count, `${idle}&" из "&${count}&" ("&ROUND(100*${idle}/${count},2)&"%)"`, empty),
      value: `${entry.idle} из ${entry.count} (${percent}%)`
    };
  }

  private quantities(row: ExcelJS.Row, entry: Scope, scopeCount: string): Measure {
    const arithmetic = this.exactQuantity;
    const first = summaryField.unitStart;
    const values: string[] = [];
    const capacity = this.capacity(this.layout.quantity);
    let displayLines = 0;
    for (const [id, unit] of entry.units) {
      const units = this.span(productField.unit, unit);
      const eligible = `${units},${id},${this.eligible(entry, unit)}`;
      const count = `COUNTIFS(${eligible})`;
      const label = this.unitLabels[id - 1]!;
      const field = first + values.length;
      const unavailable = `${label}: ${EXCLUDED}`;
      const unavailableLines = wrappedLines(unavailable, capacity);
      if (!unit.known) {
        this.helper(row, field, { formula: ifNonempty(count, literal(unavailable)), result: unavailable });
        values.push(unavailable);
        displayLines += unavailableLines;
        continue;
      }
      const quantity = this.span(productField.quantity, unit);
      const known = `COUNTIFS(${eligible},${quantity},"<>")`;
      const slot = id - 1;
      const net = netAmount(unit);
      const exact = excelValue(net);
      const limb = arithmetic.usesLimbs(slot)
        ? arithmetic.formula(row, unit.first, unit.last, slot, eligible) : undefined;
      const rawField = field + this.unitLabels.length;
      if (!limb) this.helper(row, rawField, { formula: `SUMIFS(${quantity},${eligible})/1E${arithmetic.places(slot)}`, result: exact });
      const raw = limb?.raw ?? this.ref(rawField, row.number);
      const rounded = `ROUND(${raw},2)`;
      const decimals = `IF(${rounded}=ROUND(${rounded},0),0,IF(${rounded}=ROUND(${rounded},1),1,2))`;
      const formatted = unbreakable(`FIXED(${rounded},${decimals})`);
      const fmt = limb ? `IF(ISNUMBER(${raw}),${formatted},${limb.rounded})` : formatted;
      const netFixed = fixedHundredths(net);
      const trimmed = netFixed.replace(/\.?0+$/, "");
      const display = typeof exact === "number" ? russianNumber(trimmed) : trimmed;
      const partial = unit.known < unit.count ? PARTIAL : "";
      const value = `${partial}${display}${NBSP}${label}`;
      const maxLines = subsetLines(unit, capacity, amount => {
        const fixed = amount === net ? netFixed : fixedHundredths(amount);
        const bound = arithmetic.places(slot) ? fixed : fixed.slice(0, -3);
        return `${partial}${russianNumber(bound)}${NBSP}${label}`;
      });
      displayLines += Math.max(wrappedLines(value, capacity), unavailableLines, maxLines);
      this.helper(row, field, { formula: ifNonempty(count, ifNonempty(known,
        `IF(${known}<${count},"${PARTIAL}","")&${fmt}&${EXCEL_NBSP}&${literal(label)}`, literal(unavailable))), result: value });
      values.push(value);
    }
    const refs = `${this.ref(first, row.number)}:${this.ref(first + values.length - 1, row.number)}`;
    return { formula: ifNonempty(scopeCount, `_xlfn.TEXTJOIN(CHAR(10),TRUE,${refs})`, literal(EXCLUDED)),
      value: values.join("\n"), displayLines };
  }
}
