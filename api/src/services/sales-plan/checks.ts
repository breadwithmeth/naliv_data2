// Receipts and average receipt by store and month (blocks "Чеки" of the workbook's "Лист2").
import { addMonths } from "./calc.js";

/**
 * `count`/`sum` are all sale receipts. `distinctCount`/`distinctSum` count each receipt amount once per store and month:
 * that is what the workbook's "шт" and "средний чек" hold (a pivot with "count distinct").
 */
export type CheckCell = { count: number; sum: number; distinctCount: number; distinctSum: number };
export type MonthlyChecks = ReadonlyMap<string, ReadonlyMap<string, CheckCell>>;

type Row = { counts: number[]; averages: (number | null)[]; count: number; average: number | null };
export type ChecksView = {
  stores: ({ key: string } & Row)[];
  total: Row; lfl: Row;
  /** LFL against the previous year, same months. */
  countGrowth: number | null; averageGrowth: number | null;
  /** The same per month; null for the first year. */
  monthlyGrowth: { counts: (number | null)[]; averages: (number | null)[] } | null;
};
export type ChecksYear = { year: number; months: string[]; actual: ChecksView; workbook: ChecksView };

const add = (values: Iterable<number>) => { let total = 0; for (const v of values) total += v; return total; };
const mean = (values: (number | null)[]) => { const set = values.filter((v): v is number => v !== null); return set.length ? add(set) / set.length : null; };
const growth = (now: number | null, before: number | null) => now !== null && before ? now / before - 1 : null;

export function checksYears(checks: MonthlyChecks, through: string): ChecksYear[] {
  const last = Number(through.slice(0, 4));
  const keys = [...checks.keys()];
  const monthsOf = (year: number) => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`).filter((m) => m <= through);

  const view = (year: number, months: string[], workbook: boolean): ChecksView => {
    const first = year === last - 2;
    const cell = (store: string, month: string) => {
      const c = checks.get(store)?.get(month);
      if (!c?.count) return null;
      return workbook ? { count: c.distinctCount, sum: c.distinctSum } : { count: c.count, sum: c.sum };
    };
    /** The workbook averages the averages; the actual figure is total amount over total receipts. */
    const row = (cells: (month: string) => { count: number; sum: number }[]): Row => {
      const byMonth = months.map(cells);
      const counts = byMonth.map((list) => add(list.map((c) => c.count)));
      const averages = byMonth.map((list, i) => !counts[i] ? null
        : workbook ? mean(list.map((c) => c.sum / c.count)) : add(list.map((c) => c.sum)) / counts[i]!);
      const count = add(counts);
      return { counts, averages, count, average: !count ? null : workbook ? mean(averages) : add(byMonth.flat().map((c) => c.sum)) / count };
    };
    const present = <T>(values: (T | null)[]) => values.filter((v): v is T => v !== null);
    const comparable = (store: string, month: string) => first || cell(store, addMonths(month, -12)) !== null;
    const total = row((m) => present(keys.map((k) => cell(k, m))));
    const lfl = row((m) => present(keys.filter((k) => comparable(k, m)).map((k) => cell(k, m))));
    // Workbook: against last year's total row. Actual: against the same store-months of last year.
    const before = first ? null : row((m) => present(keys.filter((k) => workbook || cell(k, m) !== null).map((k) => cell(k, addMonths(m, -12)))));
    return {
      stores: keys.map((key) => ({ key, ...row((m) => present([cell(key, m)])) })).filter((s) => s.count > 0).sort((a, b) => b.count - a.count),
      total, lfl, countGrowth: before && growth(lfl.count, before.count), averageGrowth: before && growth(lfl.average, before.average),
      monthlyGrowth: before && { counts: months.map((_, i) => growth(lfl.counts[i]! || null, before.counts[i]!)), averages: months.map((_, i) => growth(lfl.averages[i]!, before.averages[i]!)) }
    };
  };
  return [last - 2, last - 1, last].map((year) => { const months = monthsOf(year); return { year, months, actual: view(year, months, false), workbook: view(year, months, true) }; });
}
