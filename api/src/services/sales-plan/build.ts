import { z } from "zod";
import { businessToday } from "../../lib/business-day.js";
import { addMonths, allocatePlan, compareDays, factSummary, growthCoefficient, monthLength, monthShares, type FactSummary, type Growth, type PlanDay, type PlanPeriod } from "./calc.js";
import { catalogEntries, salesLines, storeNames, type DateRange, type SaleRow } from "./source.js";
import { groupStores } from "./stores.js";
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
  key: string; name: string; memberKeys: string[];
  baseMonth: string; baseSales: number;
  growth: Growth & { used: number; source: "store" | "network" | "none" };
  computedPlan: number; plan: number; planSource: "computed" | "manual" | "none";
  shareMonths: string[];
  periods: (PlanPeriod & { actual: number | null })[]; days: (PlanDay & { date: string; actual: number | null })[];
  /** Null while the planned month has no elapsed days with data. */
  fact: FactSummary | null;
  groupMonth: string | null; groups: GroupNode[];
  notes: string[];
};
export type SalesPlanReport = {
  month: string; daysInMonth: number; baseMonths: string[];
  growthWindow: { recent: string[]; prior: string[] };
  /** Last day of the planned month that has sales data (today is never counted); null for a month not started. */
  factThrough: string | null;
  network: { growth: Growth; plan: number; fact: FactSummary | null };
  totalsByDay: { date: string; plan: number; actual: number | null }[];
  stores: SalesPlanStore[];
};

