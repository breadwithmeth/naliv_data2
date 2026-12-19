import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chronologicalAverage,
  isCompleteTurnoverDailyRow,
  isCompleteTurnoverRow,
  salesChange,
  sumNullable,
  turnoverRatios,
  turnoverSales
} from "../src/services/turnover-domain.js";
import { AtomicTurnoverCalendar } from "../src/services/turnover-history.js";
import type { TurnoverDailyRow, TurnoverPreviewRow } from "../src/services/turnover-types.js";

// These regressions catch doubled endpoint columns, invented gap balances,
// division by zero, and percentages against returns-only comparison bases.

test("retained SKU histories preserve source units, fractional returns, independent gaps and estimate provenance", () => {
  const dates = ["2026-11-01", "2026-11-02", "2026-11-03"];
  const calendar = new AtomicTurnoverCalendar(dates);
  const days: TurnoverDailyRow[] = [
    { date: dates[0]!, unit: "л", unitKey: "litre", quantity: 1 / 3, stockCost: null,
      salesQty: -0, salesCost: 0, revenue: 0, weight: 0.5 },
    { date: dates[1]!, unit: "л", unitKey: "litre", quantity: 1 / 3, stockCost: 3.125, stockCostEstimated: true,
      salesQty: -0.125, salesCost: -9007199254740992, salesCostEstimated: true, revenue: null, weight: 1,
      exact: { salesCost: "-9007199254740992.25" } },
    { date: dates[2]!, unit: "л", unitKey: "litre", quantity: null, stockCost: null,
      salesQty: 0, salesCost: null, revenue: 0, weight: 0.5 }
  ];
  const sourceDays = days.map(day => ({ ...day }));
  const row = { daily: sourceDays };
  calendar.retain(row, sourceDays);
  sourceDays.length = 0; // The input packet can be released before this SKU is read.
  const secondDays = days.map(day => ({ ...day, unit: "шт", unitKey: "piece" }));
  const second = { daily: secondDays };
  calendar.retain(second, secondDays);
  assert.deepEqual(row.daily, days);
  assert.deepEqual(second.daily, secondDays);
  assert.deepEqual(row.daily, days, "reading another SKU must not overwrite this history");
  assert.deepEqual(JSON.parse(JSON.stringify(row)), JSON.parse(JSON.stringify({ daily: days })));
});

test("chronological average uses only positive closing balances and preserves half-weight endpoints", () => {
  assert.equal(chronologicalAverage([10, 30, 50]), 30);
  assert.equal(chronologicalAverage([0, 20, 20, 0]), 20);
  assert.equal(chronologicalAverage([10, 20, 0, -2]), 25 / 1.5);
  assert.equal(chronologicalAverage([0, 0, 30]), 30);
  assert.equal(chronologicalAverage([-3, 0]), 0);
  assert.equal(chronologicalAverage([0, 0]), 0);
  assert.equal(chronologicalAverage([12]), 12);
  assert.equal(chronologicalAverage([10, null, 50]), null);
  assert.equal(chronologicalAverage([]), null);
});

test("example workbook daily values follow the specification rather than duplicated endpoint SUM cells", () => {
  assert.equal(chronologicalAverage([
    91.5, 183, 150, 150, 150, 150, 150, 150, 150, 150,
    146, 143, 143, 143, 143, 143, 143, 143, 143, 143,
    84, 84, 84, 84, 84, 84, 84, 84, 84, 42
  ]), 125.47413793103448);
  assert.equal(chronologicalAverage([
    10, 20, 18, 18, 18, 18, 18, 16, 16, 16,
    15, 15, 15, 15, 15, 15, 15, 15, 13, 13,
    14, 14, 14, 14, 14, 14, 14, 14, 14, 7
  ]), 15.120689655172415);
  assert.equal(chronologicalAverage([
    15970.5, 14196, 14196, 12421.5, 23068.5, 18336.5, 18336.5, 14787.5, 14787.5, 11238.5,
    4732, 28392, 21885.5, 10055.5, 7689.5, 18336.5, 14787.5, 11830, 20111, 18928,
    18928, 17745, 28983.5, 21294, 18928, 17153.5, 8281, 1774.5, 591.5, 24251.5
  ]), 15582.965517241379);
});

test("turnover uses quantity or cost rather than revenue and never emits undefined ratios", () => {
  assert.deepEqual(turnoverRatios(12, 125.47413793103448, 30), {
    coefficient: 0.09563723806252147, days: 313.6853448275862
  });
  assert.deepEqual(turnoverRatios(0, 50, 30), { coefficient: 0, days: null });
  assert.deepEqual(turnoverRatios(10, 0, 30), { coefficient: null, days: null });
  assert.deepEqual(turnoverRatios(null, 10, 30), { coefficient: null, days: null });
  assert.deepEqual(turnoverRatios(-2, 10, 30), { coefficient: null, days: null });
});

test("sales changes distinguish new demand, absent baseline, and missing data", () => {
  assert.deepEqual(salesChange(12, 10), { pct: 20, status: "comparable" });
  assert.deepEqual(salesChange(0, 10), { pct: -100, status: "comparable" });
  assert.deepEqual(salesChange(5, 0), { pct: null, status: "new" });
  assert.deepEqual(salesChange(0, 0), { pct: null, status: "no-base" });
  assert.deepEqual(salesChange(5, -1), { pct: null, status: "no-base" });
  assert.deepEqual(salesChange(null, 10), { pct: null, status: "missing" });
});

