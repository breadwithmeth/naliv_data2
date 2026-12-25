import { z } from "zod";
import { businessToday } from "../../lib/business-day.js";
import { addMonths, allocatePlan, compareDays, factSummary, monthLength, monthShares, roundShares, type FactSummary, type PlanDay, type PlanPeriod } from "./calc.js";
import { lflYears, networkPlan, planWindow, type LflYear } from "./network.js";
import { MANUAL_MONTHS, networkCoefficient, newStorePlans, type GrowthCoefficient } from "./new-stores.js";
import { checksYears, type CheckCell, type ChecksView, type ChecksYear } from "./checks.js";
import { derivedPlan, type DerivedPlan } from "./derived.js";
import { MARKSA_COLUMN, normativeColumn, purchasePlan, type ItemPrices, type PurchasePlan } from "./purchase.js";
import { yearPlans, type YearPlan } from "./year.js";
import { catalogEntries, monthlyChecks, monthlyPieces, monthlyTotals, normativeFlags, normatives, orderChecks, orderDays, salesLines, soldItems, storePrices, storeNames, type DateRange, type SaleRow } from "./source.js";
import { splitReport, type SplitReport } from "./split.js";
import { groupStores } from "./stores.js";
import { buildGroupTree, NO_GROUP, topGroup, type GroupNode } from "./tree.js";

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
  /** Growth of the network the plan aims at; the workbook uses 20%. */
  growth: z.coerce.number().min(-0.9).max(5).default(0.2),
  /** Growth of the number of receipts; by default the change of the like-for-like stores against last year. */
  checksGrowth: z.coerce.number().min(-0.9).max(5).optional(),
  stores: z.string().optional().transform((v) => v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined),
  /** Manual month plan per store key, JSON: {"<storeKey>": 36000000}. */
  plans: planOverrides.optional(),
  /** Also compute receipts and the purchase plan; they read far more data than the plan itself. */
  details: z.enum(["0", "1"]).default("0").transform((v) => v === "1")
});
export type SalesPlanQuery = z.infer<typeof salesPlanQuerySchema>;

export type SalesPlanStore = {
  key: string; name: string; memberKeys: string[];
  baseMonth: string; baseSales: number;
  /** Sales over the plan window and their share of the network (rounded to 0.01%, as in the workbook). */
  windowSales: number; share: number;
  /** Recently opened: outside the like-for-like base, `share` is 0. */
  isNew: boolean;
  computedPlan: number; plan: number;
  /** "recent": new store, previous month × average change of the network; "none": to be entered by hand; "pace": the same, but the previous month is not over and is projected. */
  planSource: "computed" | "recent" | "pace" | "manual" | "none";
  /** Period whose sales give the group shares of this store, inclusive days. */
  groupPeriod: { from: string; to: string };
  shareMonths: string[];
  /** Days behind the shares, oldest year first: the store's own, or the established network's for a new store. */
  baseYears: { month: string; days: { day: number; revenue: number; qty: number }[] }[]; baseScope: "store" | "network";
  periods: (PlanPeriod & { actual: number | null })[]; days: (PlanDay & { date: string; actual: number | null })[];
  /** Null while the planned month has no elapsed days with data. */
  fact: FactSummary | null;
  groups: GroupNode[];
  /** Sold items without the "Нормативный запас" checkbox: outside the shares and the plan. */
  unplanned: { items: number; revenue: number; qty: number; actual: number } | null;
  /** Null without `details`. */
  purchase: PurchasePlan | null; purchaseYear: PurchasePlan | null;
  yearPlan: YearPlan;
  notes: string[];
};
/** Plan of receipts (pieces) or orders (tenge) with the fact of the elapsed days. */
export type NamedPlan = Omit<DerivedPlan, "stores"> & { stores: (DerivedPlan["stores"][number] & { name: string; planToDate: number | null; actual: number | null })[] };
export type SalesPlanReport = {
  month: string; daysInMonth: number; baseMonths: string[];
  /** Period whose sales give the group shares, inclusive days. */
  groupPeriod: { from: string; to: string };
  /** Last day of the planned month that has sales data (today is never counted); null for a month not started. */
  factThrough: string | null;
  network: {
    /** Like-for-like stores: `windowSales` … `target` are theirs. */
    lflStores: number;
    windowMonths: string[]; windowSales: number; growth: number; grownSales: number; monthShareExact: number; monthShare: number;
    /** Plan of the like-for-like stores by the workbook formula; `plan` is the sum of all stores (rounded shares, new stores, manual plans). */
    target: number; plan: number; fact: FactSummary | null;
  };
  /** Average month-over-month change of the network that plans new stores; null without a full year of sales. */
  newStoreCoefficient: GrowthCoefficient | null;
  /** `units` (pieces sold) come with `details` only. */
  lfl: (Omit<LflYear, "stores"> & { units: { totals: number[]; lfl: number[] } | null; stores: (LflYear["stores"][number] & { name: string; units: number[] | null })[] })[];
  /** Null without `details`. */
  checks: (Omit<ChecksYear, "actual" | "workbook"> & Record<"actual" | "workbook", Omit<ChecksView, "stores"> & { stores: (ChecksView["stores"][number] & { name: string })[] }>)[] | null;
  /** Null without `details`. */
  checksPlan: NamedPlan | null;
  /** Receipts of customer orders. They are store receipts, so this plan is part of the store plans, not an addition. Null until loaded from 1C. */
  callCenter: { through: string | null; years: SalesPlanReport["lfl"]; plan: NamedPlan; /** Orders brought by delivery aggregators, part of the window sum. */ aggregatorShare: number } | null;
  /** Separate plans, facts and day schedules of the call center and of the stores without it; together they are the store plans. */
  split: SplitReport | null;
  /** Days whose sold pieces split the group plans between items, inclusive. */
  purchasePeriod: { from: string; to: string };
  totalsByDay: { date: string; plan: number; actual: number | null }[];
  stores: SalesPlanStore[];
};

