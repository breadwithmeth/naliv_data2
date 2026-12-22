import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, allocatePlan, compareDays, growthCoefficient, monthLength, monthShares, periodOf } from "../src/services/sales-plan/calc.js";
import { addressKey, groupStores } from "../src/services/sales-plan/stores.js";
import { buildGroupTree, type CatalogEntry } from "../src/services/sales-plan/tree.js";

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

test("growth coefficient needs a prior year", () => {
  assert.ok(Math.abs(growthCoefficient(110, 100).coefficient! - 0.1) < 1e-12);
  assert.equal(growthCoefficient(110, 0).coefficient, null);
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
