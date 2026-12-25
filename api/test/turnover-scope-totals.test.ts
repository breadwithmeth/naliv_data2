import assert from "node:assert/strict";
import test from "node:test";
import { D } from "../src/services/turnover-decimal.js";
import {
  idleWindowTotals, idleWindowVerdict, previousCalendarWindows, profitabilityPercent, profitabilityTotal,
  purchaseTotals, revenueTotal, rowProfitabilityPercent
} from "../src/services/turnover-scope-totals.js";

type Cell = number | null;
const sales = (revenue: Cell) => ({ quantity: 1, cost: 1, revenue, averageDailyQty: 1, averageDailyCost: 1 });
const product = (over: { unit?: string; qty?: Cell; cost?: Cell; sales?: Cell; exact?: Record<string, string>; daily?: never[] } = {}) => ({
  unit: over.unit ?? "л", daily: over.daily ?? [], purchaseQty: over.qty === undefined ? 1 : over.qty,
  purchaseCost: over.cost === undefined ? 100 : over.cost, periodSales: sales(over.sales === undefined ? 150 : over.sales),
  ...(over.exact ? { exact: over.exact } : {})
});
const dec = (value: string) => new D(value);
const profitability = (rows: ReturnType<typeof product>[], start = 0, end = rows.length) =>
  profitabilityTotal(revenueTotal(rows, start, end), purchaseTotals(rows, start, end));

test("profitability is (retail − purchase) / purchase × 100: negative values are valid, no or unknown purchase is blank", () => {
  assert.equal(profitabilityPercent(dec("150"), dec("100"))?.toFixed(), "50");
  assert.equal(profitabilityPercent(dec("80"), dec("100"))?.toFixed(), "-20", "a loss is a valid negative result");
  assert.equal(profitabilityPercent(dec("0"), dec("100"))?.toFixed(), "-100");
  assert.equal(profitabilityPercent(dec("100"), dec("0")), null, "zero purchase has no base");
  assert.equal(profitabilityPercent(dec("100"), dec("-5")), null);
  assert.equal(profitabilityPercent(null, dec("100")), null);
  assert.equal(profitabilityPercent(dec("100"), null), null);
  assert.equal(profitabilityPercent(dec("1"), dec("3"))?.toFixed(2), "-66.67");
});

test("a row's profitability needs a known retail amount and a purchase, not the sales cost", () => {
  assert.equal(rowProfitabilityPercent(product())?.toFixed(), "50");
  assert.equal(rowProfitabilityPercent(product({ cost: 0 })), null);
  assert.equal(rowProfitabilityPercent(product({ cost: null })), null);
  assert.equal(rowProfitabilityPercent(product({ sales: null })), null, "unknown retail amount");
  const noSalesCost = product();
  assert.equal(rowProfitabilityPercent({ ...noSalesCost, periodSales: { ...noSalesCost.periodSales, cost: null } as never })?.toFixed(), "50");
});

test("a retail total keeps the known part and never turns an unknown amount into zero", () => {
  const rows = [product({ sales: 100 }), product({ sales: null }), product({ sales: -30 })];
  const summary = ({ value, partial }: ReturnType<typeof revenueTotal>) => [value?.toFixed() ?? null, partial];
  assert.deepEqual(summary(revenueTotal(rows, 0, 3)), ["70", true]);
  assert.deepEqual(summary(revenueTotal(rows, 2, 3)), ["-30", false]);
  assert.deepEqual(summary(revenueTotal(rows, 1, 2)), [null, false]);
});

test("purchase totals add known amounts, flag unknown positions and never turn them into zero", () => {
  const known = purchaseTotals([product({ cost: 0, qty: 0 }), product({ cost: 40.5, qty: 3 })], 0, 2);
  assert.equal(known.cost?.toFixed(), "40.5");
  assert.equal(known.partial, false);
  assert.equal(known.byUnit.get("л")?.quantity?.toFixed(), "3");

  const partial = purchaseTotals([product({ cost: 40, qty: 3 }), product({ cost: null, qty: null })], 0, 2);
  assert.equal(partial.cost?.toFixed(), "40");
  assert.equal(partial.partial, true);
  assert.deepEqual([partial.byUnit.get("л")?.quantity?.toFixed(), partial.byUnit.get("л")?.partial], ["3", true]);

  const unknown = purchaseTotals([product({ cost: null, qty: null })], 0, 1);
  assert.equal(unknown.cost, null);
  assert.equal(unknown.partial, false, "nothing is known, so the sum is unknown rather than partial");
  assert.equal(unknown.byUnit.get("л")?.quantity, null);

  const empty = purchaseTotals([], 0, 0);
  assert.equal(empty.cost, null);
  assert.equal(empty.byUnit.size, 0);
});

