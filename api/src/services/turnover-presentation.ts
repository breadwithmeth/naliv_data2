import { chronologicalTurnoverStock, getTurnoverAmount, multiplyTurnoverAmounts, turnoverAmounts } from "./turnover-decimal.js";
import type { TurnoverDailyRow, TurnoverMode, TurnoverRow, TurnoverSales, TurnoverTotal, TurnoverUnitTotal } from "./turnover-types.js";

export type TurnoverCatalogNode = { key: string; name: string; parent: string | null; folder: boolean };
type RootGroup = { key: string; name: string };
const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";

/** Resolve only complete folder chains; cached depth keeps the 64-parent bound order-independent. */
export function buildTurnoverRootGroups(items: ReadonlyMap<string, TurnoverCatalogNode>): Map<string, RootGroup | null> {
  const resolved = new Map<string, { root: RootGroup | null; depth: number }>();
  for (const start of items.values()) {
    if (resolved.has(start.key)) continue;
    const path: string[] = [];
    const seen = new Set<string>();
    let current = start;
    let root: RootGroup | null = null;
    let depth = 0;
    while (true) {
      const cached = resolved.get(current.key);
      if (cached) { root = cached.root; depth = cached.depth; break; }
      if (seen.has(current.key)) break;
      seen.add(current.key);
      path.push(current.key);
      const parent = current.parent;
      if (!parent || parent === EMPTY_GUID) {
        if (current.folder) root = { key: current.key, name: current.name.trim() ? current.name : "Группа без названия" };
        depth = -1;
        break;
      }
      const next = items.get(parent);
      if (!next?.folder) break;
      current = next;
    }
    for (let index = path.length - 1; index >= 0; index--) {
      depth++;
      resolved.set(path[index]!, { root: depth <= 64 ? root : null, depth });
    }
  }
  return new Map([...resolved].map(([key, value]) => [key, value.root]));
}

const collator = new Intl.Collator("ru", { sensitivity: "base", numeric: true });
type PresentationRow = Pick<TurnoverRow, "key" | "name" | "storeKey" | "storeName" | "rootGroupKey" | "rootGroupName">;

/** Stable identities keep homonymous stores/groups contiguous without merging them. */
export function compareTurnoverPresentationRows(a: PresentationRow, b: PresentationRow, splitStores: boolean): number {
  if (splitStores) {
    if (a.storeKey === null && b.storeKey !== null) return 1;
    if (b.storeKey === null && a.storeKey !== null) return -1;
    const store = collator.compare(a.storeName, b.storeName)
      || ((a.storeKey ?? "") < (b.storeKey ?? "") ? -1 : (a.storeKey ?? "") > (b.storeKey ?? "") ? 1 : 0);
    if (store) return store;
  }
  if (a.rootGroupKey === null && b.rootGroupKey !== null) return 1;
  if (b.rootGroupKey === null && a.rootGroupKey !== null) return -1;
  return collator.compare(a.rootGroupName, b.rootGroupName)
    || ((a.rootGroupKey ?? "") < (b.rootGroupKey ?? "") ? -1 : (a.rootGroupKey ?? "") > (b.rootGroupKey ?? "") ? 1 : 0)
    || collator.compare(a.name, b.name)
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export const TURNOVER_IDLE_LABEL = "Без движения";
/** Everything the profitability is calculated from stands in one block, in this order. */
export const SOLD_LABEL = "Продано, шт";
export const RETAIL_LABEL = "Сумма продаж, ₸";
export const PURCHASE_QTY_LABEL = "Закуплено, шт";
export const PURCHASE_LABEL = "Сумма закупа, ₸";
export const PROFIT_LABEL = "Рентабельность, %";
export const RETAIL_NOTE = "Проданный за период товар по розничным ценам продажи за вычетом возвратов покупателей";
export const PROFIT_NOTE = "(Сумма продаж − Сумма закупа) / Сумма закупа × 100. Если закупа за период не было — пусто";

export type TurnoverStandardColumn =
  | { kind: "day"; date: string; index: number; half: boolean; label: string }
  | { kind: "weighted" | "average" | "coefficient" | "periodDays" | "sales" | "turnoverDays"; label: string };

export function turnoverStandardDates(from: string, to: string): string[] {
  const days: string[] = [];
  for (let date = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); date < end; date += 86_400_000) {
    days.push(new Date(date).toISOString().slice(0, 10));
  }
  return days;
}

