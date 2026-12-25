import ExcelJS from "exceljs";
import { D, ZERO_AMOUNT, addTurnoverAmounts, amountNumber, type Decimal } from "../turnover-decimal.js";
import { TurnoverExactFilterAmounts } from "../turnover-exact-filter-amounts.js";
import type { TurnoverStandardRow } from "../turnover-types.js";

export const NBSP = "\u00a0";
export const EXCEL_NBSP = "_xlfn.UNICHAR(160)";
export const NOT_CALCULATED = "Не рассчитано";
export const PARTIAL = "Частично: ";
export const EXCLUDED = "—";
export const EMPTY = "Нет позиций";
export const IDLE_NOT_CALCULATED = "Не рассчитан";
export const PROFIT_FORMAT = '0.00"%"';
export const CURRENCY = "₸";
export const MONEY_SUFFIX = `${NBSP}${CURRENCY}`;
export const AMOUNT_FORMAT = '#,##0.00" ₸"';
export const QUANTITY_FORMAT = "#,##0.00";
export const STOCK_CENTS_BITS = 53;
export const STOCK_LIMIT = new D(2 ** STOCK_CENTS_BITS).div(100);
export const UNSAFE_STOCK_PEAK = new D("1e16");

export const productField = { visible: 0, idle: 1, sales: 2, partialSales: 3, pricedSales: 4, missingStock: 5, pricedStock: 6,
  unit: 7, quantity: 8, category: 9, store: 10, stockPeak: 11, excess: 12, purchase: 13, pairRevenue: 14, pairPurchase: 15,
  revenue: 16, purchaseQty: 17, missingQuantity: 18 } as const;
export const summaryField = { count: 19, stock: 20, sales: 21, excess: 22, purchase: 23, profit: 24, revenue: 25, quantity: 26, purchaseQty: 27, end: 28 } as const;
export type CellResult = string | number;
export type Amount = { sum: Decimal; known: number };
export type Bounds = { first: number; last: number };
/** Products of one unit in a scope. `daily` holds their summed closing quantities, or null when any is unknown. */
export type UnitAmount = Amount & Bounds & { count: number; purchase: Amount; daily: Decimal[] | null };
export type Stock = { daily: Decimal[]; bound: Decimal; missing: boolean; priced: boolean };
export type Membership = { field: typeof productField.category | typeof productField.store; id: number };
export type Scope = Bounds & {
  membership?: Membership; count: number; idle: number; stock: Stock; sales: Amount; excess: Amount; purchase: Amount; revenue: Amount;
  /** Retail revenue and purchase of the products where both are known: the base of a profitability total. */
  pairs: number; pairRevenue: Decimal; pairPurchase: Decimal;
  partialSales: boolean; pricedSales: boolean; units: Map<number, UnitAmount>;
};
export type NamedScope = { label: string; scope: Scope };
export type StoreScope = { categories: Map<string | null, NamedScope>; total?: NamedScope; rows: TurnoverStandardRow[] };
/** Public columns of one unit row; the ratio columns exist only in a quantity report. */
export type RatioColumns = { days: readonly { column: number; index: number; half: boolean; label: string }[];
  weighted: number; average: number; coefficient: number; periodDays: number; turnoverDays: number };
export type Layout = { store?: number; category: number; idle: number; unit: number;
  quantity: { label: string; column: number }; purchaseQty?: number; ratios?: RatioColumns;
  stock: number; sales: number; excess: number; revenue?: number; purchase?: number; profit?: number };
export type MoneyField = "sales" | "excess" | "purchase" | "revenue";
/** Known amounts of one product; null is unknown, never zero. */
export type Position = { row: number; idle: boolean; sale: Sale; excess: Decimal | null; revenue: Decimal | null; purchase: Decimal | null;
  unit: number; quantity: Decimal | null; purchaseQty: Decimal | null };
export type Sale = { value: Decimal | null; partial: boolean; estimated: boolean; priced: boolean };
export type Measure = { value: CellResult; formula: string };
export type GridValue = string | Measure;
export type GridStyle = "title" | "header" | "category" | "subtotal";

