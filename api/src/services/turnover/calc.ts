import { exactSalesChange, exactTurnoverRatios, exactTurnoverSales, sumNullable } from "../turnover-domain.js";
import { addTurnoverAmounts, amountNumber, chronologicalTurnoverStock, getTurnoverAmount, sumTurnoverAmounts, turnoverAmounts, type Decimal } from "../turnover-decimal.js";
import { cleanKey } from "../turnover-catalog.js";
import type { TurnoverDailyRow, TurnoverPreviewRow, TurnoverRow, TurnoverSales, TurnoverTotal, TurnoverTotals, TurnoverWindow } from "../turnover-types.js";
import { dayCount } from "./schema.js";
import { type Item, type NormalizedTurnoverRequest, type ExactDay } from "./types.js";
import { numberOrNull } from "./sources.js";

export function categoryAncestors(item: Item, items: Map<string, Item>) {
  const ancestors: string[] = [];
  const seen = new Set<string>([item.key]);
  let parent = cleanKey(item.parent);
  while (parent && !seen.has(parent) && ancestors.length < 64) {
    ancestors.push(parent);
    seen.add(parent);
    parent = cleanKey(items.get(parent)?.parent);
  }
  return ancestors;
}

export function minimumForStore(item: Item, storeName: string): number | null {
  const name = storeName.toLocaleLowerCase("ru");
  let key: string | null = null;
  if (name.includes("усол")) key = "usolka";
  else if (name.includes("сатпа")) key = "satpaeva";
  else if (name.includes("горьк")) key = "gorkogo";
  else if (name.includes("шахт")) key = "shahter";
  else if (name.includes("пивовар") || name.includes("пивзавод")) key = "pivzavod";
  else if (name.includes("бухар")) key = "buhar";
  else if (name.includes("толст")) key = "tolstogo";
  else if (name.includes("астан")) key = "astana";
  else if (/мира\s*104/.test(name)) key = "mira104";
  else if (/мира\s*86/.test(name)) key = "mira86";
  // Only a confirmed numeric norm for a mapped store is a quantity.
  const value = numberOrNull(key ? item.minimums[key] : null);
  return value !== null && value >= 0 ? value : null;
}

export function fromDailyDto(day: TurnoverDailyRow): ExactDay {
  return { date: day.date, unit: day.unit, unitKey: day.unitKey, weight: day.weight,
    stockCostEstimated: day.stockCostEstimated, salesCostEstimated: day.salesCostEstimated,
    quantity: getTurnoverAmount(day, "quantity"), stockCost: getTurnoverAmount(day, "stockCost"),
    salesQty: getTurnoverAmount(day, "salesQty"), salesCost: getTurnoverAmount(day, "salesCost"), revenue: getTurnoverAmount(day, "revenue") };
}

export function dailyDto({ quantity, stockCost, salesQty, salesCost, revenue, stockCostEstimated, salesCostEstimated, ...day }: ExactDay): TurnoverDailyRow {
  return { ...day, ...turnoverAmounts({ quantity, stockCost, salesQty, salesCost, revenue }),
    ...(stockCostEstimated && stockCost !== null ? { stockCostEstimated: true } : {}),
    ...(salesCostEstimated && salesCost !== null ? { salesCostEstimated: true } : {}) };
}

export function mergeDay(target: Map<string, ExactDay>, key: string, day: ExactDay, sameUnit: boolean, unit: string, unitKey: string | undefined) {
  const existing = target.get(key);
  if (!existing) {
    target.set(key, { ...day, unit, unitKey, quantity: sameUnit ? day.quantity : null, salesQty: sameUnit ? day.salesQty : null });
    return;
  }
  if (sameUnit) {
    existing.quantity = addTurnoverAmounts(existing.quantity, day.quantity);
    existing.salesQty = addTurnoverAmounts(existing.salesQty, day.salesQty);
  }
  existing.stockCost = addTurnoverAmounts(existing.stockCost, day.stockCost);
  existing.salesCost = addTurnoverAmounts(existing.salesCost, day.salesCost);
  existing.revenue = addTurnoverAmounts(existing.revenue, day.revenue);
  if (day.stockCostEstimated) existing.stockCostEstimated = true;
  if (day.salesCostEstimated) existing.salesCostEstimated = true;
}

