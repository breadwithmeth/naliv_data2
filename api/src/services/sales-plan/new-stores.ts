// Plan of recently opened stores: sales of the previous month grown by the average month-over-month change
// of last year's like-for-like row (rows "LFL итого" and "кэф" of the workbook).
import { addMonths, monthLength } from "./calc.js";
import type { LflYear, MonthlySales } from "./network.js";

const MIN_DAYS = 7;

export type LflCoefficient = { year: number; value: number };
export type NewStorePlan =
  | { opened: string; baseMonth: string; baseSales: number; /** Days with data behind `baseSales`; fewer than the month has means it is projected. */ days: number; projected: boolean; /** Months from the base to the planned one. */ steps: number; plan: number }
  /** Too few days of work to estimate anything. */
  | { opened: string | null; plan: null };

/** Average of the "кэф" row for the year before the month preceding the plan, or the latest full year when that one is not over. */
export function lflCoefficient(years: readonly Pick<LflYear, "year" | "change" | "months">[], month: string): LflCoefficient | null {
  const wanted = Number(addMonths(month, -1).slice(0, 4)) - 1;
  const year = years.filter((y) => y.year <= wanted && y.months.length === 12).at(-1);
  const changes = year?.change.filter((v): v is number => v !== null) ?? [];
  return year && changes.length ? { year: year.year, value: changes.reduce((a, b) => a + b, 0) / changes.length } : null;
}

export function newStorePlans(input: {
  month: string; sales: MonthlySales; windowMonths: readonly string[]; coefficient: number;
  /** Daily sales by store since the first day of `dailyFrom` (a month), up to the day of planning. */
  daily: ReadonlyMap<string, readonly { day: string; revenue: number }[]>; dailyFrom: string;
}): Map<string, NewStorePlan> {
  const { month, sales, windowMonths, coefficient, daily, dailyFrom } = input;
  const result = new Map<string, NewStorePlan>();
  if (!windowMonths.length) return result;
  // New: opened no earlier than two months before the plan window, so its first weak months distort the workbook share.
  const newFrom = addMonths(windowMonths[0]!, -2);
  const lastDay = [...daily.values()].flat().reduce((last, row) => row.day > last ? row.day : last, "");
  const keys = [...new Set([...sales.keys(), ...daily.keys()])];
  for (const key of keys) {
    const rows = (daily.get(key) ?? []).filter((row) => row.revenue > 0);
    const firstDay = rows.reduce<string | null>((min, row) => !min || row.day < min ? row.day : min, null);
    const months = [...sales.get(key) ?? []].filter(([, v]) => v > 0).map(([m]) => m);
    if (firstDay) months.push(firstDay.slice(0, 7));
    const opened = months.sort()[0] ?? null;
    if (!opened || opened < newFrom) continue;
    result.set(key, { opened, plan: null });
    if (!lastDay) continue;
    // The month before the plan; while it has just begun, the one before it.
    for (let base = lastDay.slice(0, 7); base >= dailyFrom && base >= opened; base = addMonths(base, -1)) {
      const length = monthLength(base);
      const from = base === opened && firstDay?.startsWith(base) ? Number(firstDay.slice(8, 10)) : 1;
      const to = lastDay.startsWith(base) ? Number(lastDay.slice(8, 10)) : length;
      const days = to - from + 1;
      if (days < MIN_DAYS) continue;
      const sold = rows.filter((row) => row.day.startsWith(base)).reduce((sum, row) => sum + row.revenue, 0);
      const projected = days < length;
      const baseSales = projected ? sold / days * length : sales.get(key)?.get(base) ?? sold;
      if (!(baseSales > 0)) break;
      const steps = (Number(month.slice(0, 4)) - Number(base.slice(0, 4))) * 12 + Number(month.slice(5)) - Number(base.slice(5));
      result.set(key, { opened, baseMonth: base, baseSales, days, projected, steps, plan: baseSales * (1 + coefficient) ** steps });
      break;
    }
  }
  return result;
}
