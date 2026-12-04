import assert from "node:assert/strict";
import test from "node:test";
import { turnoverStandardColumns, turnoverStandardDates, turnoverStandardValue } from "../src/services/turnover-presentation.js";
import { excessStockCost } from "../src/services/turnover-scope-totals.js";

const row = {
  daily: [20, 50, 40].map((quantity, index) => ({ date: `2026-09-${28 + index}`, unit: "шт", quantity, stockCost: quantity * 10, salesQty: 0, salesCost: 0, revenue: 0, weight: index === 1 ? 1 : 0.5 })),
  averageQty: 40, averageCost: 400,
  periodSales: { quantity: 100, cost: 1000, revenue: 1700, averageDailyQty: 50, averageDailyCost: 500 },
  turnoverQty: 2.5, turnoverQtyDays: 1.2, turnoverCost: 2.5, turnoverCostDays: 1.2
};

test("a single basis keeps dates chronological, halves only the endpoints and includes one of each summary metric", () => {
  const days = turnoverStandardDates("2026-09-28", "2026-10-01");
  assert.deepEqual(days, ["2026-09-28", "2026-09-29", "2026-09-30"]);
  const columns = turnoverStandardColumns(days);
  assert.deepEqual(columns.slice(0, 5).map(column => column.kind === "day" ? [column.date, column.half] : null), [
    ["2026-09-28", false], ["2026-09-28", true], ["2026-09-29", false], ["2026-09-30", true], ["2026-09-30", false]
  ]);
  assert.deepEqual(columns.slice(5).map(column => column.kind), ["weighted", "average", "coefficient", "periodDays", "sales", "turnoverDays"]);
  assert.deepEqual(columns.map(column => turnoverStandardValue(row, column, "quantity", 3)),
    [20, 10, 50, 20, 40, 80, 40, 2.5, 3, 100, 1.2]);
  assert.deepEqual(columns.map(column => turnoverStandardValue(row, column, "money", 3)),
    [200, 100, 500, 200, 400, 800, 400, 2.5, 3, 1000, 1.2]);
});

test("standard cells preserve zero and signed sales and never turn missing/nonfinite days into zero", () => {
  const columns = turnoverStandardColumns(turnoverStandardDates("2026-09-28", "2026-10-01"));
  const modified = { ...row, daily: [{ ...row.daily[0]!, quantity: 0 }, row.daily[1]!, { ...row.daily[2]!, quantity: null }],
    averageQty: null, turnoverQty: null, turnoverQtyDays: null, periodSales: { ...row.periodSales, quantity: -5 } };
  assert.deepEqual(columns.map(column => turnoverStandardValue(modified, column, "quantity", 3)), [0, 0, 50, null, null, null, null, null, 3, -5, null]);
  assert.equal(turnoverStandardValue({ ...row, daily: [] }, columns[0]!, "quantity", 3), null);
  assert.equal(turnoverStandardValue({ ...row, daily: [{ ...row.daily[0]!, quantity: Infinity }] }, columns[0]!, "quantity", 3), null);
  assert.equal(turnoverStandardValue({ ...row, turnoverQty: NaN }, columns[7]!, "quantity", 3), null);
});

test("the weighted total is not the in-stock average multiplied by the full period", () => {
  const columns = turnoverStandardColumns(turnoverStandardDates("2026-09-28", "2026-10-01"));
  const sparse = { ...row, daily: row.daily.map((day, index) => ({
    ...day, quantity: [0, 20, -4][index]!, stockCost: [0, 200, -40][index]!
  })), averageQty: 20, averageCost: 200 };
  assert.equal(turnoverStandardValue(sparse, columns[5]!, "quantity", 3), 20);
  assert.equal(turnoverStandardValue(sparse, columns[5]!, "money", 3), 200);
});

test("product excess subtracts only complete nonnegative sales and preserves exact amounts", () => {
  const dates = turnoverStandardDates("2026-09-28", "2026-10-01");
  const product = { closingCost: 120, periodSales: row.periodSales, daily: row.daily };
  const withSales = (cost: number | null) => ({ ...product, periodSales: { ...product.periodSales, cost } });
  const exact = {
    ...withSales(9007199254740992), closingCost: 9007199254740992, exact: { closingCost: "9007199254740992.03" },
    periodSales: { ...product.periodSales, cost: 9007199254740992, exact: { cost: "9007199254740992.01" } }
  };
  const partial = { ...withSales(null), daily: product.daily.map((day, index) => ({
    ...day, salesCost: index === 0 ? 20 : null
  })) };
  for (const [candidate, expected] of [
    [withSales(20), "100"], [withSales(130), "0"], [withSales(-25), "120"], [withSales(0), "120"],
    [{ ...withSales(25), closingCost: null }, null], [withSales(null), null], [partial, null], [exact, "0.02"]
  ] as const) {
    const { value } = excessStockCost(candidate, dates);
    assert.equal(value?.toFixed() ?? null, expected);
  }
});
