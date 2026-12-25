import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, allocatePlan, compareDays, monthLength, monthShares, periodOf } from "../src/services/sales-plan/calc.js";
import { addressKey, groupStores } from "../src/services/sales-plan/stores.js";
import { lflYears, networkPlan, planWindow } from "../src/services/sales-plan/network.js";
import { buildGroupTree, type CatalogEntry } from "../src/services/sales-plan/tree.js";
import { checksYears } from "../src/services/sales-plan/checks.js";
import { networkCoefficient, newStorePlans } from "../src/services/sales-plan/new-stores.js";
import { splitReport } from "../src/services/sales-plan/split.js";
import { derivedPlan } from "../src/services/sales-plan/derived.js";
import { yearPlans } from "../src/services/sales-plan/year.js";
import { orderDaysOf } from "../src/services/sales-plan/order-days.js";
import { planUnits, purchasePlan } from "../src/services/sales-plan/purchase.js";

// First ten days of January 2024 of the "Анет Баба 7/2" store from the planning workbook (row "тг").
const januaryFirstDecade = [709766, 452885, 337388, 147805, 152913, 312315, 279358, 205491, 199832, 186514];

test("calendar helpers", () => {
  assert.equal(monthLength("2024-02"), 29);
  assert.equal(monthLength("2027-01"), 31);
  assert.equal(addMonths("2027-01", -12), "2026-01");
  assert.equal(addMonths("2026-11", 3), "2027-02");
  assert.deepEqual([1, 10, 11, 20, 21, 31].map(periodOf), [0, 0, 1, 1, 2, 2]);
});

test("day share inside the period matches the workbook (23.78% for day 1)", () => {
  const days = januaryFirstDecade.map((revenue, i) => ({ day: i + 1, revenue }));
  const shares = monthShares([{ month: "2024-01", days }], 31);
  assert.ok(Math.abs(shares.dayShares[0]! * 100 - 23.783595770753756) < 1e-9);
  assert.ok(Math.abs(shares.dayShares[1]! * 100 - 15.175753375954631) < 1e-9);
  // Only the first decade had sales, so it carries the whole month.
  assert.deepEqual(shares.periodShares, [1, 0, 0]);
});

test("shares are averaged over base months and every group sums to one", () => {
  const a = { month: "2025-01", days: [{ day: 1, revenue: 30 }, { day: 2, revenue: 70 }, { day: 11, revenue: 100 }] };
  const b = { month: "2024-01", days: [{ day: 1, revenue: 50 }, { day: 2, revenue: 50 }, { day: 15, revenue: 300 }] };
  const shares = monthShares([a, b], 31);
  assert.deepEqual(shares.usedMonths, ["2025-01", "2024-01"]);
  // Period 1: 100/200 in A, 100/400 in B -> average 0.375.
  assert.ok(Math.abs(shares.periodShares[0] - 0.375) < 1e-12);
  assert.ok(Math.abs(shares.periodShares.reduce((x, y) => x + y, 0) - 1) < 1e-12);
  assert.ok(Math.abs(shares.dayShares[0]! - 0.4) < 1e-12);     // (0.3 + 0.5) / 2
  for (const [from, to] of [[1, 10], [11, 20], [21, 31]] as const) {
    let sum = 0; for (let d = from; d <= to; d++) sum += shares.dayShares[d - 1]!;
    assert.ok(Math.abs(sum - 1) < 1e-12, `period ${from}-${to}`);
  }
});

test("without any base sales the plan is spread evenly", () => {
  const shares = monthShares([{ month: "2025-01", days: [] }], 30);
  assert.equal(shares.hasBase, false);
  const { periods, days } = allocatePlan(3000, shares, 30);
  assert.ok(Math.abs(periods.reduce((s, p) => s + p.plan, 0) - 3000) < 1e-9);
  assert.ok(days.every((d) => Math.abs(d.plan - 100) < 1e-9));
});

test("allocated day plans add up to the month plan", () => {
  const base = [{ month: "2025-01", days: Array.from({ length: 31 }, (_, i) => ({ day: i + 1, revenue: 100 + ((i * 37) % 11) * 10 })) }];
  const shares = monthShares(base, 31);
  const { periods, days } = allocatePlan(36338327.65, shares, 31);
  assert.ok(Math.abs(days.reduce((s, d) => s + d.plan, 0) - 36338327.65) < 1e-4);
  for (const period of periods) {
    const inPeriod = days.filter((d) => d.period === period.period).reduce((s, d) => s + d.plan, 0);
    assert.ok(Math.abs(inPeriod - period.plan) < 1e-4);
  }
});