export function turnoverStandardColumns(days: readonly string[]): TurnoverStandardColumn[] {
  const columns: TurnoverStandardColumn[] = [];
  days.forEach((date, index) => {
    const label = `${date.slice(8, 10)}.${date.slice(5, 7)}.`;
    const day = { kind: "day", date, index, label } as const;
    if (index === days.length - 1) columns.push({ ...day, half: true });
    columns.push({ ...day, half: false });
    if (index === 0) columns.push({ ...day, half: true });
  });
  for (const [kind, label] of [
    ["weighted", "Сумма остатков за период"], ["average", "Средний товарный запас"],
    ["coefficient", "Коэффициент оборачиваемости"], ["periodDays", "Дней в периоде"],
    ["sales", SOLD_LABEL], ["turnoverDays", "Дни оборота"]
  ] as const) {
    columns.push({ kind, label });
  }
  return columns;
}

export type TurnoverStandardMetrics = Pick<TurnoverRow, "averageQty" | "averageCost" | "exact" |
  "turnoverQty" | "turnoverCost" | "turnoverQtyDays" | "turnoverCostDays"> & {
  daily: readonly Pick<TurnoverDailyRow, "date" | "quantity" | "stockCost" | "exact">[];
  periodSales: Pick<TurnoverSales, "quantity" | "cost" | "estimated" | "exact">;
};

/** Exact amounts remain decimal text when the numeric projection loses digits. */
export function turnoverStandardDisplayValue(
  row: TurnoverStandardMetrics, column: TurnoverStandardColumn, mode: "quantity" | "money", periodDays: number
): number | string | null {
  const stock = mode === "money" ? "stockCost" : "quantity";
  if (column.kind === "day") {
    const day = row.daily[column.index];
    if (day?.date !== column.date) return null;
    if (!column.half) return day.exact?.[stock] ?? day[stock];
    const field = turnoverAmounts({ value: multiplyTurnoverAmounts(getTurnoverAmount(day, stock), 0.5) });
    return field.exact?.value ?? field.value;
  }
  if (column.kind === "weighted") {
    if (row.daily.length !== periodDays) return null;
    const { weighted } = chronologicalTurnoverStock(row.daily, day => getTurnoverAmount(day, stock));
    const field = turnoverAmounts({ value: weighted });
    return field.exact?.value ?? field.value;
  }
  const qty = mode === "quantity";
  switch (column.kind) {
    case "average": { const key = qty ? "averageQty" : "averageCost"; return row.exact?.[key] ?? row[key]; }
    case "sales": { const key = qty ? "quantity" : "cost"; return row.periodSales.exact?.[key] ?? row.periodSales[key]; }
    case "coefficient": return qty ? row.turnoverQty : row.turnoverCost;
    case "periodDays": return periodDays;
    case "turnoverDays": return qty ? row.turnoverQtyDays : row.turnoverCostDays;
  }
}

export function turnoverStandardValue(
  row: TurnoverStandardMetrics, column: TurnoverStandardColumn, mode: "quantity" | "money", periodDays: number
): number | null {
  const value = turnoverStandardDisplayValue(row, column, mode, periodDays);
  return value !== null && Number.isFinite(Number(value)) ? Number(value) : null;
}

export function turnoverUnitDisplayName(unit: string | null, unitKey?: string | null): string {
  const name = unit?.trim().replace(/\s+\[[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\]$/iu, "").trim();
  return !name || name === unitKey || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(name)
    ? "Единица без названия" : name;
}

/** Number identically named references consistently across the whole report. */
export function turnoverUnitLabels(totals: readonly Pick<TurnoverUnitTotal, "unitKey" | "unit">[]): ReadonlyMap<string, string> {
  const groups = new Map<string, string[]>();
  for (const { unit, unitKey } of totals) {
    const suffix = ` [${unitKey}]`;
    const name = (unit?.endsWith(suffix) ? unit.slice(0, -suffix.length) : unit)?.trim();
    const label = turnoverUnitDisplayName(name ?? null, unitKey);
    const group = groups.get(label);
    if (group) group.push(unitKey); else groups.set(label, [unitKey]);
  }
  const labels = new Map<string, string>();
  for (const [name, keys] of groups) {
    keys.sort();
    for (let index = 0; index < keys.length; index++) {
      labels.set(keys[index]!, /^шт\.?$/iu.test(name) ? "шт" : keys.length === 1 ? name : `${name} (${index + 1})`);
    }
  }
  return labels;
}

export function turnoverStandardTotalRows(
  label: string, total: TurnoverTotal, byUnit: readonly TurnoverUnitTotal[],
  mode: TurnoverMode, unitLabels: ReadonlyMap<string, string>
): Array<{ key: string | null; label: string; row: TurnoverTotal; quantity: boolean; money: boolean }> {
  const mixed = total.unit === null && byUnit.length > 0;
  const scope = { key: null, label, row: total, quantity: mode !== "money" && !mixed, money: mode !== "quantity" };
  if (!mixed || mode === "money") return [scope];
  const units = byUnit.map(row => ({ key: row.unitKey, row, quantity: true, money: false,
    label: `${label} · ${unitLabels.get(row.unitKey) ?? "Единица без названия"}` }));
  return mode === "both" ? [scope, ...units] : units;
}