const rangeOf = (month: string): DateRange => [`${month}-01`, `${addMonths(month, 1)}-01`];
const sum = (values: Iterable<number>) => { let total = 0; for (const v of values) total += v; return total; };

/** Rows of stores merged by address repeat a day: one entry per day. */
function sumDays(rows: readonly SaleRow[]) {
  const days = new Map<number, { day: number; revenue: number; qty: number }>();
  for (const row of rows) {
    const day = Number(row.day.slice(8, 10)), at = days.get(day);
    if (at) { at.revenue += row.revenue; at.qty += row.qty; } else days.set(day, { day, revenue: row.revenue, qty: row.qty });
  }
  return [...days.values()].sort((a, b) => a.day - b.day);
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) { const k = key(row); const list = map.get(k); if (list) list.push(row); else map.set(k, [row]); }
  return map;
}

export async function getSalesPlan(query: SalesPlanQuery): Promise<SalesPlanReport> {
  const { month } = query;
  const daysInMonth = monthLength(month);
  const baseMonths = Array.from({ length: query.years }, (_, i) => addMonths(month, -12 * (i + 1)));
  const today = businessToday();
  const started = `${month}-01` < today;
  const windowMonths = planWindow(month, addMonths(today.slice(0, 7), -1));
  /** Last month complete by the day of planning: new stores are planned from their latest sales. */
  const lastComplete = addMonths(month < today.slice(0, 7) ? month : today.slice(0, 7), -1);
  const through = windowMonths.at(-1) ?? addMonths(today.slice(0, 7), -1);
  // The workbook takes group shares from the last day of the base month through the two months after it (31.01–31.03 for January).
  const baseMonth = baseMonths[0]!;
  const groupPeriod = { from: `${baseMonth}-${monthLength(baseMonth)}`, to: `${addMonths(baseMonth, 2)}-${monthLength(addMonths(baseMonth, 2))}` };

  // The workbook splits by pieces sold from the start of the plan window to the day of planning.
  const planningDay = today < `${month}-01` ? today : `${month}-01`;
  const dayBefore = (days: number) => new Date(Date.parse(planningDay) - days * 86_400_000).toISOString().slice(0, 10);
  const purchasePeriod = { from: `${baseMonth}-01`, to: dayBefore(1) };
  // The month in progress on the day of planning (or just finished) and the one before it.
  const recentFrom = addMonths(dayBefore(1).slice(0, 7), -1);
  const totalsThrough = lastComplete > through ? lastComplete : through;
  const history = `${Number(through.slice(0, 4)) - 2}-01-01`;

  const [totalRows, checkRows, soldRows, priceRows, dailyRows, itemRows, catalog, factDailyRows, factItemRows, recentRows, pieceRows, flags, orderRows, orderCheckRows] = await Promise.all([
    monthlyTotals([history, `${addMonths(totalsThrough, 1)}-01`]),
    query.details ? monthlyChecks(history, `${addMonths(through, 1)}-01`) : [],
    query.details ? soldItems(purchasePeriod.from, planningDay) : [],
    query.details ? storePrices(planningDay) : [],
    salesLines(baseMonths.map(rangeOf), "daily"),
    salesLines([[groupPeriod.from, `${addMonths(baseMonth, 3)}-01`]], "item"),
    catalogEntries(),
    started ? salesLines([rangeOf(month)], "daily") : Promise.resolve<SaleRow[]>([]),
    started ? salesLines([rangeOf(month)], "item") : Promise.resolve<SaleRow[]>([]),
    salesLines([[`${recentFrom}-01`, planningDay]], "daily"),
    query.details ? monthlyPieces(history, `${addMonths(through, 1)}-01`) : [],
    normativeFlags(),
    orderDays([history, today]),
    orderChecks([history, today])
  ]);
  const factThrough = factDailyRows.reduce<string | null>((last, row) => row.day < today && (!last || row.day > last) ? row.day : last, null);
  const factDays = factThrough ? Number(factThrough.slice(8, 10)) : 0;

  // Stores of several legal entities at one address are one store: merge their rows under one key.
  const allKeys = [...new Set([...totalRows, ...checkRows, ...dailyRows, ...factDailyRows, ...recentRows, ...orderCheckRows ?? []].map((row) => row.store))].filter((key) => key !== "none");
  const names = await storeNames(allKeys);
  const recentRevenue = new Map<string, number>();
  for (const row of totalRows) if (windowMonths.includes(row.month)) recentRevenue.set(row.store, (recentRevenue.get(row.store) ?? 0) + row.revenue);
  const storeGroups = groupStores(names, (key) => recentRevenue.get(key) ?? 0);
  const merged = (row: SaleRow): SaleRow => { const group = storeGroups.get(row.store); return group && group.key !== row.store ? { ...row, store: group.key } : row; };
  dailyRows.forEach((row, i) => { dailyRows[i] = merged(row); });
  itemRows.forEach((row, i) => { itemRows[i] = merged(row); });
  factDailyRows.forEach((row, i) => { factDailyRows[i] = merged(row); });
  factItemRows.forEach((row, i) => { factItemRows[i] = merged(row); });

  const monthly = new Map<string, Map<string, number>>(); // store -> month -> revenue
  for (const row of totalRows) {
    if (row.store === "none") continue;
    const key = storeGroups.get(row.store)?.key ?? row.store;
    const byMonth = monthly.get(key) ?? new Map<string, number>(); monthly.set(key, byMonth);
    byMonth.set(row.month, (byMonth.get(row.month) ?? 0) + row.revenue);
  }
  const recent = groupBy(recentRows.map(merged).filter((row) => row.store !== "none"), (row) => row.store);
  const lfl = lflYears(monthly, through);
  const newStoreCoefficient = networkCoefficient(lfl, month);
  const newStores = newStorePlans({ month, sales: monthly, windowMonths, coefficient: newStoreCoefficient?.value ?? 0, daily: recent, dailyFrom: recentFrom });
  const network = networkPlan(new Map([...monthly].filter(([key]) => !newStores.has(key))), windowMonths, query.growth);
  const windowSalesOf = (key: string) => sum(windowMonths.map((m) => monthly.get(key)?.get(m) ?? 0));
  const nameOf = (key: string) => storeGroups.get(key)?.name ?? names.get(key) ?? key;

  const factDaily = groupBy(factDailyRows, (row) => row.store);
  const factItems = groupBy(factItemRows, (row) => row.store);
  // A store that sells in the planned month is listed even without history, so the network fact is complete.
  let storeKeys = [...new Set([...monthly.keys(), ...factDaily.keys(), ...newStores.keys()])]
    .filter((key) => key !== "none" && (windowSalesOf(key) > 0 || factDaily.has(key) || newStores.has(key)));
  if (query.stores) storeKeys = storeKeys.filter((key) => query.stores!.includes(key));

  const daily = groupBy(dailyRows, (row) => row.store);
  const items = groupBy(itemRows, (row) => row.store);
  // New stores: day shares of the established network, group shares of the store's own latest sales.
  const planned = storeKeys.filter((key) => newStores.has(key));
  const latestPeriod = { from: `${addMonths(lastComplete, -2)}-01`, to: dayBefore(1) };
  const latestItems = planned.length ? groupBy((await salesLines([[latestPeriod.from, planningDay]], "item", planned.flatMap((key) => storeGroups.get(key)?.members ?? [key]))).map(merged), (row) => row.store) : new Map<string, SaleRow[]>();
  const basesOf = (rows: readonly SaleRow[]) => {
    const byMonth = groupBy(rows, (row) => row.day.slice(0, 7));
    return baseMonths.map((m) => ({ month: m, days: sumDays(byMonth.get(m) ?? []) }));
  };
  const networkBases = planned.length ? basesOf(dailyRows.filter((row) => row.store !== "none" && !newStores.has(row.store))) : null;
  const networkShares = networkBases && roundShares(monthShares(networkBases, daysInMonth), daysInMonth);
  const soldByStore = groupBy(soldRows, (row) => storeGroups.get(row.store)?.key ?? row.store);
  const columns = new Map(storeKeys.map((key) => [key, normativeColumn(nameOf(key))]));
  const normative = await normatives([...new Set([...columns.values()].filter((c): c is string => c !== null && c !== MARKSA_COLUMN))]);
  if (flags) normative.set(MARKSA_COLUMN, flags.marksa);
  const flagged = flags?.flagged ?? null;
  const prices = groupBy(priceRows, (row) => row.store);
  // Last year's month still in progress is projected by its past days, so the year plan has all twelve months.
  const currentMonth = today.slice(0, 7);
  const currentDays = recentRows.reduce((last, row) => row.day.startsWith(currentMonth) ? Math.max(last, Number(row.day.slice(8, 10))) : last, 0);
  const projected = new Map([...recent].map(([key, rows]) => [key, currentDays ? sum(rows.filter((r) => r.day.startsWith(currentMonth)).map((r) => r.revenue)) / currentDays * monthLength(currentMonth) : 0]));
  const stores: (Omit<SalesPlanStore, "purchase" | "purchaseYear" | "yearPlan"> & { pieces: Map<string, number>; yearGroups: Map<string, number> })[] = [];
  for (const key of storeKeys) {
    const notes: string[] = [];
    const members = storeGroups.get(key)?.members ?? [key];
    if (members.length > 1) notes.push(`Объединены магазины одного адреса (${members.length} ключа 1С): продажи складываются.`);
    const baseSales = monthly.get(key)?.get(baseMonth) ?? 0;
    const own = network.stores.get(key) ?? { share: 0, plan: 0 };
    const sold = windowMonths.filter((m) => (monthly.get(key)?.get(m) ?? 0) > 0).length;
    const opening = newStores.get(key);
    if (opening && opening.plan !== null) {
      const money = (value: number) => Math.round(value).toLocaleString("ru");
      const coefficient = newStoreCoefficient ? `средний прирост сети от месяца к месяцу за ${newStoreCoefficient.year} год ${(newStoreCoefficient.value * 100).toFixed(2).replace(".", ",")}%` : "0% прироста (нет полного года продаж)";
      notes.push(`Новый магазин (первые продажи ${opening.opened}): план = продажи ${opening.baseMonth} (${money(opening.baseSales)}) + ${coefficient}${opening.steps > 1 ? ` за каждый из ${opening.steps} месяцев` : ""}.`);
      if (opening.projected) notes.push(`План предварительный: продажи ${opening.baseMonth} пересчитаны на полный месяц по дням с данными (${opening.days}).`);
    } else if (opening?.young) notes.push(`Новый магазин (первые продажи ${opening.opened}), работает меньше ${MANUAL_MONTHS} месяцев: план нужно ввести вручную.`);
    else if (opening) notes.push("Новый магазин, продаж пока слишком мало для расчёта: план нужно ввести вручную.");
    else if (own.share === 0) notes.push("Доля магазина в продажах сети меньше 0,01%: план нужно ввести вручную.");
    else if (sold < windowMonths.length) notes.push(`Магазин продавал ${sold} из ${windowMonths.length} месяцев расчёта: его доля и план занижены.`);
    const computedPlan = opening ? opening.plan ?? 0 : own.plan;
    const manual = query.plans?.[key];
    const plan = manual ?? computedPlan;
    const planSource = manual !== undefined ? "manual" as const : opening ? opening.plan === null ? "none" as const : opening.projected ? "pace" as const : "recent" as const : own.share > 0 ? "computed" as const : "none" as const;

    const bases = opening && networkBases ? networkBases : basesOf(daily.get(key) ?? []);
    const shares = opening && networkShares ? networkShares : roundShares(monthShares(bases, daysInMonth), daysInMonth);
    if (opening) notes.push("Доли дней взяты средние по сети: своей истории мало.");
    else for (const m of baseMonths) if (!shares.usedMonths.includes(m)) notes.push(`Нет продаж в ${m}: этот год не участвует в долях.`);
    if (!shares.hasBase) notes.push("Нет прошлых продаж для долей: план разложен поровну по дням.");
    const { periods, days } = allocatePlan(plan, shares, daysInMonth);

    const sales = new Map<string, { item: string; revenue: number; qty: number; actual: number }>();
    const sale = (item: string) => { let s = sales.get(item); if (!s) sales.set(item, s = { item, revenue: 0, qty: 0, actual: 0 }); return s; };
    for (const row of (opening ? latestItems : items).get(key) ?? []) { const s = sale(row.item); s.revenue += row.revenue; s.qty += row.qty; }
    for (const row of factItems.get(key) ?? []) sale(row.item).actual += row.revenue;
    if (!flagged) notes.push("Галочки «Нормативный запас» ещё не загружены из 1С: план разложен по всем проданным товарам.");
    const groups = buildGroupTree(catalog, [...sales.values()].filter((s) => !flagged || flagged.has(s.item)), plan);
    const rest = flagged ? [...sales.values()].filter((s) => !flagged.has(s.item)) : [];
    const unplanned = rest.length ? { items: rest.length, revenue: sum(rest.map((s) => s.revenue)), qty: sum(rest.map((s) => s.qty)), actual: sum(rest.map((s) => s.actual)) } : null;

    const pieces = new Map<string, number>(), yearGroups = new Map<string, number>();
    for (const row of soldByStore.get(key) ?? []) {
      pieces.set(row.item, (pieces.get(row.item) ?? 0) + row.qty);
      if (flagged && !flagged.has(row.item)) continue;
      const group = topGroup(catalog, row.item) ?? NO_GROUP;
      yearGroups.set(group, (yearGroups.get(group) ?? 0) + row.revenue);
    }

    const actualByDay = new Map<number, number>();
    for (const row of factDaily.get(key) ?? []) { const d = Number(row.day.slice(8, 10)); actualByDay.set(d, (actualByDay.get(d) ?? 0) + row.revenue); }
    const fact = factDays ? compareDays(days, actualByDay, factDays) : null;
    const emptyDays = days.filter((d) => d.day <= factDays && !actualByDay.has(d.day)).length;
    if (emptyDays) notes.push(`За ${emptyDays} из ${factDays} прошедших дней нет отчётов о продажах: факт может быть занижен.`);

    stores.push({
      key, name: nameOf(key), memberKeys: storeGroups.get(key)?.members ?? [key], baseMonth, baseSales, windowSales: windowSalesOf(key), share: own.share, isNew: !!opening, computedPlan, plan, planSource,
      groupPeriod: opening ? latestPeriod : groupPeriod, shareMonths: shares.usedMonths,
      baseYears: [...bases].reverse(), baseScope: opening ? "network" : "store", fact,
      periods: periods.map((p) => ({ ...p, actual: p.fromDay <= factDays ? sum(days.filter((d) => d.period === p.period && d.day <= factDays).map((d) => actualByDay.get(d.day) ?? 0)) : null })),
      days: days.map((d) => ({ ...d, date: `${month}-${String(d.day).padStart(2, "0")}`, actual: d.day <= factDays ? actualByDay.get(d.day) ?? 0 : null })),
      groups, unplanned, pieces, yearGroups, notes
    });
  }
  stores.sort((a, b) => b.plan - a.plan || a.name.localeCompare(b.name, "ru"));

  const totalsByDay = Array.from({ length: daysInMonth }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`, plan: sum(stores.map((s) => s.days[i]!.plan)),
    actual: i < factDays ? sum(stores.map((s) => s.days[i]!.actual ?? 0)) : null
  }));
  const networkFact = factDays ? factSummary(sum(stores.map((s) => s.fact!.actual)), sum(stores.map((s) => s.fact!.planToDate))) : null;
  const checks = new Map<string, Map<string, CheckCell>>();
  for (const { store, month: m, ...cell } of checkRows) {
    const key = storeGroups.get(store)?.key ?? store;
    const byMonth = checks.get(key) ?? new Map<string, CheckCell>(); checks.set(key, byMonth);
    const at = byMonth.get(m);
    byMonth.set(m, at ? { count: at.count + cell.count, sum: at.sum + cell.sum, distinctCount: at.distinctCount + cell.distinctCount, distinctSum: at.distinctSum + cell.distinctSum } : cell);
  }
  const years = yearPlans({ month, growth: query.growth, sales: monthly, currentMonth, projected, stores: stores.map((s) => ({ key: s.key, plan: s.plan, opened: newStores.get(s.key)?.opened ?? null })) });
  /** Year group plans follow the sales of the whole purchase period, not the season of the planned month. */
  const withPurchase = ({ pieces, yearGroups, ...store }: (typeof stores)[number]): SalesPlanStore => {
    const yearPlan = years.get(store.key)!;
    if (!query.details) return { ...store, purchase: null, purchaseYear: null, yearPlan };
    const column = columns.get(store.key), own = column ? normative.get(column) ?? null : null;
    const buying = new Map<string, ItemPrices>((prices.get(store.key) ?? []).map((row) => [row.item, row]));
    const sold = sum(yearGroups.values());
    const groups = [...yearGroups].map(([key, revenue]) => ({ key, name: key === NO_GROUP ? "Без группы" : catalog.get(key)?.name ?? "Без названия", plan: sold > 0 ? yearPlan.total * revenue / sold : 0 })).sort((a, b) => b.plan - a.plan);
    return { ...store, yearPlan, purchase: purchasePlan(catalog, store.groups.filter((g) => g.depth === 0), pieces, buying, flagged, own), purchaseYear: purchasePlan(catalog, groups, pieces, buying, flagged, own) };
  };
  const byStore = (rows: readonly { store: string; month: string; value: number }[]) => {
    const map = new Map<string, Map<string, number>>();
    for (const row of rows) {
      if (row.store === "none") continue;
      const key = storeGroups.get(row.store)?.key ?? row.store, at = map.get(key) ?? new Map<string, number>(); map.set(key, at);
      at.set(row.month, (at.get(row.month) ?? 0) + row.value);
    }
    return map;
  };
  /** Plan by store with its part for the elapsed days, in proportion to the sales plan. */
  const derive = (values: ReadonlyMap<string, ReadonlyMap<string, number>>, growth: number | null, actual: ReadonlyMap<string, ReadonlyMap<string, number>> | null): NamedPlan => {
    const plan = derivedPlan({ values, sales: monthly, windowMonths, growth, stores: stores.map((s) => ({ key: s.key, isNew: s.isNew, salesPlan: s.plan })) });
    return { ...plan, stores: plan.stores.map((row) => {
      const store = stores.find((s) => s.key === row.key)!;
      return { ...row, name: store.name, planToDate: store.fact && row.plan !== null && store.plan > 0 ? row.plan * store.fact.planToDate / store.plan : null, actual: factDays && actual ? actual.get(row.key)?.get(month) ?? 0 : null };
    }) };
  };
  const factEnd = factThrough && new Date(Date.parse(factThrough) + 86_400_000).toISOString().slice(0, 10);
  const checksFact = query.details && factEnd ? byStore((await monthlyChecks(`${month}-01`, factEnd)).map((r) => ({ ...r, value: r.count }))) : null;
  const checksPlan = query.details ? derive(byStore(checkRows.map((r) => ({ ...r, value: r.count }))), query.checksGrowth ?? null, checksFact) : null;
  const pieces = new Map<string, Map<string, number>>(); // store -> month -> pieces
  for (const row of pieceRows) {
    const key = storeGroups.get(row.store)?.key ?? row.store;
    const byMonth = pieces.get(key) ?? new Map<string, number>(); pieces.set(key, byMonth);
    byMonth.set(row.month, (byMonth.get(row.month) ?? 0) + row.qty);
  }
  const named = (view: ChecksView) => ({ ...view, stores: view.stores.map((s) => ({ ...s, name: nameOf(s.key) })) });
  const yearTables = (tables: readonly LflYear[], units: ReadonlyMap<string, ReadonlyMap<string, number>> | null): SalesPlanReport["lfl"] => tables.map((year) => {
    const rows = year.stores.map((s) => ({ ...s, name: nameOf(s.key), units: units ? year.months.map((m) => units.get(s.key)?.get(m) ?? 0) : null }));
    const total = (only: (s: (typeof rows)[number], i: number) => boolean) => year.months.map((_, i) => sum(rows.filter((s) => only(s, i)).map((s) => s.units?.[i] ?? 0)));
    return { ...year, stores: rows, units: units ? { totals: total(() => true), lfl: total((s, i) => s.comparable[i]!) } : null };
  });
  /** A plan typed for a like-for-like store changes its call center part in the same proportion; new stores follow their plan already. */
  const withManual = (plan: NamedPlan): NamedPlan => {
    const rows = plan.stores.map((row) => {
      const store = stores.find((s) => s.key === row.key)!;
      if (row.plan === null || store.isNew || store.planSource !== "manual" || !(store.computedPlan > 0)) return row;
      const value = row.plan * store.plan / store.computedPlan;
      return { ...row, plan: value, planToDate: store.fact && store.plan > 0 ? value * store.fact.planToDate / store.plan : null };
    });
    return { ...plan, stores: rows, plan: sum(rows.map((r) => r.plan ?? 0)) };
  };
  const orderDates = (orderCheckRows ?? []).map((r) => r.day).sort(), firstDay = orderDates[0] ?? "";
  // Orders start in the middle of January 2025: an incomplete first month is left out, or it would show a false growth.
  const partial = Number(firstDay.slice(8)) > 1 ? firstDay.slice(0, 7) : null;
  const callCenter = (): SalesPlanReport["callCenter"] => {
    const rows = orderCheckRows ?? [];
    if (!rows.length) return null;
    const monthsOf = (pick: (row: (typeof rows)[number]) => number) => rows.filter((row) => !partial || !row.day.startsWith(partial)).map((row) => ({ store: row.store, month: row.day.slice(0, 7), value: pick(row) }));
    const amounts = byStore(monthsOf((r) => r.amount));
    const inWindow = (orderRows ?? []).filter((r) => windowMonths.includes(r.day.slice(0, 7)));
    const fact = byStore(rows.filter((r) => factThrough && r.day.startsWith(month) && r.day <= factThrough).map((r) => ({ store: r.store, month, value: r.amount })));
    const windowAmount = sum(inWindow.map((r) => r.amount));
    return {
      through: orderDates.at(-1) ?? null,
      years: yearTables(lflYears(amounts, through, Number(firstDay.slice(0, 4))), byStore(monthsOf((r) => r.checks)))
        .map((y) => partial && y.year === Number(partial.slice(0, 4)) + 1 ? { ...y, totalGrowth: null } : y),
      plan: withManual(derive(amounts, query.growth, fact)), aggregatorShare: windowAmount > 0 ? sum(inWindow.filter((r) => r.aggregator).map((r) => r.amount)) / windowAmount : 0
    };
  };
  const calls = callCenter();
  const split = calls && splitReport({
    stores, callPlans: new Map(calls.plan.stores.map((s) => [s.key, s.plan ?? 0])), baseMonth, baseMonths: baseMonths.filter((m) => m !== partial),
    orders: (orderCheckRows ?? []).map((row) => ({ ...row, store: storeGroups.get(row.store)?.key ?? row.store }))
  });
  // The call center has its own schedule, so its plan to date comes from it.
  if (calls && split) for (const row of calls.plan.stores) if (row.plan !== null) row.planToDate = split.stores.find((s) => s.key === row.key)!.calls.planToDate;
  const { stores: shares, ...networkFields } = network;
  return {
    month, daysInMonth, baseMonths, groupPeriod, factThrough,
    network: { ...networkFields, lflStores: [...shares.values()].filter((s) => s.sales > 0).length, plan: sum(stores.map((s) => s.plan)), fact: networkFact },
    newStoreCoefficient,
    lfl: yearTables(lfl, query.details ? pieces : null),
    checks: !query.details ? null : checksYears(checks, through).map((y) => ({ ...y, actual: named(y.actual), workbook: named(y.workbook) })),
    checksPlan, callCenter: calls, split, purchasePeriod, totalsByDay, stores: stores.map(withPurchase)
  };
}