export function mergeDaily(target: Map<string, ExactDay>, days: readonly ExactDay[]) {
  for (const day of days) mergeDay(target, `${day.date}\u0000${day.unitKey ?? day.unit}`, day, true, day.unit, day.unitKey);
}

export function combinedSales<T>(members: T[], get: (member: T) => TurnoverSales, denominator: number, sameUnit = true) {
  const sum = (key: "quantity" | "cost" | "revenue") => members.length
    ? sumTurnoverAmounts(members, member => getTurnoverAmount(get(member), key)) : null;
  return exactTurnoverSales(sameUnit ? sum("quantity") : null, sum("cost"), sum("revenue"), denominator,
    members.some(member => get(member).estimated));
}

export function salesChanges(current: TurnoverSales, previous: TurnoverSales) {
  return {
    quantityChange: exactSalesChange(getTurnoverAmount(current, "quantity"), getTurnoverAmount(previous, "quantity")),
    costChange: exactSalesChange(getTurnoverAmount(current, "cost"), getTurnoverAmount(previous, "cost"))
  };
}

export function daysOfStock(stock: Decimal | null, velocity: Decimal | null) {
  return stock !== null && velocity?.gt(0) ? amountNumber(stock.div(velocity)) : null;
}

export function aggregateRows(rows: TurnoverRow[], key: string, name: string, days: number, params: NormalizedTurnoverRequest, idleMembers: boolean, daily: ExactDay[], retainAudit: boolean): TurnoverRow {
  const first = rows[0]!;
  const same = <K extends keyof TurnoverRow>(property: K) => rows.every((row) => row[property] === first[property]);
  const sum = (property: "openingQty" | "closingQty" | "openingCost" | "closingCost" | "openOrderQty" | "purchaseQty" | "purchaseCost") =>
    sumTurnoverAmounts(rows, row => getTurnoverAmount(row, property));
  const sumAdvisory = (property: "excessQty" | "deficitQty" | "recommendedOrderQty") => sumNullable(rows.map(row => row[property]));
  const sumFrozen = (threshold: "d30" | "d60" | "d90") => sumTurnoverAmounts(rows, row => getTurnoverAmount(row.stagnantCost, threshold));
  const averageQty = chronologicalTurnoverStock(daily, day => day.quantity).average;
  const averageCost = chronologicalTurnoverStock(daily, day => day.stockCost).average;
  const periodSales = combinedSales(rows, row => row.periodSales, Math.max(1, days - 1));
  const comparisonSales = combinedSales(rows, row => row.comparisonSales, Math.max(1, days - 1));
  const qtyRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "quantity"), averageQty, days);
  const costRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "cost"), averageCost, days);
  const windows = first.windows.map((window, index): TurnoverWindow => {
    const current = combinedSales(rows, row => row.windows[index]!.sales, window.days);
    const previous = combinedSales(rows, row => row.windows[index]!.previousSales, window.days);
    return { ...window, sales: current, previousSales: previous, ...salesChanges(current, previous) };
  });
  const closingQty = sum("closingQty");
  const velocity = getTurnoverAmount(windows.find(window => window.days === params.horizon)!.sales, "averageDailyQty");
  const recommendationGroups = new Map<string, { count: number; action: string }>();
  for (const row of rows) for (const recommendation of row.recommendations) {
    const group = recommendationGroups.get(recommendation.code);
    if (group) group.count++; else recommendationGroups.set(recommendation.code, { count: 1, action: recommendation.action });
  }
  const lastDates = rows.map((row) => row.lastSaleDate).filter((date): date is string => date !== null).sort();
  const costs = rows.map((row) => row.costCoveragePct);
  const deliveries = rows.map((row) => row.nextDeliveryDate).filter((date): date is string => date !== null).sort();
  const openingCost = sum("openingCost");
  const closingCost = sum("closingCost");
  return {
    key, name, sku: same("sku") ? first.sku : null, article: same("article") ? first.article : null,
    barcodes: rows.length === 1 ? first.barcodes : [],
    storeKey: same("storeKey") ? first.storeKey : null, storeName: same("storeName") ? first.storeName : "Все выбранные магазины",
    warehouseKey: same("warehouseKey") ? first.warehouseKey : null, warehouseName: same("warehouseName") ? first.warehouseName : "Все выбранные склады",
    categoryKey: same("categoryKey") ? first.categoryKey : null, categoryName: same("categoryName") ? first.categoryName : "Несколько категорий",
    rootGroupKey: same("rootGroupKey") ? first.rootGroupKey : null,
    rootGroupName: same("rootGroupKey") ? first.rootGroupName : "Несколько групп",
    brandKey: same("brandKey") ? first.brandKey : null, brandName: same("brandName") ? first.brandName : "Несколько брендов", unit: first.unit,
    ...turnoverAmounts({ openingQty: sum("openingQty"), closingQty, averageQty, openingCost, closingCost, averageCost, openOrderQty: sum("openOrderQty"),
      purchaseQty: sum("purchaseQty"), purchaseCost: sum("purchaseCost") }),
    ...(averageUsesEstimate(averageCost, daily) ? { stockCostEstimated: true } : {}),
    ...(openingCost !== null && rows.some(row => row.openingCostEstimated) ? { openingCostEstimated: true } : {}),
    ...(closingCost !== null && rows.some(row => row.closingCostEstimated) ? { closingCostEstimated: true } : {}),
    ...(idleMembers && closingQty?.gt(0) ? { idleStock: true as const } : {}),
    periodSales, comparisonSales, ...salesChanges(periodSales, comparisonSales), windows,
    turnoverQty: qtyRatio.coefficient, turnoverQtyDays: qtyRatio.days,
    turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days,
    stockDays: daysOfStock(closingQty, velocity),
    lastSaleDate: lastDates.at(-1) ?? null, daysWithoutMovement: rows.length === 1 ? first.daysWithoutMovement : null,
    noSalesHistory: rows.every((row) => row.noSalesHistory), observedDays: daily.filter((day) => day.quantity !== null).length,
    expectedDays: days, outOfStockDays: daily.every(day => day.quantity !== null) ? daily.filter(day => day.quantity!.lte(0)).length : null,
    costCoveragePct: costs.some((cost) => cost === null) ? null : costs.reduce<number>((total, cost) => total + cost!, 0) / rows.length,
    excessQty: sumAdvisory("excessQty"), deficitQty: sumAdvisory("deficitQty"), recommendedOrderQty: sumAdvisory("recommendedOrderQty"),
    nextDeliveryDate: deliveries[0] ?? null,
    stagnantCost: turnoverAmounts({ d30: sumFrozen("d30"), d60: sumFrozen("d60"), d90: sumFrozen("d90") }),
    risks: [...new Set(rows.flatMap((row) => row.risks))],
    recommendations: [
      { code: "aggregate-advisory", action: "Рассматривать решения по отдельным SKU и магазинам",
        reason: `${rows.length} строк SKU/магазин. Риски — объединение признаков, количества заказа и излишка — суммы в одной учётной единице; нормативы не применяются повторно к общему запасу.` },
      ...[...recommendationGroups].map(([code, value]) => ({ code, action: value.action, reason: `Правило сработало у ${value.count} из ${rows.length} строк SKU/магазин; причины доступны в детализации по SKU.` }))
    ], daily: retainAudit ? daily.map(dailyDto) : []
  };
}