test("purchase quantity is kept per unit; pieces merge, unknown units add cost only; ranges select the scope", () => {
  const rows = [
    product({ unit: "л", qty: 2, cost: 10 }), product({ unit: "шт", qty: 5, cost: 20 }), product({ unit: "шт.", qty: 7, cost: 30 }),
    product({ unit: "", qty: 100, cost: 1 }), product({ unit: "кг", qty: 9, cost: 1000 })
  ];
  const totals = purchaseTotals(rows, 0, 4);
  assert.equal(totals.cost?.toFixed(), "61");
  assert.deepEqual([...totals.byUnit].map(([key, value]) => [key, value.unit, value.quantity?.toFixed()]),
    [["л", "л", "2"], ["unit:pieces", "шт", "12"]]);
  assert.equal(totals.unknownUnit, 1, "an unconfirmed unit counts toward the cost but to no quantity");
  assert.equal(purchaseTotals(rows, 4, 5).cost?.toFixed(), "1000");
});

test("purchase totals keep digits a JSON number would lose", () => {
  const big = product({ cost: 9007199254740992, exact: { purchaseCost: "9007199254740992.01" } });
  const totals = purchaseTotals([big, product({ cost: 1 })], 0, 2);
  assert.equal(totals.cost?.toFixed(), "9007199254740993.01");
  assert.equal(totals.exact?.cost, "9007199254740993.01");
});

test("total profitability divides summed amounts instead of averaging row percentages", () => {
  const rows = [product({ sales: 100, cost: 60 }), product({ sales: 50, cost: 40 })];
  // Row percentages are 66.67 and 25; their mean (45.83) is not the answer.
  const total = profitability(rows);
  assert.equal(total.status, "ok");
  assert.equal(total.value?.toFixed(), "50");

  const loss = profitability([product({ sales: 30, cost: 60 }), product({ sales: 10, cost: 40 })]);
  assert.equal(loss.value?.toFixed(), "-60");
});

test("total profitability is partial when any product is unknown and blank without a positive purchase total", () => {
  assert.equal(profitability([product(), product({ cost: null })]).status, "partial");
  assert.equal(profitability([product(), product({ sales: null })]).status, "partial");
  assert.equal(profitability([]).status, "partial", "an empty scope proves nothing");
  const noPurchases = profitability([product({ cost: 0 }), product({ cost: 0 })]);
  assert.deepEqual([noPurchases.status, noPurchases.value], ["blank", null]);
  assert.equal(profitability([product({ cost: 0 }), product({ cost: 50 })], 1, 2).status, "ok", "only the requested range is reduced");
});

test("prior-window idle share needs every position proven; one unknown makes the scope unproven", () => {
  const rows = [{ idlePrevMonth: true, idlePrevQuarter: null }, { idlePrevMonth: false, idlePrevQuarter: false },
    { idlePrevMonth: true, idlePrevQuarter: true }, { idlePrevMonth: false }];
  assert.deepEqual(idleWindowTotals(rows, 0, 3, "month"), { idle: 2, skus: 3, share: 200 / 3, certified: true });
  assert.deepEqual(idleWindowTotals(rows, 0, 3, "quarter"), { idle: 1, skus: 3, share: null, certified: false });
  assert.equal(idleWindowTotals(rows, 3, 4, "quarter").certified, false, "an absent flag is not false");
  assert.deepEqual(idleWindowTotals(rows, 1, 2, "month"), { idle: 0, skus: 1, share: 0, certified: true });
  assert.deepEqual(idleWindowTotals(rows, 2, 2, "month"), { idle: 0, skus: 0, share: null, certified: false });
});

test("previous calendar windows are relative to the report start and cross year boundaries", () => {
  assert.deepEqual(previousCalendarWindows("2026-12-10"), {
    month: { from: "2026-11-01", to: "2026-12-01" }, quarter: { from: "2026-07-01", to: "2026-10-01" }
  });
  assert.deepEqual(previousCalendarWindows("2026-01-15"), {
    month: { from: "2025-12-01", to: "2026-01-01" }, quarter: { from: "2025-10-01", to: "2026-01-01" }
  });
  assert.deepEqual(previousCalendarWindows("2026-04-01"), {
    month: { from: "2026-03-01", to: "2026-04-01" }, quarter: { from: "2026-01-01", to: "2026-04-01" }
  });
});

test("a prior-window idle verdict is proven only by a certified window with a known closing quantity", () => {
  const proof = { certified: true, snapshot: true, closing: dec("2"), active: false, unreportedDays: false };
  assert.equal(idleWindowVerdict(proof), true);
  assert.equal(idleWindowVerdict({ ...proof, closing: dec("0") }), false);
  assert.equal(idleWindowVerdict({ ...proof, closing: dec("-1") }), false);
  assert.equal(idleWindowVerdict({ ...proof, active: true }), false, "recorded activity disproves idle even without a closing quantity");
  assert.equal(idleWindowVerdict({ ...proof, active: true, closing: null }), false);
  assert.equal(idleWindowVerdict({ ...proof, closing: null }), null);
  assert.equal(idleWindowVerdict({ ...proof, snapshot: false }), null);
  assert.equal(idleWindowVerdict({ ...proof, unreportedDays: true }), null);
  assert.equal(idleWindowVerdict({ ...proof, certified: false, active: true }), null);
});
