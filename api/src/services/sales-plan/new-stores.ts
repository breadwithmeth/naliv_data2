// Plan of recently opened stores. The workbook divides by the sales of all eleven months, so a store that was opened
// or still ramping up inside them gets too small a share; here only its latest sales count.
import { addMonths } from "./calc.js";
import type { MonthlySales } from "./network.js";

const SHARE_MONTHS = 3, PACE_MIN_DAYS = 7;
/** Length of the daily history the pace is taken from: two full weeks, so weekdays and weekends weigh evenly. */
export const PACE_DAYS = 14;

export type NewStorePlan =
  | { method: "share"; opened: string | null; months: string[]; share: number; plan: number }
  | { method: "pace"; opened: string | null; days: number; plan: number }
  /** Too few days to estimate anything. */
  | { method: "none"; opened: string | null; plan: 0 };

const firstMonth = (byMonth: ReadonlyMap<string, number>) => [...byMonth].filter(([, v]) => v > 0).map(([m]) => m).sort()[0] ?? null;

/** A month has a data gap when a store open for long sold less than half of its median of the three months before. */
export function hasGap(sales: MonthlySales, stores: readonly string[], month: string): boolean {
  return stores.some((store) => {
    const at = (m: string) => sales.get(store)?.get(m) ?? 0;
    const before = [3, 2, 1].map((n) => at(addMonths(month, -n))).sort((a, b) => a - b);
    return before[0]! > 0 && at(month) < before[1]! / 2;
  });
}

/**
 * Stores opened no earlier than two months before the plan window. With three full months of work the plan is
 * network plan × the store's share in its last three months without gaps; before that, daily pace × days in the month.
 */
export function newStorePlans(input: {
  sales: MonthlySales; windowMonths: readonly string[]; lastComplete: string; target: number; daysInMonth: number;
  /** Daily sales of the last PACE_DAYS days before planning, by store. */
  recent: ReadonlyMap<string, readonly { day: string; revenue: number }[]>;
}): Map<string, NewStorePlan> {
  const { sales, windowMonths, lastComplete, target, daysInMonth, recent } = input;
  const result = new Map<string, NewStorePlan>();
  if (!windowMonths.length) return result;
  const newFrom = addMonths(windowMonths[0]!, -2);
  const opened = new Map([...new Set([...sales.keys(), ...recent.keys()])].map((key) => [key, firstMonth(sales.get(key) ?? new Map())]));
  const isNew = (key: string) => { const first = opened.get(key); return !first || first >= newFrom; };
  const established = [...opened.keys()].filter((key) => !isNew(key));
  // Without an established store there is no network to compare with: everything stays by the workbook.
  if (!established.length) return result;
  const lastDay = [...recent.values()].flat().reduce((last, row) => row.day > last ? row.day : last, "");

  for (const [key, first] of opened) {
    if (!isNew(key)) continue;
    const full: string[] = [];
    if (first) for (let m = addMonths(first, 1); m <= lastComplete; m = addMonths(m, 1)) full.push(m);
    if (full.length >= SHARE_MONTHS) {
      const clean = full.filter((m) => !hasGap(sales, established, m));
      const months = (clean.length >= SHARE_MONTHS ? clean : full).slice(-SHARE_MONTHS);
      let own = 0, network = 0;
      for (const m of months) { own += sales.get(key)?.get(m) ?? 0; for (const byMonth of sales.values()) network += byMonth.get(m) ?? 0; }
      const share = network > 0 ? own / network : 0;
      result.set(key, { method: "share", opened: first, months, share, plan: target * share });
      continue;
    }
    const rows = (recent.get(key) ?? []).filter((row) => row.revenue > 0);
    const from = rows.reduce((min, row) => row.day < min ? row.day : min, lastDay);
    const days = rows.length ? Math.round((Date.parse(lastDay) - Date.parse(from)) / 86_400_000) + 1 : 0;
    result.set(key, days >= PACE_MIN_DAYS
      ? { method: "pace", opened: first, days, plan: rows.reduce((sum, row) => sum + row.revenue, 0) / days * daysInMonth }
      : { method: "none", opened: first, plan: 0 });
  }
  return result;
}
