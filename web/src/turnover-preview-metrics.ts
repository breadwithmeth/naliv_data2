import { chronologicalStock, hasKnownTurnoverUnit, turnoverRatios } from "../../api/src/services/turnover-domain";
import { turnoverUnitDisplayName } from "../../api/src/services/turnover-presentation";
import type { TurnoverPreviewRow } from "./api";

export function previewUnitKey(row: TurnoverPreviewRow): string | null {
  const key = row.daily[0]?.unitKey;
  if (key?.startsWith("unknown:") || (!key && !hasKnownTurnoverUnit(row.unit))) return null;
  return /^шт\.?$/iu.test(turnoverUnitDisplayName(row.unit, key)) ? "unit:pieces" : key ?? row.unit;
}

type StockDay = Pick<TurnoverPreviewRow["daily"][number], "date" | "quantity" | "stockCost" | "unitKey" | "stockCostFromEntry">;
type Series = { daily: StockDay[]; sales: number | null };

function add(left: number | null, right: number | null): number | null {
  if (left === null || right === null) return null;
  const sum = left + right;
  return Number.isFinite(sum) ? sum : null;
}

export type PreviewMoney = {
  averageCost: number | null; periodSales: { cost: number | null };
  turnoverCostDays: number | null; stockCostFromEntry?: boolean;
  partialStockCost?: boolean; partialSalesCost?: boolean;
};

export function previewMoneyTotals(
  rows: readonly TurnoverPreviewRow[], start: number, end: number, dates: readonly string[], complete?: PreviewMoney
): PreviewMoney {
  const needsStock = complete?.averageCost == null;
  const needsSales = complete?.periodSales.cost == null;
  if (complete && !needsStock && !needsSales) return complete;

  const stock = needsStock ? dates.map(() => ({ cost: 0, entry: false })) : [];
  let missingStock = false, hasPricedStock = false;
  let missingSales = false, hasPricedSales = false, sales = 0;
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    const periodCost = row.periodSales.cost;
    const salesComplete = periodCost !== null && Number.isFinite(periodCost);
    if (needsSales) {
      if (salesComplete) {
        sales += periodCost;
        hasPricedSales ||= periodCost !== 0 || (row.periodSales.quantity ?? 0) !== 0;
      } else missingSales = true;
    }
    if (!needsStock && salesComplete) continue;
    const samples = row.daily;
    for (let day = 0; day < dates.length; day++) {
      const sample = samples[day]?.date === dates[day] ? samples[day] : undefined;
      if (needsStock) {
        const cost = sample?.stockCost;
        if (cost == null || !Number.isFinite(cost)) missingStock = true;
        else {
          const daily = stock[day]!;
          daily.cost += cost;
          daily.entry ||= sample?.stockCostFromEntry === true;
          hasPricedStock ||= cost !== 0;
        }
      }
      if (needsSales && !salesComplete && sample?.salesCost != null && Number.isFinite(sample.salesCost)) {
        sales += sample.salesCost;
        hasPricedSales ||= sample.salesCost !== 0 || (sample.salesQty ?? 0) !== 0;
      }
    }
  }
  // Only known amounts enter the subtotal. Days without positive valued stock
  // have no weight in the chronological average.
  const averageCost = needsStock ? (hasPricedStock || !missingStock
    ? chronologicalStock(stock, day => day.cost).average : null) : complete!.averageCost;
  const cost = needsSales ? (Number.isFinite(sales) && (hasPricedSales || !missingSales) ? sales : null) : complete!.periodSales.cost;
  const partialStockCost = averageCost !== null && needsStock && (complete !== undefined || missingStock);
  const partialSalesCost = cost !== null && needsSales && (complete !== undefined || missingSales);
  return {
    averageCost, periodSales: { cost }, partialStockCost, partialSalesCost,
    stockCostFromEntry: needsStock ? averageCost !== null && stock.some(day => day.entry && day.cost > 0) : complete?.stockCostFromEntry,
    turnoverCostDays: partialStockCost || partialSalesCost ? null
      : complete ? complete.turnoverCostDays : turnoverRatios(cost, averageCost, dates.length).days
  };
}

/** Reduce the original group, not the rows shown by the preview filter. */
export function categoryPreviewTotals(rows: readonly TurnoverPreviewRow[], start: number, end: number, dates: readonly string[]) {
  const series = (unitKey: string): Series => ({
    daily: dates.map(date => ({ date, unitKey, quantity: 0, stockCost: null })), sales: 0
  });
  const units = new Map<string, Series & { unit: string }>();
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    const unitKey = previewUnitKey(row);
    let unit = unitKey === null ? undefined : units.get(unitKey);
    if (unitKey !== null && !unit) {
      unit = { ...series(unitKey), unit: unitKey === "unit:pieces" ? "шт" : row.unit };
      units.set(unitKey, unit);
    }
    if (unit) {
      unit.sales = add(unit.sales, row.periodSales.quantity);
      const samples = row.daily;
      for (let day = 0; day < dates.length; day++) {
        const next = samples[day];
        const quantity = next?.date === dates[day] ? next.quantity : null;
        const quantityDay = unit.daily[day]!;
        quantityDay.quantity = add(quantityDay.quantity, quantity);
      }
    }
  }
  const byUnit = [...units].map(([unitKey, { unit, daily, sales }]) => {
    const averageQty = chronologicalStock(daily, day => day.quantity).average;
    const { coefficient, days } = turnoverRatios(sales, averageQty, dates.length);
    return { unitKey, unit, daily, averageQty, averageCost: null,
      periodSales: { quantity: sales, cost: null },
      turnoverQty: coefficient, turnoverQtyDays: days, turnoverCost: null, turnoverCostDays: null };
  }).sort((left, right) => left.unit.localeCompare(right.unit, "ru") || left.unitKey.localeCompare(right.unitKey));
  const money = previewMoneyTotals(rows, start, end, dates);
  return { total: { ...money, unit: null, daily: [], averageQty: null, turnoverQty: null,
    turnoverCost: null, turnoverQtyDays: null, periodSales: { ...money.periodSales, quantity: null } }, byUnit };
}
