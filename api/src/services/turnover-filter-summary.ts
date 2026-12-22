import type ExcelJS from "exceljs";
import { D, ZERO_AMOUNT, addTurnoverAmounts, amountNumber, chronologicalTurnoverStock, getTurnoverAmount, type Decimal } from "./turnover-decimal.js";
import { TurnoverExactFilterAmounts } from "./turnover-exact-filter-amounts.js";
import { turnoverUnitDisplayName, turnoverUnitLabels } from "./turnover-presentation.js";
import { idleWindowTotals, previewUnitKey, previousCalendarWindows, type IdleWindowKey } from "./turnover-scope-totals.js";
import type { TurnoverStandardReport, TurnoverStandardRow } from "./turnover-types.js";

const NBSP = "\u00a0";
const EXCEL_NBSP = "_xlfn.UNICHAR(160)";
const NOT_CALCULATED = "Не рассчитано";
const PARTIAL = "Частично: ";
const EXCLUDED = "—";
const EMPTY = "Нет позиций";
const IDLE_NOT_CALCULATED = "Не рассчитан";
const PROFIT_FORMAT = '0.00"%"';
export const PROFIT_NOTE = "(Розничная выручка − Закуп) / Закуп × 100. Если закупа за период не было — пусто";
const CURRENCY = "₸";
const MONEY_SUFFIX = `${NBSP}${CURRENCY}`;
const AMOUNT_FORMAT = '#,##0.00" ₸"';
const STOCK_CENTS_BITS = 53;
const STOCK_LIMIT = new D(2 ** STOCK_CENTS_BITS).div(100);
const UNSAFE_STOCK_PEAK = new D("1e16");

const productField = { visible: 0, idle: 1, sales: 2, partialSales: 3, pricedSales: 4, missingStock: 5, pricedStock: 6,
  unit: 7, quantity: 8, category: 9, store: 10, stockPeak: 11, excess: 12, purchase: 13, pairSales: 14, pairPurchase: 15 } as const;
const summaryField = { count: 16, stock: 17, sales: 18, excess: 19, purchase: 20, profit: 21, unitStart: 22 } as const;
type CellResult = string | number;
type Amount = { sum: Decimal; known: number };
type Bounds = { first: number; last: number };
type UnitAmount = Amount & Bounds & { count: number };
type Stock = { daily: Decimal[]; bound: Decimal; missing: boolean; priced: boolean };
type Membership = { field: typeof productField.category | typeof productField.store; id: number };
type Scope = Bounds & {
  membership?: Membership; count: number; idle: number; stock: Stock; sales: Amount; excess: Amount; purchase: Amount;
  /** Sales and purchase of the products where both are fully known: the base of a profitability total. */
  pairs: number; pairSales: Decimal; pairPurchase: Decimal;
  partialSales: boolean; pricedSales: boolean; units: Map<number, UnitAmount>;
};
type NamedScope = { label: string; scope: Scope };
type StoreScope = { categories: Map<string | null, NamedScope>; total?: NamedScope; rows: TurnoverStandardRow[] };
type Layout = { store?: number; category: number; idle: number; units: readonly number[];
  stock: number; sales: number; excess: number; purchase?: number; profit?: number };
type MoneyField = "sales" | "excess" | "purchase";
type Sale = { value: Decimal | null; partial: boolean; estimated: boolean; priced: boolean };
type Measure = { value: CellResult; formula: string };
type GridValue = string | Measure;
type GridValues = { store?: string; category: string; idle: GridValue; unit: (slot: number) => GridValue;
  stock: GridValue; sales: GridValue; excess: GridValue; purchase: GridValue; profit: GridValue };
type GridStyle = "title" | "header" | "category" | "subtotal";

function amount(): Amount {
  return { sum: ZERO_AMOUNT, known: 0 };
}

function scope(periodDays: number, membership?: Membership): Scope {
  return { membership, count: 0, first: 0, last: 0, idle: 0,
    stock: { daily: Array<Decimal>(periodDays).fill(ZERO_AMOUNT), bound: ZERO_AMOUNT, missing: false, priced: false },
    sales: amount(), excess: amount(), purchase: amount(), pairs: 0, pairSales: ZERO_AMOUNT, pairPurchase: ZERO_AMOUNT,
    partialSales: false, pricedSales: false, units: new Map() };
}