test("group tree multiplies the store plan by each node's share of sales", () => {
  const catalog = new Map<string, CatalogEntry>([
    ["alc", { key: "alc", name: "Алкоголь", parent: null, folder: true }],
    ["wine", { key: "wine", name: "Вина", parent: "alc", folder: true }],
    ["w1", { key: "w1", name: "Вино А", parent: "wine", folder: false }],
    ["w2", { key: "w2", name: "Вино Б", parent: "wine", folder: false }],
    ["v1", { key: "v1", name: "Водка", parent: "alc", folder: false }]
  ]);
  const tree = buildGroupTree(catalog, [
    { item: "w1", revenue: 300, qty: 3 }, { item: "w2", revenue: 100, qty: 1 }, { item: "v1", revenue: 600, qty: 6 }, { item: "ghost", revenue: 0, qty: 0 }
  ], 1000);
  const byKey = new Map(tree.map((n) => [n.key, n]));
  assert.equal(byKey.get("alc")!.share, 1);
  assert.equal(byKey.get("wine")!.plan, 400);
  assert.equal(byKey.get("w1")!.plan, 300);
  // Shown shares are of the group one level up: wine is 40% of alcohol, wine A is 75% of wine.
  assert.deepEqual(["alc", "wine", "w1", "w2", "v1"].map((k) => byKey.get(k)!.parentShare), [1, 0.4, 0.75, 0.25, 0.6]);
  assert.equal(byKey.get("v1")!.depth, 1);
  // Siblings are ordered by sales: Водка (600) before Вина (400).
  assert.ok(tree.findIndex((n) => n.key === "v1") < tree.findIndex((n) => n.key === "wine"));
  assert.equal(byKey.get("ghost")!.name, "Без названия");
});

test("a cycle in the catalog does not hang the tree", () => {
  const catalog = new Map<string, CatalogEntry>([
    ["a", { key: "a", name: "A", parent: "b", folder: true }],
    ["b", { key: "b", name: "B", parent: "a", folder: true }],
    ["i", { key: "i", name: "Item", parent: "a", folder: false }]
  ]);
  const tree = buildGroupTree(catalog, [{ item: "i", revenue: 10, qty: 1 }], 10);
  assert.ok(tree.some((n) => n.key === "i"));
});

test("stores of different legal entities at one address are one store", () => {
  assert.equal(addressKey("ИП Ансатов А. Н. г.Караганда ул. Гоголя 75/1 пивоварня"), addressKey("ИП Другой г.Караганда ул.Гоголя 75/1 Пивоварня"));
  assert.notEqual(addressKey("ИП A г.Павлодар ул.Толстого 90"), addressKey("ИП A г.Павлодар ул.Толстого 91"));
  assert.equal(addressKey("Отдел IT"), null);
  const names = new Map([
    ["a", "ИП BaZZa Logistics г.Караганда ул.Гоголя 57"], ["b", "ИП Ансатов А. Н. г.Караганда ул.Гоголя 57"],
    ["c", "ИП Ансатов А. Н. г.Караганда ул.Маркса 7"], ["d", "Офис КРГ"]
  ]);
  const groups = groupStores(names, (key) => key === "b" ? 100 : 1);
  assert.equal(groups.get("a")!.key, "b");
  assert.equal(groups.get("b")!.key, "b");
  assert.deepEqual(groups.get("a")!.members, ["b", "a"]);
  assert.equal(groups.get("a")!.name, "ИП Ансатов А. Н. + ИП BaZZa Logistics г.Караганда ул.Гоголя 57");
  assert.equal(groups.get("c")!.name, "ИП Ансатов А. Н. г.Караганда ул.Маркса 7");
  assert.equal(groups.get("d")!.key, "d");
});

test("fact is compared with the plan of the elapsed days only", () => {
  const days = [1, 2, 3].map((day) => ({ day, plan: 100 }));
  const result = compareDays(days, new Map([[1, 150], [3, 999]]), 2);
  assert.deepEqual(result, { actual: 150, planToDate: 200, deviation: -50, completion: 0.75 });
  assert.equal(compareDays(days, new Map(), 0).completion, null);
});