export function amount(): Amount {
  return { sum: ZERO_AMOUNT, known: 0 };
}

export function scope(periodDays: number, membership?: Membership): Scope {
  return { membership, count: 0, first: 0, last: 0, idle: 0,
    stock: { daily: Array<Decimal>(periodDays).fill(ZERO_AMOUNT), bound: ZERO_AMOUNT, missing: false, priced: false },
    sales: amount(), excess: amount(), purchase: amount(), revenue: amount(), pairs: 0, pairRevenue: ZERO_AMOUNT, pairPurchase: ZERO_AMOUNT,
    partialSales: false, pricedSales: false, units: new Map() };
}

export function namedScope(periodDays: number, field: Membership["field"], id: number): NamedScope {
  return { label: "", scope: scope(periodDays, { field, id }) };
}

export function excelValue(value: Decimal): CellResult {
  const numeric = amountNumber(value);
  return numeric !== null && value.e >= -307 && value.e <= 307 && value.eq(numeric.toPrecision(15)) ? numeric : value.toFixed();
}

export function recordAmount(entry: Amount, exact: Decimal | null) {
  if (exact === null) return;
  entry.known++;
  entry.sum = addTurnoverAmounts(entry.sum, exact);
}

export function literal(text: string) {
  return `"${text.replaceAll('"', '""')}"`;
}

export function comma(value: string) {
  return value.replace(".", ",");
}

export function unbreakable(formula: string) {
  return `SUBSTITUTE(${formula}," ",${EXCEL_NBSP})`;
}

// Match the Russian cache display without converting the rounded decimal string to a number.
export function russianNumber(value: string) {
  return value.replace(/\d(?=(?:\d{3})+(?:\.|$))/g, `$&${NBSP}`).replace(".", ",");
}

export function fixedHundredths(value: Decimal) {
  const rounded = value.toFixed(2, D.ROUND_HALF_UP);
  return rounded === "-0.00" ? "0.00" : rounded;
}

export function ifNonempty(count: string, formula: string, empty = '""') {
  return `IF(${count}=0,${empty},${formula})`;
}

// Numeric-mode reports guarantee that every possible signed sum of the scaled
// integer operands fits Excel's 15 digits. In exact mode the same column is a
// presence marker while the limb columns store the actual value.
export function writeAmount(row: ExcelJS.Row, column: number, value: Decimal, arithmetic: TurnoverExactFilterAmounts, slot = 0) {
  if (arithmetic.usesLimbs(slot)) {
    row.getCell(column).value = 1;
    arithmetic.product(row, value, slot);
  } else {
    row.getCell(column).value = Number(value.toFixed(arithmetic.places(slot)).replace(".", ""));
  }
}

/** Adds a product to a scope and returns its unit entry; `periodDays` is 0 when daily quantities are not totalled. */
export function record(entry: Scope, position: Position, periodDays: number): UnitAmount {
  const { row, idle, sale, excess, revenue, purchase, quantity, purchaseQty } = position;
  entry.first ||= row;
  entry.last = row;
  entry.count++;
  if (idle) entry.idle++;
  entry.partialSales ||= sale.partial;
  entry.pricedSales ||= sale.priced;
  recordAmount(entry.sales, sale.value);
  recordAmount(entry.excess, excess);
  recordAmount(entry.purchase, purchase);
  recordAmount(entry.revenue, revenue);
  if (revenue !== null && purchase !== null) {
    entry.pairs++;
    entry.pairRevenue = addTurnoverAmounts(entry.pairRevenue, revenue);
    entry.pairPurchase = addTurnoverAmounts(entry.pairPurchase, purchase);
  }
  let unit = entry.units.get(position.unit);
  if (!unit) entry.units.set(position.unit, unit = { count: 0, first: row, last: row, purchase: amount(),
    daily: Array<Decimal>(periodDays).fill(ZERO_AMOUNT), ...amount() });
  unit.last = row;
  unit.count++;
  recordAmount(unit, quantity);
  recordAmount(unit.purchase, purchaseQty);
  return unit;
}
