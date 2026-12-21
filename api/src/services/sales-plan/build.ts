import { z } from "zod";
import { businessToday } from "../../lib/business-day.js";
import { addMonths, allocatePlan, growthCoefficient, monthLength, monthShares, type Growth, type PlanDay, type PlanPeriod } from "./calc.js";
import { catalogEntries, salesLines, storeNames, type DateRange, type SaleRow } from "./source.js";
import { buildGroupTree, type GroupNode } from "./tree.js";

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const planOverrides = z.string().transform((text, ctx) => {
  try {
    const parsed = z.record(z.string(), z.coerce.number().finite().min(0)).parse(JSON.parse(text));
    return parsed;
  } catch {
    ctx.addIssue({ code: "custom", message: "plans must be a JSON object of store key to amount" });
    return z.NEVER;
  }
});

export const salesPlanQuerySchema = z.object({
  /** Month being planned, YYYY-MM. */
  month: z.string().regex(monthPattern),
  /** How many previous years of the same month give the shares ("three yardsticks"). */
  years: z.coerce.number().int().min(1).max(5).default(3),
  /** Latest complete months compared with the same months a year earlier to get the growth coefficient. */
  growthMonths: z.coerce.number().int().min(1).max(12).default(3),
  stores: z.string().optional().transform((v) => v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined),
  /** Manual month plan per store key, JSON: {"<storeKey>": 36000000}. */
  plans: planOverrides.optional()
});
export type SalesPlanQuery = z.infer<typeof salesPlanQuerySchema>;

export type SalesPlanStore = {
  key: string; name: string;
  baseMonth: string; baseSales: number;
  growth: Growth & { used: number; source: "store" | "network" | "none" };
  computedPlan: number; plan: number; planSource: "computed" | "manual" | "none";
  shareMonths: string[];
  periods: PlanPeriod[]; days: (PlanDay & { date: string })[];
  groupMonth: string | null; groups: GroupNode[];
  notes: string[];
};
export type SalesPlanReport = {
  month: string; daysInMonth: number; baseMonths: string[];
  growthWindow: { recent: string[]; prior: string[] };
  network: { growth: Growth; plan: number };
  totalsByDay: { date: string; plan: number }[];
  stores: SalesPlanStore[];
};

// A store's own year-over-year growth is trusted only when it sold in every prior-year month and the change is plausible;
// a store that opened or reopened would otherwise multiply (or wipe out) its plan.
export const GROWTH_LIMITS = { min: -0.5, max: 1 } as const;

const rangeOf = (month: string): DateRange => [`${month}-01`, `${addMonths(month, 1)}-01`];
const sum = (values: Iterable<number>) => { let total = 0; for (const v of values) total += v; return total; };

function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) { const k = key(row); const list = map.get(k); if (list) list.push(row); else map.set(k, [row]); }
  return map;
}