test("the month plan repeats the workbook: window sales x 1.2 x 10% x store share", () => {
  assert.deepEqual([planWindow("2027-01", "2026-12")[0], planWindow("2027-01", "2026-12").at(-1)], ["2026-01", "2026-11"]);
  const window = planWindow("2027-01", "2026-11");
  // Sheet "Лист2": Z1361 (network), C1361 (January 2026), Z1349 and Z1351 (stores).
  const row = (total: number, january: number) => new Map([["2026-01", january], ["2026-02", total - january]]);
  const anet = 304083676.11, brewery = 80981157, network = 4014764655.96, january = 393742126.63;
  const plan = networkPlan(new Map([["anet", row(anet, 30375717.09)], ["brewery", row(brewery, 3682974)],
    ["rest", row(network - anet - brewery, january - 30375717.09 - 3682974)]]), window, 0.2);
  assert.equal(plan.monthShare, 0.1);
  assert.ok(Math.abs(plan.target - 481771758.7152) < 0.01); // AD1361
  assert.equal(plan.stores.get("anet")!.share, 0.0757);
  assert.ok(Math.abs(plan.stores.get("anet")!.plan - 36470122.1347) < 0.01); // AC1349
  assert.equal(plan.stores.get("brewery")!.share, 0.0202); // the workbook has 0.002 typed by mistake
});

test("LFL counts a store in the months it also sold a year earlier", () => {
  const sales = new Map([
    ["old", new Map([["2024-01", 100], ["2024-02", 100], ["2025-01", 110], ["2025-02", 120], ["2026-01", 130], ["2026-02", 140]])],
    ["new", new Map([["2025-02", 50], ["2026-01", 60], ["2026-02", 70]])]
  ]);
  const [, y25, y26] = lflYears(sales, "2026-02");
  assert.deepEqual(y25!.lfl.slice(0, 2), [110, 120]);
  assert.deepEqual(y26!.lfl, [130, 210]);
  assert.equal(y26!.lflGrowth, 340 / 230 - 1); // workbook: against last year's LFL row (without "new")
  assert.equal(y26!.comparableGrowth, 340 / 280 - 1); // the same store-months on both sides
});

test("purchase plan repeats the workbook rows of Лист3", () => {
  // Row 436: 250 of 8901 pieces of a 10 140 280.58 plan at 1520 / 1008 -> 187 pieces.
  const catalog = new Map([["g", { name: "Алкоголь", parent: null, folder: true }], ["a", { name: "Jagermeister", parent: "g", folder: false }], ["b", { name: "Прочее", parent: "g", folder: false }]]);
  const plan = purchasePlan(catalog as never, [{ key: "g", name: "Алкоголь", plan: 10140280.57855924 }], new Map([["a", 250], ["b", 8651]]), new Map([["a", { buy: 1008, retail: 1520 }]]), null, new Map([["a", 10], ["b", 5]]));
  const item = plan.items.find((i) => i.key === "a")!;
  assert.ok(Math.abs(item.target - 284807.3412694989) < 1e-6);
  assert.deepEqual([item.units, item.sales, item.cost, item.profit, item.normative], [187, 284240, 188496, 95744, 10]);
  assert.equal(plan.groups[0]!.unpriced, 1);
  assert.equal(plan.sales, 284240);
  assert.equal(planUnits(140, 1000), 0.14); // below half a piece stays a fraction
  assert.equal(planUnits(500, 1000), 1);
});

test("only items with the checkbox are bought, the rest is counted", () => {
  const catalog = new Map<string, CatalogEntry>([["g", { key: "g", name: "Снеки", parent: null, folder: true }],
    ...["a", "b", "c"].map((k): [string, CatalogEntry] => [k, { key: k, name: k, parent: "g", folder: false }])]);
  const sold: [string, number][] = [["a", 30], ["b", 10], ["c", 60]];
  const buy = (active: Set<string> | null) => purchasePlan(catalog, [{ key: "g", name: "Снеки", plan: 1000 }], new Map(sold), new Map(sold.map(([k]) => [k, { buy: 1, retail: 2 }])), active, null);
  const some = buy(new Set(["a", "b"]));
  assert.deepEqual([some.items.map((i) => [i.key, i.target]), some.groups[0]!.inactive, some.sales], [[["a", 750], ["b", 250]], 1, 1000]);
  assert.equal(buy(null).items.length, 3);
});

