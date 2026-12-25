// The store plan split into the call center (receipts of customer orders) and the stores themselves ("точки").
// The two always add up to the store plan, in the month and on every day.
import { monthShares, periodOf, roundShares, type PlanDay } from "./calc.js";

type Three = [number, number, number];
/** A part of a store: month plan, its ten-day periods, plan and fact of the elapsed days (null while the month has none). */
export type SplitPart = {
  plan: number; periods: Three; planToDate: number | null; actual: number | null;
  /** Sales of the same month a year earlier; null when orders of that month are not known. */
  base: number | null;
  days: { plan: number; actual: number | null }[];
};
export type SplitStore = {
  key: string; name: string; plan: number; calls: SplitPart; points: SplitPart;
  /** Whose orders give the ten-day shares of the call center; "store": none fit, the shares of the store plan are used. */
  sharesFrom: "own" | "network" | "store";
};
export type SplitReport = { /** Base months with orders behind the ten-day shares. */ shareMonths: string[]; dates: string[]; stores: SplitStore[] };

export type OrderSale = { store: string; day: string; amount: number };
type PlannedStore = { key: string; name: string; isNew: boolean; plan: number; baseSales: number; days: readonly (Pick<PlanDay, "day" | "plan"> & { date: string; actual: number | null })[] };

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const three = (pick: (period: 0 | 1 | 2) => number): Three => [pick(0), pick(1), pick(2)];

export function splitReport(input: {
  stores: readonly PlannedStore[]; callPlans: ReadonlyMap<string, number>;
  /** Orders by merged store and day; months before the first complete one are left out by `baseMonths`. */
  orders: readonly OrderSale[]; baseMonths: readonly string[]; /** Same month a year earlier. */ baseMonth: string;
}): SplitReport {
  const { stores } = input, count = stores[0]?.days.length ?? 0;
  const sales = new Map<string, Map<string, number>>(); // store -> date -> receipts of orders
  for (const { store, day, amount } of input.orders) {
    const at = sales.get(store) ?? new Map<string, number>(); sales.set(store, at);
    at.set(day, (at.get(day) ?? 0) + amount);
  }
  const shareMonths = input.baseMonths.filter((m) => input.orders.some((o) => o.amount > 0 && o.day.startsWith(m)));
  /** Ten-day shares by the method of the sales plan; null without orders in the base months. */
  const sharesOf = (keys: readonly string[]): Three | null => {
    const bases = shareMonths.map((m) => ({ month: m, days: keys.flatMap((key) => [...sales.get(key) ?? []].filter(([day]) => day.startsWith(m)).map(([day, revenue]) => ({ day: Number(day.slice(8, 10)), revenue }))) }));
    const shares = roundShares(monthShares(bases, count), count);
    return shares.hasBase ? shares.periodShares : null;
  };
  const network = sharesOf(stores.filter((s) => !s.isNew).map((s) => s.key));
  const baseKnown = shareMonths.includes(input.baseMonth);

  return { shareMonths, dates: stores[0]?.days.map((d) => d.date) ?? [], stores: stores.map((store): SplitStore => {
    const orders = sales.get(store.key), callPlan = Math.min(input.callPlans.get(store.key) ?? 0, store.plan);
    const periods = three((p) => sum(store.days.filter((d) => periodOf(d.day) === p).map((d) => d.plan)));
    // The call center cannot take more of a ten-day period than the store plans for it.
    const fits = (shares: Three | null): shares is Three => !!shares && shares.every((share, p) => share * callPlan <= periods[p]!);
    const own = store.isNew ? null : sharesOf([store.key]);
    const sharesFrom = fits(own) ? "own" as const : fits(network) ? "network" as const : "store" as const;
    const shares = sharesFrom === "own" ? own! : sharesFrom === "network" ? network! : three((p) => store.plan > 0 ? periods[p]! / store.plan : 0);
    /** Inside a ten-day period the call center follows the days of the store. */
    const callDays = store.days.map((d) => { const p = periodOf(d.day); return periods[p]! > 0 ? callPlan * shares[p]! * d.plan / periods[p]! : 0; });
    const callFacts = store.days.map((d) => d.actual === null ? null : orders?.get(d.date) ?? 0);
    const base = baseKnown ? sum([...orders ?? []].filter(([day]) => day.startsWith(input.baseMonth)).map(([, amount]) => amount)) : null;
    const part = (plan: number, days: SplitPart["days"], sold: number | null): SplitPart => {
      const elapsed = days.filter((d) => d.actual !== null);
      return {
        plan, base: sold, days, periods: three((p) => sum(days.filter((_, i) => periodOf(i + 1) === p).map((d) => d.plan))),
        planToDate: elapsed.length ? sum(elapsed.map((d) => d.plan)) : null, actual: elapsed.length ? sum(elapsed.map((d) => d.actual!)) : null
      };
    };
    return {
      key: store.key, name: store.name, plan: store.plan, sharesFrom,
      calls: part(callPlan, store.days.map((_, i) => ({ plan: callDays[i]!, actual: callFacts[i]! })), base),
      points: part(store.plan - callPlan, store.days.map((d, i) => ({ plan: d.plan - callDays[i]!, actual: d.actual === null ? null : d.actual - callFacts[i]! })), base === null ? null : store.baseSales - base)
    };
  }) };
}