function namedScope(periodDays: number, field: Membership["field"], id: number): NamedScope {
  return { label: "", scope: scope(periodDays, { field, id }) };
}

function excelValue(value: Decimal): CellResult {
  const numeric = amountNumber(value);
  return numeric !== null && value.e >= -307 && value.e <= 307 && value.eq(numeric.toPrecision(15)) ? numeric : value.toFixed();
}

function recordAmount(entry: Amount, exact: Decimal | null) {
  if (exact === null) return;
  entry.known++;
  entry.sum = addTurnoverAmounts(entry.sum, exact);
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

function record(entry: Scope, row: number, idle: boolean, sale: Sale, excess: Decimal | null, id: number, quantity: Decimal | null,
  purchase: Decimal | null, revenue: Decimal | null) {
  entry.first ||= row;
  entry.last = row;
  entry.count++;
  if (idle) entry.idle++;
  entry.partialSales ||= sale.partial;
  entry.pricedSales ||= sale.priced;
  recordAmount(entry.sales, sale.value);
  recordAmount(entry.excess, excess);
  recordAmount(entry.purchase, purchase);
  if (revenue !== null && purchase !== null) {
    entry.pairs++;
    entry.pairSales = addTurnoverAmounts(entry.pairSales, revenue);
    entry.pairPurchase = addTurnoverAmounts(entry.pairPurchase, purchase);
  }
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
  private readonly exact: Record<MoneyField | "quantity", TurnoverExactFilterAmounts>;
  private readonly dailyStart: number;
  private readonly certified: boolean;
  private readonly unitIndexes = new Map<string | null, number>();
  private readonly unitLabels: string[] = [];
  private readonly overall: Scope;
  private readonly allRows: TurnoverStandardRow[] = [];
  private readonly windows: TurnoverStandardReport["idleWindows"];
  private readonly stores = new Map<string | null, StoreScope>();
  private categoryId = 0;
  private store?: StoreScope;
  private category?: NamedScope;

  constructor(
    private readonly sheet: ExcelJS.Worksheet,
    report: TurnoverStandardReport,
    private readonly firstHelper: number,
    private readonly splitStores: boolean,
    private readonly layout: Layout,
    private readonly periodDays: number
  ) {
    this.overall = scope(periodDays);
    const fallback = previousCalendarWindows(report.params.from);
    this.windows = report.idleWindows ?? {
      month: { ...fallback.month, certified: false }, quarter: { ...fallback.quarter, certified: false }
    };
    this.certified = report.idleStockCertified === true;
    const canonicalLabels = turnoverUnitLabels(report.totals.byUnit);
    for (const row of report.rows) {
      const key = previewUnitKey(row);
      if (this.unitIndexes.has(key)) continue;
      this.unitIndexes.set(key, this.unitLabels.length + 1);
      this.unitLabels.push(key === null ? "Без единицы" : key === "unit:pieces" ? "шт" :
        canonicalLabels.get(key) ?? turnoverUnitDisplayName(row.unit, row.daily[0]?.unitKey));
    }
    if (this.unitLabels.length > layout.units.length) throw new Error("Не хватает столбцов для итогов по единицам учёта");
    this.dailyStart = summaryField.unitStart + this.unitLabels.length;
    this.hiddenLetters = Array.from({ length: this.dailyStart + periodDays }, (_, offset) => {
      const column = sheet.getColumn(firstHelper + offset);
      column.hidden = true;
      return column.letter;
    });
    const next = firstHelper + this.hiddenLetters.length;
    const sales = new TurnoverExactFilterAmounts(sheet, next, report);
    const excess = new TurnoverExactFilterAmounts(sheet, sales.nextColumn, report, "excess");
    const purchase = new TurnoverExactFilterAmounts(sheet, excess.nextColumn, report, "purchase");
    this.exact = { sales, excess, purchase, quantity: new TurnoverExactFilterAmounts(sheet, purchase.nextColumn, report, "quantity") };
    this.sortId = `$${sheet.getColumn(firstHelper - 1).letter}`;
    const positionLimit = Math.min(1048576, Math.max(2, 1 + report.rows.length * (splitStores ? 6 : 3)));
    this.sortIdRange = `${this.sortId}$2:${this.sortId}$${positionLimit}`;
  }

  product(target: ExcelJS.Row, source: TurnoverStandardRow, sale: Sale, excess: Decimal | null) {
    const original = target.number;
    const key = previewUnitKey(source);
    const id = this.unitIndexes.get(key)!;
    const quantity = key === null ? null : getTurnoverAmount(source.periodSales, "quantity");
    const idle = this.certified && source.idleStock === true;
    const purchase = this.layout.purchase === undefined ? null : getTurnoverAmount(source, "purchaseCost");
    const revenue = this.layout.profit === undefined ? null : getTurnoverAmount(source.periodSales, "revenue");
    const storeKey = this.splitStores ? source.storeKey : null;
    let store = this.stores.get(storeKey);
    if (!store) {
      store = { categories: new Map(), rows: [],
        total: this.splitStores ? namedScope(this.periodDays, productField.store, this.stores.size + 1) : undefined };
      this.stores.set(storeKey, store);
    }
    let category = store.categories.get(source.rootGroupKey);
    if (!category) {
      category = namedScope(this.periodDays, productField.category, ++this.categoryId);
      store.categories.set(source.rootGroupKey, category);
    }
    this.store = store;
    this.category = category;
    store.rows.push(source);
    this.allRows.push(source);
    const categoryScope = category.scope;
    this.helper(target, productField.category, categoryScope.membership!.id);
    record(categoryScope, original, idle, sale, excess, id, quantity, purchase, revenue);
    if (store.total) {
      const storeScope = store.total.scope;
      this.helper(target, productField.store, storeScope.membership!.id);
      record(storeScope, original, idle, sale, excess, id, quantity, purchase, revenue);
    }
    record(this.overall, original, idle, sale, excess, id, quantity, purchase, revenue);
    this.recordStock(target, source, categoryScope.stock, store.total?.scope.stock);

    const position = `${this.sortId}$${original}`;
    // Sort moves the position ID with the visible data, not this shadow row.
    // Reuse the direct reference without a lookup when the product has not moved.
    this.helper(target, productField.visible, {
      formula: `IF(${position}=${original},SUBTOTAL(103,${position}),IFERROR(SUBTOTAL(103,INDEX(${this.sortIdRange},MATCH(${original},${this.sortIdRange},0))),0))`,
      result: 1
    });
    if (idle) this.helper(target, productField.idle, 1);
    if (sale.value !== null) {
      writeAmount(target, this.firstHelper + productField.sales, sale.value, this.exact.sales);
      if (sale.partial) this.helper(target, productField.partialSales, 1);
      if (sale.priced) this.helper(target, productField.pricedSales, 1);
    }
    if (excess !== null) writeAmount(target, this.firstHelper + productField.excess, excess, this.exact.excess);
    if (purchase !== null) writeAmount(target, this.firstHelper + productField.purchase, purchase, this.exact.purchase);
    if (revenue !== null && purchase !== null) {
      // Plain numbers are enough: a percentage is shown to hundredths, not summed exactly.
      this.helper(target, productField.pairSales, revenue.toNumber());
      this.helper(target, productField.pairPurchase, purchase.toNumber());
    }
    this.helper(target, productField.unit, id);
    if (quantity !== null) writeAmount(target, this.firstHelper + productField.quantity, quantity, this.exact.quantity, id - 1);
  }

  private recordStock(target: ExcelJS.Row, source: TurnoverStandardRow, category: Stock, store?: Stock) {
    const overall = this.overall.stock;
    let missing = false;
    let peak = ZERO_AMOUNT;
    for (let day = 0; day < this.periodDays; day++) {
      const cost = getTurnoverAmount(source.daily[day]!, "stockCost");
      if (cost === null) {
        missing = true;
        continue;
      }
      if (cost.isZero()) continue;
      const magnitude = cost.isNegative() ? cost.negated() : cost;
      if (magnitude.gte(STOCK_LIMIT)) {
        // No stock sum can be displayed while this product is visible.
        // Use a finite peak sentinel and never serialize an unsafe operand.
        peak = UNSAFE_STOCK_PEAK;
        break;
      }
      if (magnitude.gt(peak)) peak = magnitude;
      this.helper(target, this.dailyStart + day, cost.toNumber());
      category.daily[day] = addTurnoverAmounts(category.daily[day]!, cost);
      if (store) store.daily[day] = addTurnoverAmounts(store.daily[day]!, cost);
      overall.daily[day] = addTurnoverAmounts(overall.daily[day]!, cost);
    }
    if (missing) {
      this.helper(target, productField.missingStock, 1);
      category.missing = overall.missing = true;
      if (store) store.missing = true;
    }
    if (!peak.isZero()) {
      // Sum the peaks in the cache as well as in the worksheet; signed
      // amounts on any date can cancel without making a subset safe.
      this.helper(target, productField.stockPeak, peak.toNumber());
      category.bound = addTurnoverAmounts(category.bound, peak);
      if (store) store.bound = addTurnoverAmounts(store.bound, peak);
      overall.bound = addTurnoverAmounts(overall.bound, peak);
      this.helper(target, productField.pricedStock, 1);
      category.priced = overall.priced = true;
      if (store) store.priced = true;
    }
  }

  /** SUMIFS/COUNTIFS criteria selecting the visible products, optionally of one unit. */
  visibleProducts(unitKey?: string): string {
    const visible = `${this.span(productField.visible, this.overall)},1`;
    return unitKey === undefined ? visible : `${visible},${this.span(productField.unit, this.overall)},${this.unitIndexes.get(unitKey)}`;
  }

  /** Average stock cost and profitability of all visible products, placed under their columns. */
  overallMeasures(row: ExcelJS.Row, stockColumn: number, profitColumn: number) {
    const entry = this.overall;
    const count = this.ref(summaryField.count, row.number);
    const eligible = this.eligible(entry);
    this.helper(row, summaryField.count, { formula: `COUNTIFS(${eligible})`, result: entry.count });
    this.display(row, stockColumn, this.stock(row, entry, count, eligible), "right", "subtotal");
    this.display(row, profitColumn, this.profit(row, entry, count, eligible), "right", "subtotal");
    row.getCell(stockColumn).numFmt = AMOUNT_FORMAT;
    row.getCell(profitColumn).numFmt = PROFIT_FORMAT;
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
    this.display(title, 1, "Итоги", "left", "title");
    title.commit();
    this.grid(this.sheet.addRow([]), {
      store: this.splitStores ? "Магазин" : undefined,
      category: "Категория", idle: "ТБД", unit: slot => `Продано, ${this.unitLabels[slot]}`,
      stock: "Средний запас, ₸", sales: "Себестоимость продаж, ₸", excess: "Излишек запаса, ₸",
      purchase: "Закуп, ₸", profit: "Рентабельность, %"
    }, "header");

    let first = true;
    for (const { total, categories } of this.stores.values()) {
      if (!first) this.blank();
      first = false;
      for (const { label, scope } of categories.values()) this.writeScope(scope, label, "category", total?.label);
      if (total) this.writeScope(total.scope, "Итого", "subtotal", total.label);
    }
    this.writeScope(this.overall, "Всего", "subtotal");
    this.writeIdleWindows();
  }

  private windowDates(key: IdleWindowKey) {
    const { from, to, certified } = this.windows![key];
    const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
    const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    return { label: `${key === "month" ? "Прошлый месяц" : "Прошлый квартал"} (${day(from)}–${day(last)})`, certified };
  }

  private idleWindowText(rows: readonly TurnoverStandardRow[], key: IdleWindowKey) {
    if (!rows.length) return EMPTY;
    const totals = idleWindowTotals(rows, 0, rows.length, key);
    if (!this.windows![key].certified || !totals.certified) return IDLE_NOT_CALCULATED;
    return `${totals.idle} из ${totals.skus} (${comma(String(Math.round(10000 * totals.idle / totals.skus) / 100))}%)`;
  }

  /** Static result for the whole report: no formulas, so a product filter cannot change it. */
  private writeIdleWindows() {
    this.blank();
    const title = this.sheet.addRow([]);
    title.height = 21;
    this.display(title, 1, "ТБД по периодам", "left", "title");
    title.commit();
    const first = this.layout.store ?? this.layout.category;
    const months = this.windowDates("month"), quarters = this.windowDates("quarter");
    const header = this.sheet.addRow([]);
    const labels = [...(this.splitStores ? ["Магазин"] : []), months.label, quarters.label];
    labels.forEach((label, offset) => {
      this.display(header, first + offset, label, "left", "header");
      header.getCell(first + offset).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9EAF7" } };
    });
    header.height = 30;
    header.commit();
    const line = (label: string | undefined, rows: readonly TurnoverStandardRow[], style: GridStyle) => {
      const row = this.sheet.addRow([]);
      const values = [...(label === undefined ? [] : [label]), this.idleWindowText(rows, "month"), this.idleWindowText(rows, "quarter")];
      values.forEach((value, offset) => this.display(row, first + offset, value, "left", style));
      row.height = 15;
      row.commit();
    };
    if (this.splitStores) for (const { total, rows } of this.stores.values()) line(total!.label, rows, "category");
    line(this.splitStores ? "Всего" : undefined, this.allRows, "subtotal");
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
      this.grid(row, { store, category, idle: entry.membership ? EXCLUDED : EMPTY, unit: () => EXCLUDED,
        stock: EXCLUDED, sales: EXCLUDED, excess: EXCLUDED, purchase: EXCLUDED, profit: EXCLUDED }, style);
      return;
    }
    const count = this.ref(summaryField.count, row.number);
    const eligible = this.eligible(entry);
    this.helper(row, summaryField.count, { formula: `COUNTIFS(${eligible})`, result: entry.count });
    this.grid(row, {
      store, category,
      idle: this.idle(entry, count, eligible),
      unit: slot => this.quantity(row, entry, slot),
      stock: this.stock(row, entry, count, eligible),
      sales: this.money(row, entry, count, eligible, "sales"),
      excess: this.money(row, entry, count, eligible, "excess"),
      purchase: this.layout.purchase === undefined ? EXCLUDED : this.money(row, entry, count, eligible, "purchase"),
      profit: this.layout.profit === undefined ? EXCLUDED : this.profit(row, entry, count, eligible)
    }, style);
  }

  private grid(row: ExcelJS.Row, values: GridValues, style: GridStyle) {
    const { store, category, idle, units, stock, sales, excess, purchase, profit } = this.layout;
    if (store !== undefined && values.store !== undefined) this.display(row, store, values.store, "left", style);
    this.display(row, category, values.category, "left", style);
    this.display(row, idle, values.idle, "left", style);
    let last = Math.max(stock, sales, excess, purchase ?? 0, profit ?? 0);
    for (let slot = 0; slot < this.unitLabels.length; slot++) {
      const column = units[slot]!;
      this.display(row, column, values.unit(slot), "right", style);
      last = Math.max(last, column);
    }
    this.display(row, stock, values.stock, "right", style);
    this.display(row, sales, values.sales, "right", style);
    this.display(row, excess, values.excess, "right", style);
    if (purchase !== undefined) this.display(row, purchase, values.purchase, "right", style);
    if (profit !== undefined) this.display(row, profit, values.profit, "right", style);
    if (style === "header") {
      row.getCell(excess).note = "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0";
      if (profit !== undefined) row.getCell(profit).note = PROFIT_NOTE;
      for (let index = store ?? category; index <= last; index++) {
        if (!this.sheet.getColumn(index).hidden) {
          row.getCell(index).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9EAF7" } };
        }
      }
    } else {
      row.getCell(stock).numFmt = AMOUNT_FORMAT;
      row.getCell(sales).numFmt = AMOUNT_FORMAT;
      row.getCell(excess).numFmt = AMOUNT_FORMAT;
      if (purchase !== undefined) row.getCell(purchase).numFmt = AMOUNT_FORMAT;
      if (profit !== undefined) row.getCell(profit).numFmt = PROFIT_FORMAT;
    }
    row.height = style === "header" ? 30 : 15;
    row.commit();
  }

  private display(row: ExcelJS.Row, index: number, input: GridValue, horizontal: "left" | "right", style: GridStyle) {
    const cell = row.getCell(index);
    cell.value = typeof input === "string" ? input : { formula: input.formula, result: input.value };
    cell.font = { name: "Calibri", size: 11, bold: style !== "category" };
    cell.alignment = { horizontal, wrapText: style === "header", shrinkToFit: false, vertical: "middle" };
    if (style === "subtotal") cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
  }

  private stock(row: ExcelJS.Row, entry: Scope, count: string, eligible: string): Measure {
    const raw = this.ref(summaryField.stock, row.number);
    const boundRef = this.ref(productField.stockPeak, row.number);
    const { daily, bound, missing, priced } = entry.stock;
    this.helper(row, productField.stockPeak, { formula: `SUMIFS(${this.span(productField.stockPeak, entry)},${eligible})`,
      result: bound.toNumber() });
    const safe = `${boundRef}*100<2^${STOCK_CENTS_BITS}`;
    const isSafe = bound.lt(STOCK_LIMIT);
    // Product helpers and summary scratch share columns, but every SUMIFS is
    // bounded to the product rows and uses the same sortable visibility mask.
    for (let day = 0; day < daily.length; day++) {
      const field = this.dailyStart + day;
      this.helper(row, field, { formula: `SUMIFS(${this.span(field, entry)},${eligible})`, result: daily[day]!.toNumber() });
    }
    const first = this.ref(this.dailyStart, row.number);
    const last = this.ref(this.dailyStart + daily.length - 1, row.number);
    const calendar = `${first}:${last}`;
    const days = `COUNTIF(${calendar},">0")`;
    let weightedSum = `SUMIF(${calendar},">0")`, weight = days;
    if (daily.length > 2) {
      // Add the positive interior days a second time; endpoints have half weight.
      const interior = `${this.ref(this.dailyStart + 1, row.number)}:${this.ref(this.dailyStart + daily.length - 2, row.number)}`;
      weightedSum += `+SUMIF(${interior},">0")`;
      weight += `+COUNTIF(${interior},">0")`;
    }
    const average = isSafe ? chronologicalTurnoverStock(daily, value => value).average! : ZERO_AMOUNT;
    const numericCost = average.toNumber();
    this.helper(row, summaryField.stock, { formula: `IF(AND(${safe},${days}>0),(${weightedSum})/(${weight}),0)`, result: numericCost });
    const complete = `SUMIFS(${this.span(productField.missingStock, entry)},${eligible})=0`;
    const hasPrice = `SUMIFS(${this.span(productField.pricedStock, entry)},${eligible})>0`;
    const partial = `${literal(PARTIAL)}&${unbreakable(`FIXED(${raw},2)`)}&${EXCEL_NBSP}&"${CURRENCY}"`;
    const formula = ifNonempty(count,
      `IF(${safe},IF(${complete},${raw},IF(${hasPrice},${partial},${literal(NOT_CALCULATED)})),${literal(NOT_CALCULATED)})`, literal(EXCLUDED));
    const value = !isSafe || (missing && !priced) ? NOT_CALCULATED :
      missing ? `${PARTIAL}${russianNumber(fixedHundredths(average))}${MONEY_SUFFIX}` : numericCost;
    return { formula, value };
  }

  private money(row: ExcelJS.Row, entry: Scope, count: string, eligible: string, field: MoneyField): Measure {
    const amount = entry[field];
    if (!amount.known) return {
      formula: ifNonempty(count, literal(NOT_CALCULATED), literal(EXCLUDED)), value: NOT_CALCULATED
    };
    const raw = this.ref(summaryField[field], row.number);
    const arithmetic = this.exact[field];
    const range = this.span(productField[field], entry);
    const known = `COUNTIFS(${eligible},${range},"<>")`;
    const partial = field === "sales"
      ? `OR(${known}<${count},SUMIFS(${this.span(productField.partialSales, entry)},${eligible})>0)`
      : `${known}<${count}`;
    const usable = field === "sales"
      ? `AND(${known}>0,OR(NOT(${partial}),SUMIFS(${this.span(productField.pricedSales, entry)},${eligible})>0))`
      : `${known}>0`;
    const exact = excelValue(amount.sum);
    const limb = arithmetic.usesLimbs() ? arithmetic.formula(row, entry.first, entry.last, 0, eligible) : undefined;
    this.helper(row, summaryField[field], {
      formula: limb?.raw ?? `SUMIFS(${range},${eligible})/1E${arithmetic.places()}`, result: exact
    });
    const text = unbreakable(`FIXED(${raw},2)`);
    const formatted = limb ? `IF(ISNUMBER(${raw}),${text},${limb.rounded})` : text;
    const complete = `AND(NOT(${partial}),ISNUMBER(${raw}))`;
    const labels = `IF(${partial},${literal(PARTIAL)},"")&${formatted}&${EXCEL_NBSP}&"${CURRENCY}"`;
    const formula = ifNonempty(count,
      `IF(${usable},IF(${complete},${raw},${labels}),${literal(NOT_CALCULATED)})`, literal(EXCLUDED));
    const isPartial = amount.known < entry.count || (field === "sales" && entry.partialSales);
    if (!isPartial && typeof exact === "number") return { formula, value: exact };
    if (field === "sales" && isPartial && !entry.pricedSales) return { formula, value: NOT_CALCULATED };
    const fixed = fixedHundredths(amount.sum);
    const value = `${isPartial ? PARTIAL : ""}${typeof exact === "number" ? russianNumber(fixed) : comma(fixed)}${MONEY_SUFFIX}`;
    return { formula, value };
  }

  /** (Σ revenue − Σ purchase) / Σ purchase × 100 over the visible products whose revenue and purchase are both known. */
  private profit(row: ExcelJS.Row, entry: Scope, count: string, eligible: string): Measure {
    const pairs = `COUNTIFS(${eligible},${this.span(productField.pairPurchase, entry)},"<>")`;
    const purchase = `SUMIFS(${this.span(productField.pairPurchase, entry)},${eligible})`;
    const sales = `SUMIFS(${this.span(productField.pairSales, entry)},${eligible})`;
    const raw = this.ref(summaryField.profit, row.number);
    const { pairs: known, pairSales, pairPurchase } = entry;
    const value = pairPurchase.gt(0) ? pairSales.minus(pairPurchase).div(pairPurchase).times(100) : null;
    this.helper(row, summaryField.profit, {
      formula: `IF(${purchase}>0,(${sales}-${purchase})/${purchase}*100,0)`, result: value === null ? 0 : value.toNumber()
    });
    const partial = `${literal(PARTIAL)}&${unbreakable(`FIXED(${raw},2)`)}&"%"`;
    const formula = ifNonempty(count, `IF(${pairs}=0,${literal(NOT_CALCULATED)},IF(${purchase}<=0,${literal(EXCLUDED)},` +
      `IF(${pairs}<${count},${partial},${raw})))`, literal(EXCLUDED));
    if (!known) return { formula, value: NOT_CALCULATED };
    if (value === null) return { formula, value: EXCLUDED };
    return { formula, value: known < entry.count ? `${PARTIAL}${russianNumber(fixedHundredths(value))}%` : value.toNumber() };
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

  private quantity(row: ExcelJS.Row, entry: Scope, slot: number): GridValue {
    const id = slot + 1;
    const unit = entry.units.get(id);
    if (!unit) return EXCLUDED;
    const units = this.span(productField.unit, unit);
    const eligible = `${units},${id},${this.eligible(entry, unit)}`;
    const count = `COUNTIFS(${eligible})`;
    if (!unit.known) return {
      formula: ifNonempty(count, literal(NOT_CALCULATED), literal(EXCLUDED)), value: NOT_CALCULATED
    };
    const arithmetic = this.exact.quantity;
    const quantity = this.span(productField.quantity, unit);
    const known = `COUNTIFS(${eligible},${quantity},"<>")`;
    const exact = excelValue(unit.sum);
    const limb = arithmetic.usesLimbs(slot) ? arithmetic.formula(row, unit.first, unit.last, slot, eligible) : undefined;
    const rawField = summaryField.unitStart + slot;
    if (!limb) this.helper(row, rawField, { formula: `SUMIFS(${quantity},${eligible})/1E${arithmetic.places(slot)}`, result: exact });
    const raw = limb?.raw ?? this.ref(rawField, row.number);
    const rounded = `ROUND(${raw},2)`;
    const decimals = `IF(${rounded}=ROUND(${rounded},0),0,IF(${rounded}=ROUND(${rounded},1),1,2))`;
    const formatted = unbreakable(`FIXED(${rounded},${decimals})`);
    const display = limb ? `IF(ISNUMBER(${raw}),${formatted},${limb.rounded})` : formatted;
    const formula = ifNonempty(count, ifNonempty(known,
      `IF(${known}<${count},${literal(PARTIAL)},"")&${display}`, literal(NOT_CALCULATED)), literal(EXCLUDED));
    const fixed = fixedHundredths(unit.sum).replace(/\.?0+$/, "");
    const value = `${unit.known < unit.count ? PARTIAL : ""}${typeof exact === "number" ? russianNumber(fixed) : comma(fixed)}`;
    return { formula, value };
  }
}