test("receipts plan: like-for-like stores by the formula, a new store by its sales plan", () => {
  const windowMonths = ["2026-01", "2026-02"];
  const row = (...v: [string, number][]) => new Map(v);
  const values = new Map([["old", row(["2025-01", 80], ["2025-02", 80], ["2026-01", 100], ["2026-02", 100])], ["new", row(["2026-02", 10])]]);
  const sales = new Map([["old", row(["2026-01", 1000], ["2026-02", 1000])], ["new", row(["2026-02", 200])]]);
  const stores = [{ key: "old", isNew: false, salesPlan: 1200 }, { key: "new", isNew: true, salesPlan: 400 }, { key: "empty", isNew: true, salesPlan: 0 }];
  const plan = derivedPlan({ values, sales, windowMonths, stores, growth: null });
  assert.equal(plan.growth, 0.25); // 200 against 160 a year earlier
  assert.deepEqual(plan.stores.map((s) => s.plan), [125, 20, null]); // 200 × 1.25 × 50%; 400 / (200 / 10)
  assert.equal(derivedPlan({ values, sales, windowMonths, stores, growth: 0.1 }).stores[0]!.plan, 200 * 1.1 * 0.5);
});

test("year plan keeps the month plan, grows last year and projects the month in progress", () => {
  const months = Array.from({ length: 11 }, (_, i): [string, number] => [`2026-${String(i + 1).padStart(2, "0")}`, 100 * (i + 1)]);
  const input = { month: "2027-01", growth: 0.2, sales: new Map([["old", new Map(months)]]), currentMonth: "2026-12", projected: new Map([["old", 2000]]) };
  const years = yearPlans({ ...input, stores: [{ key: "old", plan: 130, opened: null }, { key: "new", plan: 10, opened: "2026-07" }] });
  const old = years.get("old")!;
  assert.deepEqual([old.months[0]!.plan, old.months[1]!.plan, old.months[11]!.plan, old.projected, old.missing], [130, 240, 2400, "2026-12", []]);
  assert.equal(years.get("new")!.months[1]!.plan, 20); // February sells twice January
  // In a year that is planned too early the unknown months are named, not guessed.
  assert.deepEqual(yearPlans({ ...input, month: "2027-12", currentMonth: "2026-10", stores: [{ key: "old", plan: 5, opened: null }] }).get("old")!.missing, ["2027-11"]);
});

test("customer orders: posted and not cancelled, by day, store and aggregator", () => {
  const doc = { Date: "2026-12-01T10:00:00", Posted: true, DeletionMark: false, Магазин_Key: "s", СуммаДокумента: 100, Отменено: false };
  assert.deepEqual(orderDaysOf([doc, { ...doc, СуммаДокумента: 50 }, { ...doc, Отменено: true }, { ...doc, Posted: false }, { ...doc, Налив_Яндекс: true }]), [
    { day: "2026-12-01", store: "s", aggregator: false, orders: 2, amount: 150 }, { day: "2026-12-01", store: "s", aggregator: true, orders: 1, amount: 100 }]);
});

test("receipts: actual counts every receipt, workbook counts distinct amounts", () => {
  const cell = (count: number, sum: number, distinctCount: number, distinctSum: number) => ({ count, sum, distinctCount, distinctSum });
  const years = checksYears(new Map([
    ["a", new Map([["2025-01", cell(10, 1000, 4, 600)], ["2026-01", cell(12, 1800, 6, 1200)]])],
    ["new", new Map([["2026-01", cell(5, 500, 5, 500)]])]
  ]), "2026-01");
  const now = years.at(-1)!;
  assert.equal(now.actual.total.count, 17);
  assert.equal(now.actual.total.average, 2300 / 17);
  assert.equal(now.actual.lfl.count, 12);
  assert.ok(Math.abs(now.actual.countGrowth! - 0.2) < 1e-12);
  assert.ok(Math.abs(now.actual.averageGrowth! - 0.5) < 1e-12);
  assert.equal(now.workbook.total.count, 11);
  assert.equal(now.workbook.total.average, 150); // mean of the stores' averages 200 and 100
});

const daysOf = (month: string, from: number, to: number, revenue: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ day: `${month}-${String(from + i).padStart(2, "0")}`, revenue }));

test("the coefficient of new stores is the average month-over-month change of the network row", () => {
  // Row "LFL итого" of Лист2 for 2025, tenge.
  const row = [265613350.1, 214899145.9, 180555371.37, 241528691.78, 296797999.7, 320580865.52, 331554730.39, 328520411.16, 263608043.92, 276621723.46, 277462794.84, 301964470.45];
  const months = row.map((_, i) => `2025-${String(i + 1).padStart(2, "0")}`);
  const unfinished = { year: 2026, months: ["2026-01"], totals: [1] };
  // January is preceded by December 2026, whose last year is 2025; so is a plan made before 2026 is over.
  for (const month of ["2027-01", "2027-03"]) {
    const k = networkCoefficient([{ year: 2025, months, totals: row }, unfinished], month)!;
    assert.equal(k.year, 2025);
    assert.ok(Math.abs(k.value - 0.024011) < 1e-5);
  }
  assert.equal(networkCoefficient([unfinished], "2027-01"), null);
});

