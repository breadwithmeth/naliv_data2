import { exactTurnoverRatios, hasKnownTurnoverUnit } from "./turnover-domain.js";
import {
  ZERO_AMOUNT as zero, addTurnoverAmounts, chronologicalTurnoverStock, getTurnoverAmount, multiplyTurnoverAmounts, subtractTurnoverAmounts,
  turnoverAmounts, type Decimal
} from "./turnover-decimal.js";
import { turnoverUnitDisplayName } from "./turnover-presentation.js";
import type { TurnoverRow } from "./turnover-types.js";

export function previewUnitKey(row: Pick<TurnoverRow, "unit" | "daily">): string | null {
  const key = row.daily[0]?.unitKey;
  if (key?.startsWith("unknown:") || (!key && !hasKnownTurnoverUnit(row.unit))) return null;
  return /^шт\.?$/iu.test(turnoverUnitDisplayName(row.unit, key)) ? "unit:pieces" : key ?? row.unit;
}

type ExactFields = { exact?: Partial<Record<string, string>> };
type Series = { daily: (Decimal | null)[]; sales: Decimal | null; unit: string };
type MoneyDay = { date: string; quantity: null; stockCost: number | null; stockCostEstimated?: boolean;
  exact?: Partial<Record<"stockCost", string>> };

export type PreviewMoney = ExactFields & {
  averageCost: number | null; periodSales: ExactFields & { cost: number | null; estimated?: true };
  turnoverCost: number | null; turnoverCostDays: number | null; stockCostEstimated?: boolean;
  partialStockCost?: boolean; partialSalesCost?: boolean;
};

/** A known period price wins. Otherwise only dated, valued sales contribute;
 * zero on a day with no sales is not evidence of a price for unvalued sales. */
export function knownPeriodSalesCost(row: Pick<TurnoverRow, "periodSales" | "daily">, dates: readonly string[]) {
  const period = getTurnoverAmount(row.periodSales, "cost");
  if (period !== null) return { value: period, partial: false, estimated: row.periodSales.estimated === true,
    priced: !period.isZero() || !!getTurnoverAmount(row.periodSales, "quantity")?.abs().gt(0) };
  let sum = zero, priced = false, estimated = false;
  for (let i = 0; i < dates.length; i++) {
    const day = row.daily[i];
    if (!day || day.date !== dates[i]) continue;
    const value = getTurnoverAmount(day, "salesCost");
    if (value === null) continue;
    sum = addTurnoverAmounts(sum, value);
    estimated ||= day.salesCostEstimated === true;
    priced ||= !value.isZero() || !!getTurnoverAmount(day, "salesQty")?.abs().gt(0);
  }
  return { value: priced ? sum : null, partial: true, estimated: priced && estimated, priced };
}

type ExcessStockRow = Pick<TurnoverRow, "closingCost" | "exact" | "periodSales" | "daily">;
export type ExcessStockAmount = { value: Decimal | null };

export function excessStockCost(row: ExcessStockRow, dates: readonly string[]): ExcessStockAmount {
  const closing = getTurnoverAmount(row, "closingCost");
  if (closing === null) return { value: null };
  const sales = knownPeriodSalesCost(row, dates);
  if (sales.value === null || sales.partial) return { value: null };
  if (closing.lte(0)) return { value: zero };
  if (sales.value.lte(0)) return { value: closing };
  return { value: closing.gt(sales.value) ? subtractTurnoverAmounts(closing, sales.value) : zero };
}

/** Sum product excesses before displaying a scope; an unpriced product is not a zero. */
export function previewExcessStockTotal(
  rows: readonly ExcessStockRow[], start: number, end: number, dates: readonly string[]
): ExcessStockAmount & { partial: boolean } {
  let value: Decimal | null = null;
  let missing = false;
  for (let index = start; index < end; index++) {
    const product = excessStockCost(rows[index]!, dates).value;
    if (product === null) missing = true;
    else value = addTurnoverAmounts(value ?? zero, product);
  }
  return { value, partial: value !== null && missing };
}