export const PIECE_TOTAL_KEY = "unit:pieces";

export type Atom = TurnoverRow | TurnoverPreviewRow;
export type TotalInputs = Pick<TurnoverRow, "comparisonSales" | "excessQty" | "deficitQty" | "recommendedOrderQty" |
  "openOrderQty" | "stagnantCost" | "costCoveragePct" | "exact">;
export type PreviewInputs = TotalInputs & { velocity: Decimal | null };

export function buildTurnoverTotals(
  visibleAtomic: Atom[], unitByRow: ReadonlyMap<string, string>, dailyByUnit: ReadonlyMap<string, ExactDay>,
  pieceUnitKeys: ReadonlySet<string>, params: NormalizedTurnoverRequest, inputs: (row: Atom) => TurnoverRow | PreviewInputs
): TurnoverTotals {
  const splitStores = params.profile === "summary" && params.groupBy === "sku" && params.sort === "name";
  const retainDaily = params.profile === "sample" || splitStores;
  const days = dayCount(params.from, params.to);
  const denominator = Math.max(1, days - 1);
  const total = (members: Atom[], quantityCompatible: boolean, label: string | null, daily: ExactDay[]): TurnoverTotal => {
    daily.sort((left, right) => left.date.localeCompare(right.date));
    const sum = (get: (row: Atom) => Decimal | null) => members.length ? sumTurnoverAmounts(members, get) : null;
    const quantity = (get: (row: Atom) => Decimal | null) => quantityCompatible ? sum(get) : null;
    const advisory = (key: "excessQty" | "deficitQty" | "recommendedOrderQty") =>
      quantityCompatible && members.length ? sumNullable(members.map(row => inputs(row)[key])) : null;
    const frozen = (key: "d30" | "d60" | "d90") => sum(row => getTurnoverAmount(inputs(row).stagnantCost, key));
    const periodSales = combinedSales(members, row => row.periodSales, denominator, quantityCompatible);
    const comparisonSales = combinedSales(members, row => inputs(row).comparisonSales, denominator, quantityCompatible);
    const averageQty = quantityCompatible ? chronologicalTurnoverStock(daily, day => day.quantity).average : null;
    const averageCost = chronologicalTurnoverStock(daily, day => day.stockCost).average;
    const quantityRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "quantity"), averageQty, days);
    const costRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "cost"), averageCost, days);
    const closingQty = quantity(row => getTurnoverAmount(row, "closingQty"));
    const velocity = quantity(row => {
      const data = inputs(row);
      return "velocity" in data ? data.velocity : getTurnoverAmount(data.windows.find(window => window.days === params.horizon)!.sales, "averageDailyQty");
    });
    const openingCost = sum(row => getTurnoverAmount(row, "openingCost"));
    const closingCost = sum(row => getTurnoverAmount(row, "closingCost"));
    return {
      unit: label, daily: retainDaily ? daily.map(dailyDto) : [],
      ...turnoverAmounts({ openingQty: quantity(row => getTurnoverAmount(row, "openingQty")), closingQty, averageQty,
        openingCost, closingCost, averageCost, openOrderQty: quantity(row => getTurnoverAmount(inputs(row), "openOrderQty")) }),
      ...(averageUsesEstimate(averageCost, daily) ? { stockCostEstimated: true } : {}),
      ...(openingCost !== null && members.some(row => row.openingCostEstimated) ? { openingCostEstimated: true } : {}),
      ...(closingCost !== null && members.some(row => row.closingCostEstimated) ? { closingCostEstimated: true } : {}),
      periodSales, comparisonSales, ...salesChanges(periodSales, comparisonSales),
      turnoverQty: quantityRatio.coefficient, turnoverQtyDays: quantityRatio.days,
      turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days,
      stockDays: daysOfStock(closingQty, velocity),
      excessQty: advisory("excessQty"), deficitQty: advisory("deficitQty"), recommendedOrderQty: advisory("recommendedOrderQty"),
      stagnantCost: turnoverAmounts({ d30: frozen("d30"), d60: frozen("d60"), d90: frozen("d90") })
    };
  };
  function scope(members: Atom[], sourceDays: ReadonlyMap<string, ExactDay>) {
    const groups = new Map<string, { unit: string; rows: Atom[]; daily: ExactDay[] }>();
    let unknownUnit = false;
    for (const row of members) {
      const token = unitByRow.get(row.key)!;
      if (token.startsWith("unknown:")) { unknownUnit = true; continue; }
      const key = pieceUnitKeys.has(token) ? PIECE_TOTAL_KEY : token;
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else groups.set(key, { unit: key === PIECE_TOTAL_KEY ? "шт" : row.unit, rows: [row], daily: [] });
    }
    const unitKey = !unknownUnit && groups.size === 1 ? groups.keys().next().value : undefined;
    const label = unitKey === undefined ? null : groups.get(unitKey)!.unit;
    const daily = new Map<string, ExactDay>();
    const pieces = label === null ? groups.get(PIECE_TOTAL_KEY) : undefined;
    const pieceDaily = pieces ? new Map<string, ExactDay>() : undefined;
    for (const day of sourceDays.values()) {
      mergeDay(daily, day.date, day, label !== null, label ?? "Разные или неизвестные единицы", unitKey);
      if (label === null && day.unitKey) {
        if (pieceDaily && pieceUnitKeys.has(day.unitKey)) mergeDay(pieceDaily, day.date, day, true, "шт", PIECE_TOTAL_KEY);
        else groups.get(day.unitKey)?.daily.push(day);
      }
    }
    if (pieces && pieceDaily) pieces.daily = [...pieceDaily.values()];
    return {
      overall: total(members, label !== null, label, [...daily.values()]),
      byUnit: label !== null ? [] : [...groups].map(([key, group]) => ({
        ...total(group.rows, true, group.unit, group.daily), unitKey: key
      })).sort((left, right) => left.unit!.localeCompare(right.unit!, "ru") || left.unitKey.localeCompare(right.unitKey))
    };
  }
  const reportTotals = scope(visibleAtomic, dailyByUnit);
  const byStore: TurnoverTotals["byStore"] = [];
  if (splitStores) {
    const storeRows = new Map<string | null, Atom[]>();
    for (const row of visibleAtomic) {
      const members = storeRows.get(row.storeKey);
      if (members) members.push(row); else storeRows.set(row.storeKey, [row]);
    }
    for (const [storeKey, members] of storeRows) {
      const daily = new Map<string, ExactDay>();
      for (const row of members) for (const value of row.daily) {
        const day = fromDailyDto(value);
        mergeDay(daily, `${day.date}\u0000${day.unitKey ?? day.unit}`, day, true, day.unit, day.unitKey);
      }
      const { overall: total, byUnit } = scope(members, daily);
      byStore.push({ storeKey, total, byUnit });
    }
  }
  return { ...reportTotals, byStore };
}

