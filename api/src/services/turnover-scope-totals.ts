import { exactTurnoverRatios, hasKnownTurnoverUnit } from "./turnover-domain.js";
import {
  ZERO_AMOUNT as zero, addTurnoverAmounts, chronologicalTurnoverStock, getTurnoverAmount, subtractTurnoverAmounts,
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