export async function getSalesPlan(query: SalesPlanQuery): Promise<SalesPlanReport> {
  const { month } = query;
  const daysInMonth = monthLength(month);
  const baseMonths = Array.from({ length: query.years }, (_, i) => addMonths(month, -12 * (i + 1)));
  // The newest complete month that is not later than the month before the planned one.
  let last = addMonths(businessToday().slice(0, 7), -1);
  if (last >= month) last = addMonths(month, -1);
  const recent = Array.from({ length: query.growthMonths }, (_, i) => addMonths(last, i - query.growthMonths + 1));
  const prior = recent.map((m) => addMonths(m, -12));
  const allMonths = [...new Set([...baseMonths, ...recent, ...prior])];

  const [monthlyRows, dailyRows, itemRows, catalog] = await Promise.all([
    salesLines(allMonths.map(rangeOf), "monthly"),
    salesLines(baseMonths.map(rangeOf), "daily"),
    salesLines(baseMonths.map(rangeOf), "item"),
    catalogEntries()
  ]);

  const monthly = new Map<string, Map<string, number>>(); // store -> month -> revenue
  for (const row of monthlyRows) {
    const byMonth = monthly.get(row.store) ?? new Map<string, number>(); monthly.set(row.store, byMonth);
    byMonth.set(row.day, (byMonth.get(row.day) ?? 0) + row.revenue);
  }
  const revenueIn = (store: string, months: readonly string[]) => sum(months.map((m) => monthly.get(store)?.get(m) ?? 0));

  let storeKeys = [...monthly.keys()].filter((key) => key !== "none" && (revenueIn(key, recent) > 0 || revenueIn(key, baseMonths) > 0));
  if (query.stores) storeKeys = storeKeys.filter((key) => query.stores!.includes(key));
  const names = await storeNames(storeKeys);

  // Like-for-like growth of the whole network: stores that sold in both the recent and the prior months.
  const comparable = storeKeys.filter((key) => revenueIn(key, prior) > 0);
  const networkGrowth = growthCoefficient(sum(comparable.map((k) => revenueIn(k, recent))), sum(comparable.map((k) => revenueIn(k, prior))));

  const daily = groupBy(dailyRows, (row) => row.store);
  const items = groupBy(itemRows, (row) => row.store);
  const stores: SalesPlanStore[] = [];
  for (const key of storeKeys) {
    const notes: string[] = [];
    const baseMonth = baseMonths[0]!;
    const baseSales = revenueIn(key, [baseMonth]);
    const own = growthCoefficient(revenueIn(key, recent), revenueIn(key, prior));
    const priorMonthsWithSales = prior.filter((m) => (monthly.get(key)?.get(m) ?? 0) > 0).length;
    const trusted = own.coefficient !== null && priorMonthsWithSales === prior.length && own.coefficient >= GROWTH_LIMITS.min && own.coefficient <= GROWTH_LIMITS.max;
    const growth = trusted
      ? { ...own, used: own.coefficient!, source: "store" as const }
      : networkGrowth.coefficient !== null
        ? { ...own, used: networkGrowth.coefficient, source: "network" as const }
        : { ...own, used: 0, source: "none" as const };
    if (growth.source === "network") {
      notes.push(own.coefficient === null || priorMonthsWithSales < prior.length
        ? "Нет продаж магазина во всех прошлогодних месяцах роста: взят средний прирост по сети."
        : `Прирост магазина ${(own.coefficient! * 100).toFixed(1)}% вне допустимых пределов (${GROWTH_LIMITS.min * 100}%…${GROWTH_LIMITS.max * 100}%): взят средний прирост по сети.`);
    }
    if (growth.source === "none") notes.push("Прирост посчитать не из чего, он принят равным нулю.");
    if (baseSales <= 0) notes.push(`Нет продаж в ${baseMonth}: план на месяц нужно ввести вручную.`);
    const computedPlan = baseSales * (1 + growth.used);
    const manual = query.plans?.[key];
    const plan = manual ?? computedPlan;
    const planSource = manual !== undefined ? "manual" as const : baseSales > 0 ? "computed" as const : "none" as const;

    const byMonth = groupBy(daily.get(key) ?? [], (row: SaleRow) => row.day.slice(0, 7));
    const bases = baseMonths.map((m) => ({ month: m, days: (byMonth.get(m) ?? []).map((row) => ({ day: Number(row.day.slice(8, 10)), revenue: row.revenue })) }));
    const shares = monthShares(bases, daysInMonth);
    for (const m of baseMonths) if (!shares.usedMonths.includes(m)) notes.push(`Нет продаж в ${m}: этот год не участвует в долях.`);
    if (!shares.hasBase) notes.push("Нет прошлых продаж для долей: план разложен поровну по дням.");
    const { periods, days } = allocatePlan(plan, shares, daysInMonth);

    const itemsByMonth = groupBy(items.get(key) ?? [], (row) => row.day);
    const groupMonth = baseMonths.find((m) => (itemsByMonth.get(m) ?? []).some((row) => row.revenue > 0)) ?? null;
    if (groupMonth && groupMonth !== baseMonth) notes.push(`Группы взяты за ${groupMonth}: в ${baseMonth} продаж нет.`);
    const groups = groupMonth ? buildGroupTree(catalog, (itemsByMonth.get(groupMonth) ?? []).map((row) => ({ item: row.item, revenue: row.revenue, qty: row.qty })), plan) : [];

    stores.push({
      key, name: names.get(key) ?? key, baseMonth, baseSales, growth, computedPlan, plan, planSource,
      shareMonths: shares.usedMonths, periods, days: days.map((d) => ({ ...d, date: `${month}-${String(d.day).padStart(2, "0")}` })),
      groupMonth, groups, notes
    });
  }
  stores.sort((a, b) => b.plan - a.plan || a.name.localeCompare(b.name, "ru"));

  const totalsByDay = Array.from({ length: daysInMonth }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`, plan: sum(stores.map((s) => s.days[i]!.plan))
  }));
  return {
    month, daysInMonth, baseMonths, growthWindow: { recent, prior },
    network: { growth: networkGrowth, plan: sum(stores.map((s) => s.plan)) },
    totalsByDay, stores
  };
}