// A store's own year-over-year growth is trusted only when it sold in every prior-year month and the change is plausible;
// a store that opened or reopened would otherwise multiply (or wipe out) its plan.
export const MIN_ACTIVE_DAYS = 0.9;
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

  const today = businessToday();
  const started = `${month}-01` < today;

  const [monthlyRows, dailyRows, itemRows, catalog, factDailyRows, factItemRows] = await Promise.all([
    salesLines(allMonths.map(rangeOf), "monthly"),
    salesLines(baseMonths.map(rangeOf), "daily"),
    salesLines(baseMonths.map(rangeOf), "item"),
    catalogEntries(),
    started ? salesLines([rangeOf(month)], "daily") : Promise.resolve<SaleRow[]>([]),
    started ? salesLines([rangeOf(month)], "item") : Promise.resolve<SaleRow[]>([])
  ]);
  const factThrough = factDailyRows.reduce<string | null>((last, row) => row.day < today && (!last || row.day > last) ? row.day : last, null);
  const factDays = factThrough ? Number(factThrough.slice(8, 10)) : 0;

  // Stores of several legal entities at one address are one store: merge their rows under one key.
  const allKeys = [...new Set([...monthlyRows, ...factDailyRows].map((row) => row.store))].filter((key) => key !== "none");
  const names = await storeNames(allKeys);
  const recentRevenue = new Map<string, number>();
  for (const row of monthlyRows) if (recent.includes(row.day) || baseMonths.includes(row.day)) recentRevenue.set(row.store, (recentRevenue.get(row.store) ?? 0) + row.revenue);
  const storeGroups = groupStores(names, (key) => recentRevenue.get(key) ?? 0);
  const merged = (row: SaleRow): SaleRow => { const group = storeGroups.get(row.store); return group && group.key !== row.store ? { ...row, store: group.key } : row; };
  monthlyRows.forEach((row, i) => { monthlyRows[i] = merged(row); });
  dailyRows.forEach((row, i) => { dailyRows[i] = merged(row); });
  itemRows.forEach((row, i) => { itemRows[i] = merged(row); });
  factDailyRows.forEach((row, i) => { factDailyRows[i] = merged(row); });
  factItemRows.forEach((row, i) => { factItemRows[i] = merged(row); });

  const monthly = new Map<string, Map<string, number>>(); // store -> month -> revenue
  for (const row of monthlyRows) {
    const byMonth = monthly.get(row.store) ?? new Map<string, number>(); monthly.set(row.store, byMonth);
    byMonth.set(row.day, (byMonth.get(row.day) ?? 0) + row.revenue);
  }
  const revenueIn = (store: string, months: readonly string[]) => sum(months.map((m) => monthly.get(store)?.get(m) ?? 0));
  // Days with sales per store and month (summed over merged keys, at most the month's length).
  const activeDays = new Map<string, Map<string, number>>();
  for (const row of monthlyRows) {
    const byMonth = activeDays.get(row.store) ?? new Map<string, number>(); activeDays.set(row.store, byMonth);
    byMonth.set(row.day, Math.min(monthLength(row.day), (byMonth.get(row.day) ?? 0) + (row.days ?? 0)));
  }
  const isComplete = (store: string, month: string) => (activeDays.get(store)?.get(month) ?? 0) >= Math.ceil(monthLength(month) * MIN_ACTIVE_DAYS);
  // Months compared for growth: the store sold on nearly every day both this year and a year earlier.
  const comparableMonths = (store: string) => recent.filter((m) => isComplete(store, m) && isComplete(store, addMonths(m, -12)));

  const factDaily = groupBy(factDailyRows, (row) => row.store);
  const factItems = groupBy(factItemRows, (row) => row.store);
  // A store that sells in the planned month is listed even without history, so the network fact is complete.
  let storeKeys = [...new Set([...monthly.keys(), ...factDaily.keys()])]
    .filter((key) => key !== "none" && (revenueIn(key, recent) > 0 || revenueIn(key, baseMonths) > 0 || factDaily.has(key)));
  if (query.stores) storeKeys = storeKeys.filter((key) => query.stores!.includes(key));

  // Like-for-like growth of the whole network: stores that sold in both the recent and the prior months.
  const comparable = storeKeys.filter((key) => comparableMonths(key).length > 0);
  const networkGrowth = growthCoefficient(
    sum(comparable.map((k) => revenueIn(k, comparableMonths(k)))),
    sum(comparable.map((k) => revenueIn(k, comparableMonths(k).map((m) => addMonths(m, -12))))));

  const daily = groupBy(dailyRows, (row) => row.store);
  const items = groupBy(itemRows, (row) => row.store);
  const stores: SalesPlanStore[] = [];
  for (const key of storeKeys) {
    const notes: string[] = [];
    const members = storeGroups.get(key)?.members ?? [key];
    if (members.length > 1) notes.push(`Объединены магазины одного адреса (${members.length} ключа 1С): продажи складываются.`);
    const baseMonth = baseMonths[0]!;
    const baseSales = revenueIn(key, [baseMonth]);
    const used = comparableMonths(key);
    const own = growthCoefficient(revenueIn(key, used), revenueIn(key, used.map((m) => addMonths(m, -12))));
    const skipped = recent.filter((m) => !used.includes(m));
    if (skipped.length && used.length) notes.push(`В прирост не вошли месяцы с неполными продажами (меньше ${MIN_ACTIVE_DAYS * 100}% дней в этом или прошлом году): ${skipped.join(", ")}.`);
    const trusted = own.coefficient !== null && used.length > 0 && own.coefficient >= GROWTH_LIMITS.min && own.coefficient <= GROWTH_LIMITS.max;
    const growth = trusted
      ? { ...own, used: own.coefficient!, source: "store" as const }
      : networkGrowth.coefficient !== null
        ? { ...own, used: networkGrowth.coefficient, source: "network" as const }
        : { ...own, used: 0, source: "none" as const };
    if (growth.source === "network") {
      notes.push(own.coefficient === null || !used.length
        ? "Нет полных месяцев для сравнения с прошлым годом: взят средний прирост по сети."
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
    const sales = new Map<string, { item: string; revenue: number; qty: number; actual: number }>();
    const sale = (item: string) => { let s = sales.get(item); if (!s) sales.set(item, s = { item, revenue: 0, qty: 0, actual: 0 }); return s; };
    for (const row of groupMonth ? itemsByMonth.get(groupMonth) ?? [] : []) { const s = sale(row.item); s.revenue += row.revenue; s.qty += row.qty; }
    for (const row of factItems.get(key) ?? []) sale(row.item).actual += row.revenue;
    const groups = buildGroupTree(catalog, [...sales.values()], plan);

    const actualByDay = new Map<number, number>();
    for (const row of factDaily.get(key) ?? []) { const d = Number(row.day.slice(8, 10)); actualByDay.set(d, (actualByDay.get(d) ?? 0) + row.revenue); }
    const fact = factDays ? compareDays(days, actualByDay, factDays) : null;
    const emptyDays = days.filter((d) => d.day <= factDays && !actualByDay.has(d.day)).length;
    if (emptyDays) notes.push(`За ${emptyDays} из ${factDays} прошедших дней нет отчётов о продажах: факт может быть занижен.`);

    stores.push({
      key, name: storeGroups.get(key)?.name ?? names.get(key) ?? key, memberKeys: storeGroups.get(key)?.members ?? [key], baseMonth, baseSales, growth, computedPlan, plan, planSource,
      shareMonths: shares.usedMonths, fact,
      periods: periods.map((p) => ({ ...p, actual: p.fromDay <= factDays ? sum(days.filter((d) => d.period === p.period && d.day <= factDays).map((d) => actualByDay.get(d.day) ?? 0)) : null })),
      days: days.map((d) => ({ ...d, date: `${month}-${String(d.day).padStart(2, "0")}`, actual: d.day <= factDays ? actualByDay.get(d.day) ?? 0 : null })),
      groupMonth, groups, notes
    });
  }
  stores.sort((a, b) => b.plan - a.plan || a.name.localeCompare(b.name, "ru"));

  const totalsByDay = Array.from({ length: daysInMonth }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`, plan: sum(stores.map((s) => s.days[i]!.plan)),
    actual: i < factDays ? sum(stores.map((s) => s.days[i]!.actual ?? 0)) : null
  }));
  const networkFact = factDays ? factSummary(sum(stores.map((s) => s.fact!.actual)), sum(stores.map((s) => s.fact!.planToDate))) : null;
  return {
    month, daysInMonth, baseMonths, growthWindow: { recent, prior }, factThrough,
    network: { growth: networkGrowth, plan: sum(stores.map((s) => s.plan)), fact: networkFact },
    totalsByDay, stores
  };
}