export function previewMoneyTotals(
  rows: readonly Pick<TurnoverRow, "periodSales" | "daily">[], start: number, end: number, dates: readonly string[],
  complete?: PreviewMoney, includeCalendar = false
): PreviewMoney & { calendar?: MoneyDay[] } {
  const needsStock = (complete?.exact?.averageCost ?? complete?.averageCost) == null;
  const needsSales = (complete?.periodSales.exact?.cost ?? complete?.periodSales.cost) == null;
  if (complete && !needsStock && !needsSales) return complete;

  const stock = needsStock ? dates.map(() => ({ cost: zero, estimated: false, missing: false })) : [];
  let missingStock = false, hasPricedStock = false;
  let missingSales = false, hasPricedSales = false, salesEstimated = false;
  let sales = zero;
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    if (needsSales) {
      const contribution = knownPeriodSalesCost(row, dates);
      if (contribution.value !== null) sales = addTurnoverAmounts(sales, contribution.value);
      missingSales ||= contribution.partial;
      hasPricedSales ||= contribution.priced;
      salesEstimated ||= contribution.estimated;
    }
    if (!needsStock) continue;
    const samples = row.daily;
    for (let day = 0; day < dates.length; day++) {
      const sample = samples[day]?.date === dates[day] ? samples[day] : undefined;
      const cost = sample ? getTurnoverAmount(sample, "stockCost") : null;
      const daily = stock[day]!;
      if (cost === null) missingStock = daily.missing = true;
      else {
        daily.cost = addTurnoverAmounts(daily.cost, cost)!;
        daily.estimated ||= sample?.stockCostEstimated === true;
        hasPricedStock ||= !cost.isZero();
      }
    }
  }
  // Only known amounts enter the subtotal. Days without positive valued stock
  // have no weight in the chronological average.
  const averageCost = needsStock ? (hasPricedStock || !missingStock
    ? chronologicalTurnoverStock(stock, day => day.cost).average : null) : getTurnoverAmount(complete!, "averageCost");
  const cost = needsSales ? (hasPricedSales || !missingSales ? sales : null) : getTurnoverAmount(complete!.periodSales, "cost");
  const partialStockCost = averageCost !== null && needsStock && (complete !== undefined || missingStock);
  const partialSalesCost = cost !== null && needsSales && (complete !== undefined || missingSales);
  const partial = partialStockCost || partialSalesCost;
  const ratios = !partial && !complete ? exactTurnoverRatios(cost, averageCost, dates.length) : null;
  const stockFields = turnoverAmounts({ averageCost }), salesFields = turnoverAmounts({ cost });
  return {
    ...stockFields, exact: stockFields.exact && complete?.exact ? { ...complete.exact, ...stockFields.exact } : stockFields.exact ?? complete?.exact,
    periodSales: { ...salesFields, exact: salesFields.exact && complete?.periodSales.exact
      ? { ...complete.periodSales.exact, ...salesFields.exact } : salesFields.exact ?? complete?.periodSales.exact,
      ...(cost !== null && (needsSales ? salesEstimated : complete?.periodSales.estimated) ? { estimated: true as const } : {}) },
    partialStockCost, partialSalesCost,
    ...(includeCalendar ? { calendar: stock.map(({ cost, estimated, missing }, index) => ({
      date: dates[index]!, quantity: null, ...turnoverAmounts({ stockCost: missing ? null : cost }),
      ...(estimated && !missing ? { stockCostEstimated: true } : {})
    })) } : {}),
    stockCostEstimated: needsStock ? averageCost !== null && stock.some(day => day.estimated && day.cost.gt(0)) : complete?.stockCostEstimated,
    turnoverCost: partial ? null : complete?.turnoverCost ?? ratios?.coefficient ?? null,
    turnoverCostDays: partial ? null : complete?.turnoverCostDays ?? ratios?.days ?? null
  };
}

