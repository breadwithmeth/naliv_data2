// Plan and fact of the stores without the call center: what is left after the receipts of customer orders.
export type HallStore = {
  key: string; name: string; plan: number; /** Call center part of the store plan. */ callPlan: number; hallPlan: number;
  /** Hall plan and fact of the elapsed days; null while the month has none. */
  planToDate: number | null; actual: number | null; callActual: number | null;
};
export type HallReport = { stores: HallStore[]; days: { date: string; plan: number; actual: number | null }[] };

type DayRow = { date: string; day: number; plan: number; actual: number | null };

export function hallReport(stores: readonly { key: string; name: string; plan: number; days: readonly DayRow[] }[],
  callPlans: ReadonlyMap<string, number>, /** store -> day of the month -> receipts of orders */ callSales: ReadonlyMap<string, ReadonlyMap<number, number>>): HallReport {
  const days = new Map<string, { date: string; plan: number; actual: number | null }>();
  const rows = stores.map((store): HallStore => {
    const callPlan = Math.min(callPlans.get(store.key) ?? 0, store.plan), hallPlan = store.plan - callPlan;
    const part = store.plan > 0 ? hallPlan / store.plan : 0;
    let planToDate = 0, actual = 0, callActual = 0, elapsed = false;
    for (const d of store.days) {
      const at = days.get(d.date) ?? { date: d.date, plan: 0, actual: null }; days.set(d.date, at);
      at.plan += d.plan * part;
      if (d.actual === null) continue;
      const call = callSales.get(store.key)?.get(d.day) ?? 0;
      elapsed = true; planToDate += d.plan * part; actual += d.actual - call; callActual += call;
      at.actual = (at.actual ?? 0) + d.actual - call;
    }
    return { key: store.key, name: store.name, plan: store.plan, callPlan, hallPlan, planToDate: elapsed ? planToDate : null, actual: elapsed ? actual : null, callActual: elapsed ? callActual : null };
  });
  return { stores: rows, days: [...days.values()] };
}
