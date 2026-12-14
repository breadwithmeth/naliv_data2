import assert from "node:assert/strict";
import { test } from "node:test";
import type { TurnoverPreviewRow } from "../src/api";
import { categoryPreviewTotals, idleShare, previewExcessStockTotal, previewIdleTotals, previewMoneyTotals } from "../../api/src/services/turnover-scope-totals";

function item(changes: Partial<TurnoverPreviewRow> = {}): TurnoverPreviewRow {
  return {
    key: "row", name: "Товар", sku: "sku", article: null, storeKey: "store", storeName: "Магазин", categoryName: "Категория",
    unit: "шт.", rootGroupKey: "root", rootGroupName: "Группа", noSalesHistory: false, openingQty: 1, closingQty: 1, averageQty: 1,
    openingCost: 10, closingCost: 10, averageCost: 10, periodSales: { quantity: 1, cost: 1, revenue: 1, averageDailyQty: 1, averageDailyCost: 1 },
    turnoverQty: 1, turnoverQtyDays: 1, turnoverCost: 1, turnoverCostDays: 1, purchaseQty: 0, purchaseCost: 0, daily: [], stockDays: 1, risks: [], primaryAction: null,
    ...changes
  };
}

test("ТБД is idle positions divided by one hundredth of all positions", () => {
  assert.equal(idleShare(7, 32), 21.875);
  assert.equal(idleShare(0, 5), 0);
  assert.equal(idleShare(3, 3), 100);
  assert.equal(idleShare(0, 0), null);
});

test("idle totals count only the requested range and never sum different units together", () => {
  const rows = [
    item({ key: "outside", idleStock: true, closingQty: 99 }),
    item({ key: "moved" }),
    item({ key: "pieces-1", idleStock: true, closingQty: 2, closingCost: 20 }),
    item({ key: "pieces-2", idleStock: true, closingQty: 0.5, closingCost: 5 }),
    item({ key: "kilograms", idleStock: true, unit: "кг", closingQty: 1.25, closingCost: 100,
      daily: [{ date: "2026-11-01", unit: "кг", unitKey: "unit-kg", quantity: 1, stockCost: 1, salesQty: 0, salesCost: 0, revenue: 0, weight: 1 }] }),
    item({ key: "last" })
  ];
  const totals = previewIdleTotals(rows, 1, 5);
  assert.deepEqual([totals.skus, totals.idle, totals.share], [4, 3, 75]);
  assert.deepEqual(totals.byUnit.map(({ unit, quantity }) => [unit, quantity]), [["кг", 1.25], ["шт", 2.5]]);
  assert.equal(totals.stockCost, 125);
  assert.equal(totals.partialStockCost, false);
});

test("an unknown stock value or unit is reported as unknown, not as zero", () => {
  const rows = [
    item({ key: "priced", idleStock: true, closingCost: 40 }),
    item({ key: "unpriced", idleStock: true, closingCost: null }),
    item({ key: "no-unit", idleStock: true, unit: "", closingQty: 3, closingCost: null })
  ];
  const totals = previewIdleTotals(rows, 0, rows.length);
  assert.equal(totals.idle, 3);
  assert.equal(totals.stockCost, 40);
  assert.equal(totals.partialStockCost, true);
  assert.equal(totals.unknownUnit, 1);
  // The priced and the unpriced rows share one unit, so both quantities are known; the no-unit row joins none.
  assert.deepEqual(totals.byUnit.map(({ quantity }) => quantity), [2]);

  const unpriced = previewIdleTotals([item({ idleStock: true, closingCost: null })], 0, 1);
  assert.equal(unpriced.stockCost, null);
  assert.equal(unpriced.partialStockCost, false);

  const none = previewIdleTotals([item(), item()], 0, 2);
  assert.deepEqual([none.idle, none.share, none.stockCost, none.byUnit], [0, 0, null, []]);
});

