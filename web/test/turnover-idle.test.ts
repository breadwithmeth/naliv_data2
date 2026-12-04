import assert from "node:assert/strict";
import { test } from "node:test";
import type { TurnoverPreviewRow } from "../src/api";
import { idleShare, previewIdleTotals } from "../src/turnover-preview-metrics";

function item(changes: Partial<TurnoverPreviewRow> = {}): TurnoverPreviewRow {
  return {
    key: "row", name: "Товар", sku: "sku", article: null, storeKey: "store", storeName: "Магазин", categoryName: "Категория",
    unit: "шт.", rootGroupKey: "root", rootGroupName: "Группа", noSalesHistory: false, openingQty: 1, closingQty: 1, averageQty: 1,
    openingCost: 10, closingCost: 10, averageCost: 10, periodSales: { quantity: 1, cost: 1, revenue: 1, averageDailyQty: 1, averageDailyCost: 1 },
    turnoverQty: 1, turnoverQtyDays: 1, turnoverCost: 1, turnoverCostDays: 1, daily: [], stockDays: 1, risks: [], primaryAction: null,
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
