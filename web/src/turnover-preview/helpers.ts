import type { TurnoverPreview, TurnoverPreviewRow } from "../api";
import { formatNumber } from "../format";
import { getTurnoverAmount } from "../../../api/src/services/turnover-decimal";
import { includeTurnoverRow } from "../../../api/src/services/turnover-domain";
import { turnoverUnitDisplayName } from "../../../api/src/services/turnover-presentation";
import {
  idleWindowTotals, previewIdleTotals, profitabilityTotal, purchaseTotals, revenueTotal, rowProfitabilityPercent, type IdleWindowKey
} from "../../../api/src/services/turnover-scope-totals";
import type { TurnoverIdleWindows } from "../../../api/src/services/turnover-types";
import { IDLE_NOT_CALCULATED, METRIC_FORMAT } from "./constants";
import type {
  CategoryRange, GridColumn, IdleScope, PreviewFilters, PriorIdle, PurchaseCells, PurchaseScope, StoreSection
} from "./types";

export function countFilters({ search, unit, minimum, idle }: PreviewFilters) {
  return Number(Boolean(search.trim())) + Number(Boolean(unit)) + Number(Boolean(minimum)) + Number(idle);
}

export function percent(value: number | null) {
  return value === null ? "—" : `${METRIC_FORMAT.format(value)} %`;
}

export function rowPurchase(row: TurnoverPreviewRow): PurchaseCells {
  const quantity = getTurnoverAmount(row, "purchaseQty");
  const cost = getTurnoverAmount(row, "purchaseCost");
  return { revenue: getTurnoverAmount(row.periodSales, "revenue")?.toFixed() ?? null,
    quantity: quantity?.toFixed() ?? null, cost: cost?.toFixed() ?? null,
    profit: rowProfitabilityPercent(row)?.toNumber() ?? null, total: false };
}

export function scopePurchase(rows: readonly TurnoverPreviewRow[], start: number, end: number): PurchaseScope {
  const totals = purchaseTotals(rows, start, end), revenue = revenueTotal(rows, start, end);
  return { totals, revenue, profit: profitabilityTotal(revenue, totals) };
}

/** Quantity total for one unit row; `unit` null means the scope has a single unit (its key may differ from the sales key). */
export function totalPurchase({ totals, revenue, profit }: PurchaseScope, basis: GridColumn["basis"], unit: { key?: string; label: string } | null): PurchaseCells {
  if (basis === "quantity") {
    const entries = [...totals.byUnit];
    const entry = unit === null ? entries.length === 1 ? entries[0][1] : undefined
      : (unit.key === undefined ? undefined : totals.byUnit.get(unit.key))
        ?? entries.find(([, value]) => turnoverUnitDisplayName(value.unit) === unit.label)?.[1];
    return { revenue: null, quantity: entry?.quantity?.toFixed() ?? null, quantityPartial: entry?.partial, cost: null, profit: null, total: true };
  }
  return { revenue: revenue.value?.toFixed() ?? null, revenuePartial: revenue.partial, quantity: null, cost: totals.cost?.toFixed() ?? null, costPartial: totals.partial,
    profit: profit.status === "ok" ? profit.value?.toNumber() ?? null : null, profitUnknown: profit.status === "partial", total: true };
}

export function idleScope(rows: readonly TurnoverPreviewRow[], start: number, end: number, windows: TurnoverIdleWindows | undefined): IdleScope {
  const prior = (key: IdleWindowKey) => ({ ...idleWindowTotals(rows, start, end, key), shown: windows?.[key].certified === true });
  return { ...previewIdleTotals(rows, start, end), prior: { month: prior("month"), quarter: prior("quarter") } };
}

export function priorShare(window: PriorIdle[IdleWindowKey]) {
  return window.shown && window.certified ? percent(window.share) : IDLE_NOT_CALCULATED;
}

export function priorCount(window: PriorIdle[IdleWindowKey]) {
  return window.shown && window.certified
    ? `${formatNumber(window.idle)} из ${formatNumber(window.skus)} (${percent(window.share)})` : IDLE_NOT_CALCULATED;
}