test("idle value keeps kopecks when a priced balance exceeds the numeric wire precision", () => {
  const first = item({ idleStock: true, closingQty: 0.1, closingCost: 9007199254740992,
    exact: { closingCost: "9007199254740992.01" }, closingCostEstimated: true });
  const second = item({ idleStock: true, closingQty: 0.2, closingCost: 0.01 });
  const total = previewIdleTotals([first, second], 0, 2);
  assert.equal(total.exact?.stockCost, "9007199254740992.02");
  assert.equal(total.stockCostEstimated, true);
  assert.equal(total.byUnit[0].quantity, 0.3);
});

test("partial money totals don't discard an exact authoritative sales quantity", () => {
  const known = item({ periodSales: { ...item().periodSales, cost: 9007199254740992, exact: { cost: "9007199254740993.02" } } });
  const missing = item({ periodSales: { ...item().periodSales, cost: null } });
  const complete = { averageCost: 10, periodSales: { quantity: 9007199254740992, exact: { quantity: "9007199254740993" }, cost: null },
    turnoverCost: null, turnoverCostDays: null };
  const subtotal = previewMoneyTotals([known, missing], 0, 2, ["2025-05-01"], complete);
  assert.equal(subtotal.partialSalesCost, true);
  assert.equal(subtotal.turnoverCost, null);
  assert.deepEqual(subtotal.periodSales.exact, { quantity: "9007199254740993", cost: "9007199254740993.02" });
});

test("category coefficients stay below the threshold when exact numerators round up as numbers", () => {
  const date = "2025-05-01";
  const row = item({
    periodSales: { ...item().periodSales, quantity: 2e16, cost: 2e16, exact: { quantity: "19999999999999998", cost: "19999999999999998" } },
    daily: [{ date, unit: "шт", unitKey: "pieces", quantity: 1e16, stockCost: 1e16, salesQty: 0, salesCost: 0, revenue: 0, weight: 1 }]
  });
  const { total, byUnit } = categoryPreviewTotals([row], 0, 1, [date]);
  assert.equal(byUnit[0].turnoverQty, 1.9999999999999998);
  assert.equal(total.turnoverCost, 1.9999999999999998);
});

test("category cost turnover divides scope sales by scope stock and retains zero sales", () => {
  const date = "2025-05-01";
  function priced(stockCost: number, cost: number) {
    return item({
      periodSales: { ...item().periodSales, cost },
      daily: [{ date, unit: "шт", quantity: 1, stockCost, salesQty: 0, salesCost: 0, revenue: 0, weight: 1 }]
    });
  }
  const rows = [priced(10, 5), priced(90, 20)];
  const { total } = categoryPreviewTotals(rows, 0, 2, [date]);
  assert.equal(total.turnoverCost, 0.25);
  assert.equal(total.turnoverCostDays, 4);
  for (const [stock, cost, coefficient] of [[10, 0, 0], [10, -1, null], [0, 1, null]] as const) {
    assert.equal(categoryPreviewTotals([priced(stock, cost)], 0, 1, [date]).total.turnoverCost, coefficient);
  }
});

test("scope sums exact product excesses without offsetting them against other products' sales", () => {
  const priced = (closingCost: number, cost: number) => item({ closingCost, periodSales: { ...item().periodSales, cost } });
  const first = item({ ...priced(9007199254740992, 1), exact: { closingCost: "9007199254740992.01" } });
  const rows = [priced(10, 0), first, priced(12, 30), priced(0.01, 0), item({ closingCost: null })];
  const complete = previewExcessStockTotal(rows, 1, 4, []);
  assert.equal(complete.value?.toFixed(), "9007199254740991.02");
  assert.equal(complete.partial, false);
  const partial = previewExcessStockTotal(rows, 1, 5, []);
  assert.equal(partial.value?.toFixed(), "9007199254740991.02");
  assert.equal(partial.partial, true);
  assert.deepEqual(previewExcessStockTotal(rows, 4, 5, []), { value: null, partial: false });
  assert.deepEqual(previewExcessStockTotal(rows, 0, 0, []), { value: null, partial: false });
  assert.equal(previewExcessStockTotal(rows, 2, 4, []).value?.toFixed(), "0.01");
});
