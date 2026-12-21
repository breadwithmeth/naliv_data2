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
export const PROFIT_NOTE = "(Себестоимость продаж − Закуп) / Закуп × 100. Если закупа за период не было — пусто";
export const CURRENCY = "₸";
export const MONEY_SUFFIX = `${NBSP}${CURRENCY}`;
export const AMOUNT_FORMAT = '#,##0.00" ₸"';
export const STOCK_CENTS_BITS = 53;
export const STOCK_LIMIT = new D(2 ** STOCK_CENTS_BITS).div(100);
export const UNSAFE_STOCK_PEAK = new D("1e16");

export const productField = { visible: 0, idle: 1, sales: 2, partialSales: 3, pricedSales: 4, missingStock: 5, pricedStock: 6,
  unit: 7, quantity: 8, category: 9, store: 10, stockPeak: 11, excess: 12, purchase: 13, pairSales: 14, pairPurchase: 15 } as const;
export const summaryField = { count: 16, stock: 17, sales: 18, excess: 19, purchase: 20, profit: 21, unitStart: 22 } as const;
export type CellResult = string | number;
export type Amount = { sum: Decimal; known: number };
export type Bounds = { first: number; last: number };
export type UnitAmount = Amount & Bounds & { count: number };
export type Stock = { daily: Decimal[]; bound: Decimal; missing: boolean; priced: boolean };
export type Membership = { field: typeof productField.category | typeof productField.store; id: number };
export type Scope = Bounds & {
  membership?: Membership; count: number; idle: number; stock: Stock; sales: Amount; excess: Amount; purchase: Amount;
  /** Sales and purchase of the products where both are fully known: the base of a profitability total. */
  pairs: number; pairSales: Decimal; pairPurchase: Decimal;
  partialSales: boolean; pricedSales: boolean; units: Map<number, UnitAmount>;
};
export type NamedScope = { label: string; scope: Scope };
export type StoreScope = { categories: Map<string | null, NamedScope>; total?: NamedScope; rows: TurnoverStandardRow[] };
export type Layout = { store?: number; category: number; idle: number; units: readonly number[];
  stock: number; sales: number; excess: number; purchase?: number; profit?: number };
export type MoneyField = "sales" | "excess" | "purchase";
export type Sale = { value: Decimal | null; partial: boolean; estimated: boolean; priced: boolean };
export type Measure = { value: CellResult; formula: string };
export type GridValue = string | Measure;
export type GridValues = { store?: string; category: string; idle: GridValue; unit: (slot: number) => GridValue;
  stock: GridValue; sales: GridValue; excess: GridValue; purchase: GridValue; profit: GridValue };
export type GridStyle = "title" | "header" | "category" | "subtotal";

export function amount(): Amount {
  return { sum: ZERO_AMOUNT, known: 0 };
}

export function scope(periodDays: number, membership?: Membership): Scope {
  return { membership, count: 0, first: 0, last: 0, idle: 0,
    stock: { daily: Array<Decimal>(periodDays).fill(ZERO_AMOUNT), bound: ZERO_AMOUNT, missing: false, priced: false },
    sales: amount(), excess: amount(), purchase: amount(), pairs: 0, pairSales: ZERO_AMOUNT, pairPurchase: ZERO_AMOUNT,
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

export function record(entry: Scope, row: number, idle: boolean, sale: Sale, excess: Decimal | null, id: number, quantity: Decimal | null,
  purchase: Decimal | null) {
  entry.first ||= row;
  entry.last = row;
  entry.count++;
  if (idle) entry.idle++;
  entry.partialSales ||= sale.partial;
  entry.pricedSales ||= sale.priced;
  recordAmount(entry.sales, sale.value);
  recordAmount(entry.excess, excess);
  recordAmount(entry.purchase, purchase);
  if (!sale.partial && sale.value !== null && purchase !== null) {
    entry.pairs++;
    entry.pairSales = addTurnoverAmounts(entry.pairSales, sale.value);
    entry.pairPurchase = addTurnoverAmounts(entry.pairPurchase, purchase);
  }
  let unit = entry.units.get(id);
  if (!unit) entry.units.set(id, unit = { count: 0, first: row, last: row, ...amount() });
  unit.last = row;
  unit.count++;
  recordAmount(unit, quantity);
}