/** Every turnover input that needs a certified day: retail sales, receipts and the daily closing stock. */
export function averageUsesEstimate(average: Decimal | null, days: readonly ExactDay[]) {
  return average !== null && days.some(day => day.stockCostEstimated && day.stockCost?.gt(0));
}

export function previewRow(row: TurnoverRow): TurnoverPreviewRow {
  // Copy the compact accessor itself, not the expanded days or a closure over
  // the full row (which would keep all windows and recommendation text alive).
  const daily = Object.getOwnPropertyDescriptor(row, "daily")!;
  const result: TurnoverPreviewRow = {
      key: row.key, name: row.name, sku: row.sku, article: row.article,
      storeKey: row.storeKey, storeName: row.storeName, categoryName: row.categoryName, unit: row.unit,
      rootGroupKey: row.rootGroupKey, rootGroupName: row.rootGroupName,
      noSalesHistory: row.noSalesHistory, idleStock: row.idleStock, openingQty: row.openingQty, closingQty: row.closingQty,
      purchaseQty: row.purchaseQty, purchaseCost: row.purchaseCost,
      ...(row.idlePrevMonth !== undefined ? { idlePrevMonth: row.idlePrevMonth } : {}),
      ...(row.idlePrevQuarter !== undefined ? { idlePrevQuarter: row.idlePrevQuarter } : {}),
      averageQty: row.averageQty, openingCost: row.openingCost, closingCost: row.closingCost,
      averageCost: row.averageCost, periodSales: row.periodSales, turnoverQty: row.turnoverQty,
      ...(row.exact ? { exact: row.exact } : {}),
      ...(row.stockCostEstimated ? { stockCostEstimated: true } : {}),
      ...(row.openingCostEstimated ? { openingCostEstimated: true } : {}),
      ...(row.closingCostEstimated ? { closingCostEstimated: true } : {}),
      turnoverQtyDays: row.turnoverQtyDays, turnoverCost: row.turnoverCost,
      turnoverCostDays: row.turnoverCostDays, stockDays: row.stockDays, risks: row.risks,
      daily: daily.value,
      primaryAction: row.recommendations[0]?.action ?? null
  };
  if (daily.get) Object.defineProperty(result, "daily", daily);
  return result;
}