/** Reduce the original group, not the rows shown by the preview filter. */
export function categoryPreviewTotals(
  rows: readonly Pick<TurnoverRow, "unit" | "periodSales" | "daily">[], start: number, end: number, dates: readonly string[], moneyCalendar = false
) {
  const units = new Map<string, Series>();
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    const unitKey = previewUnitKey(row);
    let unit = unitKey === null ? undefined : units.get(unitKey);
    if (unitKey !== null && !unit) {
      unit = { daily: dates.map(() => zero), sales: zero, unit: unitKey === "unit:pieces" ? "шт" : row.unit };
      units.set(unitKey, unit);
    }
    if (unit) {
      unit.sales = addTurnoverAmounts(unit.sales, getTurnoverAmount(row.periodSales, "quantity"));
      const samples = row.daily;
      for (let day = 0; day < dates.length; day++) {
        const next = samples[day];
        const quantity = next?.date === dates[day] ? getTurnoverAmount(next, "quantity") : null;
        unit.daily[day] = addTurnoverAmounts(unit.daily[day]!, quantity);
      }
    }
  }
  const byUnit = [...units].map(([unitKey, { unit, daily: series, sales }]) => {
    const averageQty = chronologicalTurnoverStock(series, quantity => quantity).average;
    const { coefficient, days } = exactTurnoverRatios(sales, averageQty, dates.length);
    const daily = series.map((quantity, i) => ({ date: dates[i]!, unitKey, ...turnoverAmounts({ quantity }), stockCost: null }));
    return { unitKey, unit, daily, ...turnoverAmounts({ averageQty }), averageCost: null,
      periodSales: { ...turnoverAmounts({ quantity: sales }), cost: null },
      turnoverQty: coefficient, turnoverQtyDays: days, turnoverCost: null, turnoverCostDays: null };
  }).sort((left, right) => left.unit.localeCompare(right.unit, "ru") || left.unitKey.localeCompare(right.unitKey));
  const { calendar, ...money } = previewMoneyTotals(rows, start, end, dates, undefined, moneyCalendar);
  return { total: { ...money, unit: null, daily: calendar ?? [], averageQty: null, turnoverQty: null,
    turnoverQtyDays: null, periodSales: { ...money.periodSales, quantity: null } }, byUnit };
}

export type IdleTotals = ExactFields & {
  /** Every position of the original group, including the ones that moved. */
  skus: number;
  idle: number;
  /** ТБД, %: idle / (skus / 100). Null for an empty group. */
  share: number | null;
  byUnit: (ExactFields & { unitKey: string; unit: string; quantity: number | null })[];
  /** Idle positions without a confirmed unit are counted but never added to a unit. */
  unknownUnit: number;
  stockCost: number | null;
  stockCostEstimated: boolean;
  partialStockCost: boolean;
};

export function idleShare(idle: number, skus: number): number | null {
  return skus > 0 ? idle * 100 / skus : null;
}

/** Reduce the original rows of one scope; unknown stock values are never turned into zeros. */
export function previewIdleTotals(
  rows: readonly Pick<TurnoverRow, "unit" | "daily" | "idleStock" | "exact" | "closingQty" | "closingCost" | "closingCostEstimated">[],
  start: number, end: number
): IdleTotals {
  const units = new Map<string, { unit: string; quantity: Decimal | null }>();
  let idle = 0, unknownUnit = 0, cost = zero, pricedRows = 0, unpricedRows = 0, estimated = false;
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    if (row.idleStock !== true) continue;
    idle++;
    const unitKey = previewUnitKey(row);
    if (unitKey === null) unknownUnit++;
    else {
      const entry = units.get(unitKey) ?? { unit: unitKey === "unit:pieces" ? "шт" : row.unit, quantity: zero };
      entry.quantity = addTurnoverAmounts(entry.quantity, getTurnoverAmount(row, "closingQty"));
      units.set(unitKey, entry);
    }
    const value = getTurnoverAmount(row, "closingCost");
    if (value !== null) { cost = addTurnoverAmounts(cost, value)!; pricedRows++; estimated ||= row.closingCostEstimated === true; }
    else unpricedRows++;
  }
  return {
    skus: Math.max(0, end - start), idle, share: idleShare(idle, end - start),
    byUnit: [...units].map(([unitKey, { unit, quantity }]) => ({ unitKey, unit, ...turnoverAmounts({ quantity }) }))
      .sort((a, b) => a.unit.localeCompare(b.unit, "ru") || a.unitKey.localeCompare(b.unitKey)),
    unknownUnit,
    ...turnoverAmounts({ stockCost: pricedRows ? cost : null }), stockCostEstimated: estimated,
    partialStockCost: pricedRows > 0 && unpricedRows > 0
  };
}

