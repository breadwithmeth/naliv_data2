import type { CompensationRow, MarketingCompensationReport } from "../api";
import {
  compensationActivityLabel, compensationItemLabel, compensationStatus, reviewStatus,
  splitCompensationBlocks, uncalculatedStatus, type CompensationBlock
} from "../../../api/src/services/marketing-compensation-presentation";

export type ReportRow = {
  id: string; block: CompensationBlock; item: CompensationRow | null;
  /** Keys keep stores and activities with equal names apart. */
  storeKey: string; store: string; activityKey: string; activity: string;
  product: string; search: string; status: string; amount: number | null; review: boolean;
};
export type SortKey = "store" | "activity" | "product" | "price" | "percent" | "unit" | "sold" | "returned" | "quantity" | "amount";
export type Sort = { key: SortKey; descending: boolean };
export type GroupKey = "none" | "store" | "activity";
export type ReportGroup = { key: string; name: string; rows: ReportRow[]; total: number; partial: boolean };

const inactiveStatus = "Без движений";

function toRows(blocks: CompensationBlock[], inactive = false): ReportRow[] {
  return blocks.flatMap<ReportRow>(block => {
    const { activity, branch } = block;
    const scope = { block, storeKey: branch.key ?? "", store: branch.name, activityKey: activity.key, activity: compensationActivityLabel(activity) };
    const id = `${activity.key}/${branch.key}`;
    if (!branch.rows.length) {
      const status = inactive ? inactiveStatus : compensationStatus(block, null);
      return [{ ...scope, id, item: null, product: inactive ? "Нет движений" : "Нет строк товаров", search: "", status, amount: null, review: !inactive }];
    }
    return branch.rows.map((item, index) => {
      const status = compensationStatus(block, item);
      const product = compensationItemLabel(item);
      return {
        ...scope, id: `${id}/${index}`, item, product, search: `${product} ${item.barcode ?? ""}`.toLocaleLowerCase("ru-RU"), status,
        amount: activity.salesOnly ? item.sales?.netAmount ?? null : item.compensation,
        review: status === reviewStatus || status === uncalculatedStatus || item.issues.length > 0 || item.retailFallback === true
      };
    });
  });
}

/** Rows without movements are kept apart: they are shown on request, or when their activity was asked for. */
export function reportRows(report: MarketingCompensationReport) {
  const { calculated, sales, inactive } = splitCompensationBlocks(report);
  const requested = (block: CompensationBlock) => block.activity.key === report.activityKey;
  const idle = (salesOnly: boolean) => {
    const blocks = inactive.filter(({ activity }) => (activity.salesOnly === true) === salesOnly);
    return { shown: toRows(blocks.filter(requested), true), hidden: toRows(blocks.filter(block => !requested(block)), true) };
  };
  const [idleCalculated, idleSales] = [idle(false), idle(true)];
  return {
    calculated: { rows: [...toRows(calculated), ...idleCalculated.shown], inactive: idleCalculated.hidden },
    sales: { rows: [...toRows(sales), ...idleSales.shown], inactive: idleSales.hidden }
  };
}

/** Sums money without binary drift: the server amounts have two decimals. */
export function sumAmounts(rows: readonly ReportRow[]): number {
  return rows.reduce((sum, row) => sum + Math.round((row.amount ?? 0) * 100), 0) / 100;
}

export const unknownAmounts = (rows: readonly ReportRow[]) => rows.filter(row => row.amount === null && row.status !== inactiveStatus).length;

const collator = new Intl.Collator("ru", { numeric: true });
const sortValue: Record<SortKey, (row: ReportRow) => string | number | null | undefined> = {
  store: row => row.store, activity: row => row.activity, product: row => row.product,
  price: row => row.item?.price, percent: row => row.item?.discountPct, unit: row => row.item?.unitCompensation,
  sold: row => row.item?.sales?.sold, returned: row => row.item?.sales?.returned,
  quantity: row => row.item?.quantity, amount: row => row.amount
};

/** Unknown values stay last in both directions: they are neither the smallest nor the largest. */
export function sortRows(rows: readonly ReportRow[], { key, descending }: Sort): ReportRow[] {
  const value = sortValue[key];
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    const order = typeof x === "string" ? collator.compare(x, String(y)) : x - Number(y);
    return descending ? -order : order;
  });
}

export function groupRows(rows: readonly ReportRow[], by: Exclude<GroupKey, "none">, sort: Sort): ReportGroup[] {
  const groups = new Map<string, ReportRow[]>();
  for (const row of rows) {
    const key = by === "store" ? row.storeKey : row.activityKey;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const result = [...groups].map(([key, rows]) => ({
    key, rows, name: rows[0]![by], total: sumAmounts(rows),
    partial: unknownAmounts(rows) > 0 || rows.some(({ block: { activity, branch } }) => (branch.excludedIncompleteRows ?? 0) > 0
      || (by === "activity" && (activity.excludedIncompleteBlocks ?? 0) > 0))
  }));
  return result.sort((a, b) => {
    if (sort.key === "amount") return (sort.descending ? b.total - a.total : a.total - b.total) || collator.compare(a.name, b.name);
    return collator.compare(a.name, b.name) * (sort.key === by && sort.descending ? -1 : 1);
  });
}
