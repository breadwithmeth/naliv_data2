// The month plan and like-for-like tables, computed the way the "Расчет плана продаж" workbook does (sheet "Лист2").
import { addMonths } from "./calc.js";

export const round = (value: number, digits: number) => Number(`${Math.round(Number(`${value}e${digits}`))}e-${digits}`) || 0;
const sum = (values: Iterable<number>) => { let total = 0; for (const v of values) total += v; return total; };

/** store -> month (YYYY-MM) -> sales */
export type MonthlySales = ReadonlyMap<string, ReadonlyMap<string, number>>;

/**
 * Eleven months from the same month a year earlier, as in the workbook: January 2027 is planned from January–November 2026.
 * Never later than the last complete month.
 */
export function planWindow(month: string, lastComplete: string): string[] {
  const from = addMonths(month, -12);
  return Array.from({ length: 11 }, (_, i) => addMonths(from, i)).filter((m) => m <= lastComplete);
}

export type NetworkPlan = {
  windowMonths: string[]; windowSales: number; growth: number;
  /** Window sales grown: "Итого × 1,2". */
  grownSales: number;
  /** Share of the planned month in the window; the workbook rounds it to a whole percent. */
  monthShareExact: number; monthShare: number;
  /** Network plan of the month: grown sales × month share. */
  target: number;
  stores: Map<string, { sales: number; shareExact: number; share: number; plan: number }>;
};

/** `sales` holds the like-for-like stores only: new ones are planned apart and do not raise the base. */
export function networkPlan(sales: MonthlySales, windowMonths: string[], growth: number): NetworkPlan {
  const totals = new Map([...sales].map(([store, byMonth]) => [store, sum(windowMonths.map((m) => byMonth.get(m) ?? 0))]));
  const windowSales = sum(totals.values());
  const baseSales = windowMonths.length ? sum([...sales.values()].map((byMonth) => byMonth.get(windowMonths[0]!) ?? 0)) : 0;
  const grownSales = windowSales * (1 + growth);
  const monthShareExact = windowSales > 0 ? baseSales / windowSales : 0;
  const monthShare = round(monthShareExact, 2);
  const target = grownSales * monthShare;
  const stores = new Map([...totals].map(([store, total]) => {
    const shareExact = windowSales > 0 ? total / windowSales : 0;
    const share = round(shareExact, 4);
    return [store, { sales: total, shareExact, share, plan: target * share }];
  }));
  return { windowMonths, windowSales, growth, grownSales, monthShareExact, monthShare, target, stores };
}

export type LflYear = {
  year: number; months: string[];
  stores: { key: string; months: number[]; total: number; share: number; comparable: boolean[] }[];
  totals: number[]; total: number;
  /** Per month: sales of stores that also sold in the same month a year earlier (the first year has no earlier one: all stores). */
  lfl: number[]; lflTotal: number;
  /** Month-over-month change of the LFL row ("кэф"). */
  change: (number | null)[];
  /** Per month: the LFL row against the same stores a year earlier; nulls for the first year. */
  yearChange: (number | null)[];
  /** Total against the same months of the previous year. */
  totalGrowth: number | null;
  /** Workbook figure: this year's LFL row against the previous year's LFL row. The two rows may hold different stores. */
  lflGrowth: number | null;
  /** The same store-months on both sides. */
  comparableGrowth: number | null;
};

/** Three years up to `through`, or from `firstYear` on. */
export function lflYears(sales: MonthlySales, through: string, firstYear = 0): LflYear[] {
  const last = Number(through.slice(0, 4));
  const years: LflYear[] = [];
  for (const year of [last - 2, last - 1, last].filter((y) => y >= firstYear)) {
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`).filter((m) => m <= through);
    const previous = years.at(-1);
    const at = (store: string, month: string) => sales.get(store)?.get(month) ?? 0;
    const comparable = (store: string, month: string) => !previous || at(store, addMonths(month, -12)) > 0;
    const totals = months.map((m) => sum([...sales.keys()].map((s) => at(s, m))));
    const total = sum(totals);
    const lfl = months.map((m) => sum([...sales.keys()].filter((s) => comparable(s, m)).map((s) => at(s, m))));
    const lflTotal = sum(lfl);
    const sameMonths = <T>(row: T[]) => row.slice(0, months.length);
    const ratio = (now: number, before: number) => before > 0 ? now / before - 1 : null;
    years.push({
      year, months,
      stores: [...sales.keys()].map((key) => {
        const row = months.map((m) => at(key, m));
        return { key, months: row, total: sum(row), share: total > 0 ? sum(row) / total : 0, comparable: months.map((m, i) => row[i]! > 0 && comparable(key, m)) };
      }).filter((s) => s.total > 0).sort((a, b) => b.total - a.total),
      totals, total, lfl, lflTotal,
      change: lfl.map((v, i) => i && lfl[i - 1]! > 0 ? v / lfl[i - 1]! - 1 : null),
      yearChange: months.map((m, i) => previous ? ratio(lfl[i]!, sum([...sales.keys()].filter((s) => at(s, m) > 0).map((s) => at(s, addMonths(m, -12))))) : null),
      totalGrowth: previous ? ratio(total, sum(sameMonths(previous.totals))) : null,
      lflGrowth: previous ? ratio(lflTotal, sum(sameMonths(previous.lfl))) : null,
      comparableGrowth: previous ? ratio(lflTotal, sum(months.flatMap((m) => [...sales.keys()].filter((s) => at(s, m) > 0).map((s) => at(s, addMonths(m, -12)))))) : null
    });
  }
  return years;
}