/** (sales cost − purchase cost) / purchase cost × 100. Null for an unknown input or a purchase that is not positive; negative results are valid. */
export function profitabilityPercent(salesCost: Decimal | null, purchaseCost: Decimal | null): Decimal | null {
  if (salesCost === null || purchaseCost === null || !purchaseCost.gt(0)) return null;
  return multiplyTurnoverAmounts(subtractTurnoverAmounts(salesCost, purchaseCost), 100).div(purchaseCost);
}

type PurchaseRow = Pick<TurnoverRow, "unit" | "daily" | "purchaseQty" | "purchaseCost" | "exact">;
type ProfitRow = PurchaseRow & Pick<TurnoverRow, "periodSales">;

export type PurchaseTotals = {
  /** Sum of the known position purchases, ₸; null when no position is known (or the scope is empty). */
  cost: Decimal | null;
  /** Some positions are unknown, so `cost` covers only part of the scope. */
  partial: boolean;
  /** Quantity per confirmed unit, as for sales: different units are never added together. */
  byUnit: Map<string, { unit: string; quantity: Decimal | null; partial: boolean }>;
  /** Positions without a confirmed unit contribute to the cost but to no unit quantity. */
  unknownUnit: number;
  exact?: Partial<Record<"cost", string>>;
};

/** Reduce the original rows of one scope; an unknown purchase is never turned into zero. */
export function purchaseTotals(rows: readonly PurchaseRow[], start: number, end: number): PurchaseTotals {
  const byUnit = new Map<string, { unit: string; quantity: Decimal | null; partial: boolean; known: boolean }>();
  let cost: Decimal = zero, known = false, missing = false, unknownUnit = 0;
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    const amount = getTurnoverAmount(row, "purchaseCost");
    if (amount === null) missing = true; else { cost = addTurnoverAmounts(cost, amount); known = true; }
    const unitKey = previewUnitKey(row);
    if (unitKey === null) { unknownUnit++; continue; }
    const entry = byUnit.get(unitKey) ?? { unit: unitKey === "unit:pieces" ? "шт" : row.unit, quantity: null, partial: false, known: false };
    const quantity = getTurnoverAmount(row, "purchaseQty");
    if (quantity === null) entry.partial = true;
    else { entry.quantity = addTurnoverAmounts(entry.quantity ?? zero, quantity); entry.known = true; }
    byUnit.set(unitKey, entry);
  }
  const value = known ? cost : null;
  const units = new Map([...byUnit].map(([key, { unit, quantity, partial, known: any }]) =>
    [key, { unit, quantity, partial: any && partial }] as const));
  const exact = turnoverAmounts({ cost: value }).exact;
  return { cost: value, partial: known && missing, byUnit: units, unknownUnit, ...(exact ? { exact } : {}) };
}

/** Profitability of one position; blank when the purchase is zero or unknown or the sales cost is unknown or partial. */
export function rowProfitabilityPercent(row: Pick<TurnoverRow, "periodSales" | "daily" | "purchaseCost" | "exact">, dates: readonly string[]): Decimal | null {
  const sales = knownPeriodSalesCost(row, dates);
  return sales.partial ? null : profitabilityPercent(sales.value, getTurnoverAmount(row, "purchaseCost"));
}