export function categoryIndex(rows: readonly TurnoverPreviewRow[], splitStores: boolean) {
  const stores: StoreSection[] = [];
  const byStart = new Map<number, CategoryRange>();
  const byKey = new Map<string, CategoryRange>();
  let store: StoreSection | undefined;
  for (let start = 0; start < rows.length;) {
    const first = rows[start];
    const storeKey = splitStores ? first.storeKey : null;
    if (!store || store.key !== storeKey) {
      store = { key: storeKey, label: storeKey === null ? "Магазин не определён" : first.storeName || "Магазин не определён", categories: [] };
      stores.push(store);
    }
    const groupKey = first.rootGroupKey;
    let end = start;
    let idleCount = 0;
    do {
      if (rows[end].idleStock) idleCount++;
      end++;
    } while (end < rows.length && (!splitStores || rows[end].storeKey === storeKey) && rows[end].rootGroupKey === groupKey);
    const countLabel = formatNumber(end - start) + (idleCount ? ` · без движения: ${formatNumber(idleCount)}` : "");
    const category = { key: JSON.stringify([storeKey, groupKey]), start, end, countLabel,
      storeStart: splitStores ? store.categories[0]?.start ?? start : undefined,
      label: groupKey === null ? "Без группы" : first.rootGroupName || "Группа без названия" };
    store.categories.push(category);
    byStart.set(start, category);
    byKey.set(category.key, category);
    start = end;
  }
  return { stores, byStart, byKey };
}

export function previewDate(value: string): string {
  const number = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00.000Z`) : NaN;
  return Number.isFinite(number) && new Date(number).toISOString().slice(0, 10) === value
    ? new Date(number - 86_400_000).toISOString().slice(0, 10).split("-").reverse().join(".") : value;
}

export function previewNotices(report: TurnoverPreview) {
  const includeIncomplete = Boolean(report.params.includeIncomplete);
  const excludedIncompleteRows = report.excludedIncompleteRows ?? 0;
  const hasUnlabelledQuantityTotal = report.rows.length > 0 && (
    (report.totals.overall.unit === null && !report.totals.byUnit.length) ||
    report.totals.byStore.some(({ total, byUnit }) => total.unit === null && !byUnit.length)
  );
  const notices = [
    ...(report.coverage.requestedTo
      ? [`Период сокращён: по ${previewDate(report.params.to)} вместо ${previewDate(report.coverage.requestedTo)}.`] : []),
    ...(!includeIncomplete && excludedIncompleteRows > 0
      ? [`Исключено строк без полного расчёта: ${formatNumber(excludedIncompleteRows)}.`] : []),
    ...(includeIncomplete && report.rows.some((row) => !includeTurnoverRow(row, report.params))
      ? ["Включены строки без полного расчёта."] : []),
    ...(report.coverage.missingStockDates.length ? [
      `Нет дневных снимков остатков: ${formatNumber(report.coverage.missingStockDates.length)} из ${formatNumber(report.coverage.expectedDays)}.`
    ] : []),
    ...(hasUnlabelledQuantityTotal ? ["Количественный итог недоступен: разные или неизвестные единицы."] : [])
  ];
  // Keep warnings about visible figures; the analytical endpoint also describes orders and comparisons.
  const warnings = report.warnings.filter((warning) => /^(Нельзя подтвердить отсутствие|Фильтрам не соответствуют|Нет снимка точно|Не во все дни выбранного периода|В части дней есть проведённые чеки|У части SKU нет подтверждённой|Часть денежных показателей недоступна|Итоги исходной выборки не показаны)/.test(warning));
  const empty = excludedIncompleteRows > 0 && !includeIncomplete
    ? "Все строки по выбранным условиям исключены: нет полного расчёта. Закройте отчёт и измените параметры, чтобы включить такие строки."
    : "По выбранным условиям товаров нет. Закройте отчёт и измените параметры.";
  return { notices, warnings, empty };
}