test("a new store is planned from the previous month and the coefficient", () => {
  const sales = new Map([["old", new Map([["2025-01", 90], ["2026-11", 90]])], ["ramp", new Map([["2025-12", 1], ["2026-11", 300]])], ["fresh", new Map([["2026-10", 1], ["2026-11", 1]])], ["young", new Map([["2026-11", 500]])]]);
  const base = { month: "2027-01", sales, windowMonths: planWindow("2027-01", "2026-11"), coefficient: 0.1, dailyFrom: "2026-11" };
  const running = newStorePlans({ ...base, daily: new Map([["old", daysOf("2026-12", 1, 21, 5)], ["ramp", daysOf("2026-12", 1, 21, 10)], ["fresh", daysOf("2026-12", 1, 21, 2)], ["late", daysOf("2026-12", 12, 21, 3)], ["just", daysOf("2026-12", 19, 21, 3)], ["young", daysOf("2026-12", 1, 21, 9)]]) });
  const plan = (map: typeof running, key: string) => { const p = map.get(key); return p?.plan === null || !p ? null : Math.round(p.plan * 100) / 100; };
  assert.equal(running.has("old"), false);
  assert.equal(plan(running, "ramp"), 341); // 10 a day × 31 × 1.1
  assert.equal(plan(running, "fresh"), 68.2);
  // Less than three months of work: November and December openings are planned by hand in January, not in February.
  for (const key of ["young", "late", "just"]) assert.deepEqual([running.get(key)!.plan, (running.get(key) as { young: boolean }).young], [null, true]);
  const february = newStorePlans({ ...base, month: "2027-02", daily: new Map([["young", daysOf("2026-12", 1, 21, 10)]]) });
  assert.equal(plan(february, "young"), 375.1); // 310 × 1.1²
  // December has just begun: November is the base, two steps before January.
  const early = newStorePlans({ ...base, daily: new Map([["ramp", [...daysOf("2026-11", 1, 30, 10), ...daysOf("2026-12", 1, 3, 1)]]]) });
  assert.equal(plan(early, "ramp"), 363);
  const finished = newStorePlans({ ...base, month: "2026-12", daily: new Map([["ramp", daysOf("2026-11", 1, 30, 10)]]) }).get("ramp")!;
  assert.ok(finished.plan !== null && !finished.projected && Math.abs(finished.plan - 330) < 1e-9);
});

test("the store plan splits into the call center and the points on every day", () => {
  // Thirty days of 10; orders of the base month fell 50% / 30% / 20% into the ten-day periods.
  const days = Array.from({ length: 30 }, (_, i) => ({ day: i + 1, date: `2026-11-${String(i + 1).padStart(2, "0")}`, plan: 10, actual: i < 2 ? 12 : null }));
  const orders = [["2025-11-01", 50], ["2025-11-15", 30], ["2025-11-30", 20], ["2026-11-01", 5]].map(([day, amount]) => ({ store: "a", day: day as string, amount: amount as number }));
  const store = (key: string, isNew: boolean) => ({ key, name: key, isNew, plan: 300, baseSales: 250, days });
  const split = splitReport({ stores: [store("a", false), store("new", true), store("none", false)], callPlans: new Map([["a", 100], ["new", 250]]), orders, baseMonths: ["2025-11", "2024-11"], baseMonth: "2025-11" });
  const near = (values: number[], expected: number[]) => values.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < 1e-9, `${v} is not ${expected[i]}`));
  const [a, fresh, none] = split.stores as [typeof split.stores[number], typeof split.stores[number], typeof split.stores[number]];
  assert.deepEqual([split.shareMonths, a.sharesFrom], [["2025-11"], "own"]);
  near(a.calls.periods, [50, 30, 20]); near(a.points.periods, [50, 70, 80]);
  near([a.calls.plan, a.points.plan, a.calls.base!, a.points.base!], [100, 200, 100, 150]);
  near([a.calls.planToDate!, a.calls.actual!, a.points.planToDate!, a.points.actual!], [10, 5, 10, 19]);
  // 50% of 250 is more than the store plans for ten days: the shares of the store plan are used.
  assert.equal(fresh.sharesFrom, "store"); near(fresh.calls.periods, [250 / 3, 250 / 3, 250 / 3]);
  near([none.calls.plan, none.points.plan, none.points.actual!], [0, 300, 24]);
  for (const s of split.stores) near(s.calls.days.map((d, i) => d.plan + s.points.days[i]!.plan), days.map((d) => d.plan));
});