test("nullable totals never discard an unknown or non-finite contributing value", () => {
  assert.equal(sumNullable([10, null, 30]), null);
  assert.equal(sumNullable([10, Number.NaN]), null);
  assert.equal(sumNullable([10, Number.POSITIVE_INFINITY]), null);
  assert.equal(sumNullable([Number.MAX_VALUE, Number.MAX_VALUE]), null);
  assert.equal(sumNullable([10, -3, 0]), 7);
});

test("period sales preserve independent unknown money and use the chronological denominator", () => {
  assert.deepEqual(turnoverSales(100, null, 1800, 2), {
    quantity: 100, cost: null, revenue: 1800, averageDailyQty: 50, averageDailyCost: null
  });
  assert.deepEqual(turnoverSales(null, 1000, 1800, 2), {
    quantity: null, cost: 1000, revenue: 1800, averageDailyQty: null, averageDailyCost: 500
  });
  assert.deepEqual(turnoverSales(3, 30, 45, 0), {
    quantity: 3, cost: 30, revenue: 45, averageDailyQty: 3, averageDailyCost: 30
  });
});

test("calculation completeness is mode-aware, ignores optional identities and accepts finite zero and signed values", () => {
  const row = {
    unit: "л", openingQty: 0, closingQty: -2, averageQty: 10,
    openingCost: 0, closingCost: -20, averageCost: 100,
    periodSales: { quantity: 5, cost: 50, revenue: -2, averageDailyQty: 2.5, averageDailyCost: 25 },
    turnoverQty: 0.5, turnoverQtyDays: 6, turnoverCost: 0.5, turnoverCostDays: 6
  } satisfies Pick<TurnoverPreviewRow, "unit" | "openingQty" | "closingQty" | "averageQty" |
    "openingCost" | "closingCost" | "averageCost" | "periodSales" | "turnoverQty" | "turnoverQtyDays" |
    "turnoverCost" | "turnoverCostDays">;
  assert.equal(isCompleteTurnoverRow(row, "both"), true);
  for (const field of ["openingQty", "closingQty", "averageQty", "turnoverQty", "turnoverQtyDays"] as const) {
    assert.equal(isCompleteTurnoverRow({ ...row, [field]: null }, "quantity"), false, field);
    assert.equal(isCompleteTurnoverRow({ ...row, [field]: null }, "money"), true, field);
  }
  for (const field of ["openingCost", "closingCost", "averageCost", "turnoverCost", "turnoverCostDays"] as const) {
    assert.equal(isCompleteTurnoverRow({ ...row, [field]: null }, "money"), false, field);
    assert.equal(isCompleteTurnoverRow({ ...row, [field]: null }, "quantity"), true, field);
  }
  for (const field of ["quantity", "averageDailyQty"] as const) {
    assert.equal(isCompleteTurnoverRow({ ...row, periodSales: { ...row.periodSales, [field]: null } }, "quantity"), false, field);
  }
  for (const field of ["cost", "revenue", "averageDailyCost"] as const) {
    assert.equal(isCompleteTurnoverRow({ ...row, periodSales: { ...row.periodSales, [field]: null } }, "money"), false, field);
  }
  for (const invalid of [null, NaN, Infinity, -Infinity]) {
    assert.equal(isCompleteTurnoverRow({ ...row, openingQty: invalid }, "quantity"), false);
    assert.equal(isCompleteTurnoverRow({ ...row, openingQty: invalid }, "money"), true);
    assert.equal(isCompleteTurnoverRow({ ...row, averageCost: invalid }, "money"), false);
    assert.equal(isCompleteTurnoverRow({ ...row, averageCost: invalid }, "quantity"), true);
    assert.equal(isCompleteTurnoverRow({ ...row, periodSales: { ...row.periodSales, revenue: invalid } }, "both"), false);
  }
  for (const unit of ["", "Единица не указана (SKU missing)", "n/a"]) {
    assert.equal(isCompleteTurnoverRow({ ...row, unit }, "quantity"), false);
    assert.equal(isCompleteTurnoverRow({ ...row, unit }, "money"), true);
  }
  assert.equal(isCompleteTurnoverRow({ ...row, turnoverQty: 0, turnoverQtyDays: null }, "quantity"), false);
  assert.equal(isCompleteTurnoverRow({ ...row, periodSales: { ...row.periodSales, quantity: -3 } }, "quantity"), true,
    "the classifier must not add a positive-sales rule; existing ratios decide calculability");
  const daily = { date: "2026-11-01", unit: "л", quantity: 0, stockCost: 0, salesQty: -2, salesCost: -20, revenue: -30, weight: 0.5 };
  assert.equal(isCompleteTurnoverDailyRow(daily, "both"), true);
  assert.equal(isCompleteTurnoverDailyRow({ ...daily, salesCost: null }, "quantity"), true);
  assert.equal(isCompleteTurnoverDailyRow({ ...daily, salesCost: null }, "money"), false);
});
