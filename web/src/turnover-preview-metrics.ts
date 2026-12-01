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

/** Reduce the original group, not the rows shown by the preview filter. */
export function categoryPreviewTotals(rows: readonly TurnoverPreviewRow[], start: number, end: number, dates: readonly string[]) {
  const series = (money: boolean, unitKey?: string): Series => ({
    daily: dates.map(date => ({ date, unitKey, quantity: money ? null : 0, stockCost: money ? 0 : null })), sales: 0
  });
  const money = series(true);
  const units = new Map<string, Series & { unit: string }>();
  for (let index = start; index < end; index++) {
    const row = rows[index]!;
    const unitKey = previewUnitKey(row);
    let unit = unitKey === null ? undefined : units.get(unitKey);
    if (unitKey !== null && !unit) {
      unit = { ...series(false, unitKey), unit: unitKey === "unit:pieces" ? "шт" : row.unit };
      units.set(unitKey, unit);
    }
    money.sales = add(money.sales, row.periodSales.cost);
    if (unit) unit.sales = add(unit.sales, row.periodSales.quantity);
    const samples = row.daily;
    for (let day = 0; day < dates.length; day++) {
      const next = samples[day];
      const observed = next?.date === dates[day] ? next : undefined;
      const costDay = money.daily[day]!;
      costDay.stockCost = add(costDay.stockCost, observed?.stockCost ?? null);
      if (observed?.stockCostFromEntry) costDay.stockCostFromEntry = true;
      if (unit) {
        const quantityDay = unit.daily[day]!;
        quantityDay.quantity = add(quantityDay.quantity, observed?.quantity ?? null);
      }
    }
  }
  const metrics = ({ daily, sales }: Series, isMoney: boolean, unit: string | null) => {
    const { average } = chronologicalStock(daily, day => isMoney ? day.stockCost : day.quantity);
    const ratio = turnoverRatios(sales, average, dates.length);
    const stockCostFromEntry = isMoney && average !== null && daily.some(day => day.stockCostFromEntry && (day.stockCost ?? 0) > 0);
    return {
      unit, daily, stockCostFromEntry,
      averageQty: isMoney ? null : average, averageCost: isMoney ? average : null,
      periodSales: { quantity: isMoney ? null : sales, cost: isMoney ? sales : null },
      turnoverQty: isMoney ? null : ratio.coefficient, turnoverCost: isMoney ? ratio.coefficient : null,
      turnoverQtyDays: isMoney ? null : ratio.days, turnoverCostDays: isMoney ? ratio.days : null
    };
  };
  return {
    total: metrics(money, true, null),
    byUnit: [...units].map(([unitKey, unit]) => ({ ...metrics(unit, false, unit.unit), unitKey }))
      .sort((left, right) => left.unit!.localeCompare(right.unit!, "ru") || left.unitKey.localeCompare(right.unitKey))
  };
}
