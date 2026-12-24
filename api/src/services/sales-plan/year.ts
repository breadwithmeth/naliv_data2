// Plan of the whole calendar year behind the yearly purchase plan.
import { addMonths } from "./calc.js";
import type { MonthlySales } from "./network.js";

export type YearPlan = { year: number; months: { month: string; plan: number }[]; total: number; /** Months whose last year's sales are not known yet: left out. */ missing: string[]; /** Last year's month still in progress, projected by its past days. */ projected: string | null };

/**
 * The planned month keeps its own plan. Other months of a like-for-like store are last year's sales with the growth;
 * a new store follows the seasons of the like-for-like stores from its own month plan.
 */
export function yearPlans(input: {
  month: string; growth: number; sales: MonthlySales; currentMonth: string;
  /** Sales of the month in progress, projected to the full month. */
  projected: ReadonlyMap<string, number>;
  stores: readonly { key: string; plan: number; /** First month of sales of a new store, else null. */ opened: string | null }[];
}): Map<string, YearPlan> {
  const { month, growth, sales, currentMonth, projected, stores } = input;
  const months = Array.from({ length: 12 }, (_, i) => `${month.slice(0, 4)}-${String(i + 1).padStart(2, "0")}`);
  const before = (key: string, m: string) => { const base = addMonths(m, -12); return base === currentMonth ? projected.get(key) ?? 0 : sales.get(key)?.get(base) ?? 0; };
  const known = (m: string) => m === month || addMonths(m, -12) <= currentMonth;
  const settled = stores.filter((s) => s.opened === null);
  const season = new Map(months.map((m) => [m, settled.reduce((sum, s) => sum + before(s.key, m), 0)]));
  const missing = months.filter((m) => !known(m));
  const partial = months.find((m) => m !== month && addMonths(m, -12) === currentMonth) ? currentMonth : null;
  return new Map(stores.map((s) => {
    const planOf = (m: string) => {
      if (m === month) return s.plan;
      if (!known(m)) return 0;
      if (s.opened === null) return before(s.key, m) * (1 + growth);
      return m < s.opened || !season.get(month) ? 0 : s.plan * season.get(m)! / season.get(month)!;
    };
    const rows = months.map((m) => ({ month: m, plan: planOf(m) }));
    return [s.key, { year: Number(month.slice(0, 4)), months: rows, total: rows.reduce((sum, r) => sum + r.plan, 0), missing, projected: partial }];
  }));
}
