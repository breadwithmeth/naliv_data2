// Plans of receipts and of call center orders. Like-for-like stores repeat the formula of the sales plan (window × growth ×
// month share × store share); a new store has no history of its own and follows its sales plan.
import { addMonths } from "./calc.js";
import { networkPlan, type MonthlySales } from "./network.js";

export type DerivedStore = {
  key: string; isNew: boolean;
  /** Same month a year earlier, and the plan window. */
  base: number; window: number; share: number;
  /** Window against the same months a year earlier, months with data on both sides only. */
  yearGrowth: number | null;
  /** Null: a new store without a sales plan or without data to follow. */
  plan: number | null;
};
export type DerivedPlan = { growth: number; windowSum: number; yearGrowth: number | null; monthShare: number; target: number; plan: number; stores: DerivedStore[] };

const RECENT_MONTHS = 3;

export function derivedPlan(input: {
  values: MonthlySales; sales: MonthlySales; windowMonths: string[];
  stores: readonly { key: string; isNew: boolean; salesPlan: number }[];
  /** Null: grow by the like-for-like change against the previous year. */
  growth: number | null;
}): DerivedPlan {
  const { values, sales, windowMonths, stores } = input;
  const at = (map: MonthlySales, key: string, month: string) => map.get(key)?.get(month) ?? 0;
  const compared = (keys: readonly string[]): number | null => {
    let now = 0, before = 0;
    for (const key of keys) for (const month of windowMonths) {
      const a = at(values, key, month), b = at(values, key, addMonths(month, -12));
      if (a > 0 && b > 0) { now += a; before += b; }
    }
    return before > 0 ? now / before - 1 : null;
  };
  const settled = stores.filter((s) => !s.isNew).map((s) => s.key);
  const yearGrowth = compared(settled);
  const growth = input.growth ?? yearGrowth ?? 0;
  const network = networkPlan(new Map(settled.map((key) => [key, values.get(key) ?? new Map<string, number>()])), windowMonths, growth);
  /** Value per tenge of sales over the store's latest months. */
  const rate = (key: string) => {
    const months = windowMonths.filter((m) => at(values, key, m) > 0 && at(sales, key, m) > 0).slice(-RECENT_MONTHS);
    const sold = months.reduce((sum, m) => sum + at(sales, key, m), 0);
    return sold > 0 ? months.reduce((sum, m) => sum + at(values, key, m), 0) / sold : null;
  };
  const rows = stores.map((s): DerivedStore => {
    const own = network.stores.get(s.key), perSale = s.isNew && s.salesPlan > 0 ? rate(s.key) : null;
    return {
      key: s.key, isNew: s.isNew, base: windowMonths[0] ? at(values, s.key, windowMonths[0]) : 0, window: windowMonths.reduce((sum, m) => sum + at(values, s.key, m), 0),
      share: own?.share ?? 0, yearGrowth: compared([s.key]), plan: own ? own.plan : perSale === null ? null : s.salesPlan * perSale
    };
  });
  return { growth, windowSum: network.windowSales, yearGrowth, monthShare: network.monthShare, target: network.target, plan: rows.reduce((sum, r) => sum + (r.plan ?? 0), 0), stores: rows };
}