export type ProfitabilityTotal = {
  /** Percent units (12.34 = 12,34 %). Null unless status is "ok". */
  value: Decimal | null;
  /** ok: calculated; partial: some sales cost or purchase is unknown ("—" / "Не рассчитано"); blank: purchases total 0 or less. */
  status: "ok" | "partial" | "blank";
  salesCost: Decimal | null;
  purchaseCost: Decimal | null;
};

/** (Σ sales cost − Σ purchase cost) / Σ purchase cost × 100 over the scope — never an average of row percentages. */
export function profitabilityTotal(rows: readonly ProfitRow[], start: number, end: number, dates: readonly string[]): ProfitabilityTotal {
  let sales: Decimal = zero, purchase: Decimal = zero, unknown = end <= start;
  for (let index = start; index < end && !unknown; index++) {
    const row = rows[index]!;
    const rowSales = knownPeriodSalesCost(row, dates);
    const rowPurchase = getTurnoverAmount(row, "purchaseCost");
    if (rowSales.partial || rowSales.value === null || rowPurchase === null) { unknown = true; break; }
    sales = addTurnoverAmounts(sales, rowSales.value);
    purchase = addTurnoverAmounts(purchase, rowPurchase);
  }
  if (unknown) return { value: null, status: "partial", salesCost: null, purchaseCost: null };
  if (!purchase.gt(0)) return { value: null, status: "blank", salesCost: sales, purchaseCost: purchase };
  return { value: profitabilityPercent(sales, purchase), status: "ok", salesCost: sales, purchaseCost: purchase };
}

export type IdleWindowKey = "month" | "quarter";
export type IdleWindowTotals = { idle: number; skus: number; share: number | null; certified: boolean };

/** Prior-window ТБД of one scope. Any position that is null or missing makes the whole share unproven. */
export function idleWindowTotals(
  rows: readonly Pick<TurnoverRow, "idlePrevMonth" | "idlePrevQuarter">[], start: number, end: number, window: IdleWindowKey
): IdleWindowTotals {
  let idle = 0, known = true;
  for (let index = start; index < end; index++) {
    const flag = window === "month" ? rows[index]!.idlePrevMonth : rows[index]!.idlePrevQuarter;
    if (flag === true) idle++;
    else if (flag !== false) known = false;
  }
  const skus = Math.max(0, end - start);
  const certified = known && skus > 0;
  return { idle, skus, share: certified ? idleShare(idle, skus) : null, certified };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Previous calendar month and quarter before the one containing `from` (YYYY-MM-DD), half-open [from, to). */
export function previousCalendarWindows(from: string): Record<IdleWindowKey, { from: string; to: string }> {
  const year = Number(from.slice(0, 4)), month = Number(from.slice(5, 7));
  const monthIndex = year * 12 + month - 1;
  const first = (index: number) => `${String(Math.floor(index / 12)).padStart(4, "0")}-${pad(index % 12 + 1)}-01`;
  const quarterIndex = year * 12 + Math.floor((month - 1) / 3) * 3;
  return { month: { from: first(monthIndex - 1), to: first(monthIndex) }, quarter: { from: first(quarterIndex - 3), to: first(quarterIndex) } };
}

/**
 * ТБД of one position in a closed window: activity (sale, return, receipt, cheque line) always disproves it;
 * otherwise it must be proven by a certified window, an existing closing snapshot, a known closing quantity
 * and fully reported shop days.
 */
export function idleWindowVerdict(input: {
  certified: boolean; snapshot: boolean; closing: Decimal | null; active: boolean; unreportedDays: boolean;
}): boolean | null {
  if (!input.certified) return null;
  if (input.active) return false;
  if (!input.snapshot || input.closing === null || input.unreportedDays) return null;
  return input.closing.gt(0);
}
