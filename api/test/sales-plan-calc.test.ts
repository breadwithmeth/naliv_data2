import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, allocatePlan, compareDays, monthLength, monthShares, periodOf } from "../src/services/sales-plan/calc.js";
import { addressKey, groupStores } from "../src/services/sales-plan/stores.js";
import { lflYears, networkPlan, planWindow } from "../src/services/sales-plan/network.js";
import { buildGroupTree, type CatalogEntry } from "../src/services/sales-plan/tree.js";
import { checksYears } from "../src/services/sales-plan/checks.js";
import { hasGap, newStorePlans } from "../src/services/sales-plan/new-stores.js";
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
  const plan = purchasePlan(catalog as never, [{ key: "g", name: "Алкоголь", plan: 10140280.57855924 }], new Map([["a", 250], ["b", 8651]]), new Map([["a", { buy: 1008, retail: 1520 }]]), new Map([["a", 10]]));
  const item = plan.items.find((i) => i.key === "a")!;
  assert.ok(Math.abs(item.target - 284807.3412694989) < 1e-6);
  assert.deepEqual([item.units, item.sales, item.cost, item.profit, item.normative], [187, 284240, 188496, 95744, 10]);
  assert.equal(plan.groups[0]!.unpriced, 1);
  assert.equal(plan.sales, 284240);
  assert.equal(planUnits(140, 1000), 0.14); // below half a piece stays a fraction
  assert.equal(planUnits(500, 1000), 1);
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

const steady = (from: string, count: number, value: number, except: Record<string, number> = {}) =>
  new Map(Array.from({ length: count }, (_, i) => { const m = addMonths(from, i); return [m, except[m] ?? value] as const; }));

test("a new store is planned by its share of the last three months without data gaps", () => {
  const sales = new Map([
    ["old", steady("2025-01", 23, 90, { "2026-11": 10 })],
    ["ramp", new Map([["2025-12", 1], ["2026-01", 2], ["2026-08", 10], ["2026-09", 10], ["2026-10", 10], ["2026-11", 50]])]
  ]);
  assert.equal(hasGap(sales, ["old"], "2026-11"), true);
  assert.equal(hasGap(sales, ["old"], "2026-10"), false);
  const plans = newStorePlans({ sales, windowMonths: planWindow("2027-01", "2026-11"), lastComplete: "2026-11", target: 1000, daysInMonth: 31, recent: new Map() });
  assert.deepEqual([...plans.keys()], ["ramp"]);
  const plan = plans.get("ramp")!;
  assert.ok(plan.method === "share");
  assert.deepEqual(plan.months, ["2026-08", "2026-09", "2026-10"]);
  assert.ok(Math.abs(plan.plan - 100) < 1e-9);
});

test("a store with under three full months is planned by its daily pace, with too few days not at all", () => {
  const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ day: `2026-12-${String(from + i).padStart(2, "0")}`, revenue: 5 }));
  const sales = new Map([["old", steady("2025-01", 23, 90)], ["fresh", new Map([["2026-11", 1]])]]);
  const plans = newStorePlans({ sales, windowMonths: planWindow("2027-01", "2026-11"), lastComplete: "2026-11", target: 1000, daysInMonth: 31,
    recent: new Map([["old", days(8, 21)], ["fresh", days(8, 21)], ["just", days(19, 21)]]) });
  assert.deepEqual(plans.get("fresh"), { method: "pace", opened: "2026-11", days: 14, plan: 155 });
  assert.equal(plans.get("just")?.method, "none");
  assert.equal(plans.has("old"), false);
});
