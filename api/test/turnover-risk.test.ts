import assert from "node:assert/strict";
import { test } from "node:test";
import { norms } from "./turnover-integration-fixture.js";
import { chronologicalAverage, evaluateTurnoverRisks, planTurnoverTransfers, salesChange, turnoverRatios } from "../src/services/turnover-domain.js";
import type { TurnoverRow } from "../src/services/turnover-types.js";

const riskInput = {
  closingQty: 10, closingCost: 100, stockDays: null, periodQuantity: 0,
  recentQuantity: 0, sales14Quantity: 0, dailyQuantity: 0,
  change: { pct: null, status: "no-base" as const },
  availabilityComplete: true, daysWithoutMovement: 65, noSalesHistory: false,
  stockAgeDays: 100, openOrderQty: 0, nextDeliveryDate: null,
  minimumStock: null, asOf: "2026-10-19"
};

// Removing the positive-stock gate would incorrectly freeze empty assortment rows.
test("zero stock never becomes stagnant solely because its last sale was old", () => {
  const result = evaluateTurnoverRisks({ ...riskInput, closingQty: 0, closingCost: 0 }, norms);
  assert.equal(result.risks.includes("stagnant"), false);
  assert.deepEqual(result.stagnantCost, { d30: 0, d60: 0, d90: 0 });
  assert.equal(result.recommendations.some((row) => row.code === "critical-stale"), false);
});

// Ignoring availability would turn lost availability into an asserted demand fall.
test("demand decline and purchase stop are withheld when stock availability is incomplete", () => {
  const result = evaluateTurnoverRisks({
    ...riskInput, stockDays: 80, recentQuantity: 14, sales14Quantity: 14,
    periodQuantity: 14, dailyQuantity: 1, daysWithoutMovement: 1,
    availabilityComplete: false, change: { pct: -50, status: "comparable" }
  }, norms);
  assert.equal(result.recommendations.some((row) => row.code === "demand-decline" || row.code === "stop-purchase"), false);
  assert.equal(result.recommendations.some((row) => row.code === "availability"), true);
});

// Dropping net in-transit quantities would recommend a duplicate purchase.
test("order recommendations subtract net open orders and retain unknown monetary norms", () => {
  const result = evaluateTurnoverRisks({
    ...riskInput, closingQty: 2, stockDays: 2, recentQuantity: 14,
    sales14Quantity: 14, periodQuantity: 14, dailyQuantity: 1,
    daysWithoutMovement: 1, openOrderQty: 7, minimumStock: 5,
    change: { pct: 0, status: "comparable" }
  }, norms);
  assert.equal(result.deficitQty, 28);
  assert.equal(result.recommendedOrderQty, 21);
  assert.equal(result.recommendations.some((row) => row.code === "lead-time-unknown"), true);
  assert.equal(result.recommendations.some((row) => row.code === "frozen-money"), false);
});

// No sales over the store's whole history is not proof a newly stocked SKU is old.
test("new assortment without lifetime sales is not declared sixty-day stagnant", () => {
  const result = evaluateTurnoverRisks({
    ...riskInput, noSalesHistory: true, daysWithoutMovement: null, stockAgeDays: 2
  }, norms);
  assert.equal(result.risks.includes("stagnant"), false);
  assert.equal(result.stagnantCost.d30, 0);
});

test("measured zero demand keeps a finite zero target and movable excess", () => {
  const result = evaluateTurnoverRisks({ ...riskInput }, norms);
  assert.equal(result.excessQty, 10);
  assert.equal(result.recommendedOrderQty, 0);
});

test("late transit raises a supply gap even when it removes the need for another order", () => {
  const result = evaluateTurnoverRisks({
    ...riskInput, closingQty: 2, stockDays: 2, periodQuantity: 14, recentQuantity: 14,
    sales14Quantity: 14, dailyQuantity: 1, daysWithoutMovement: 1, openOrderQty: 100,
    nextDeliveryDate: "2026-10-25", change: { pct: 0, status: "comparable" }
  }, norms);
  assert.equal(result.recommendedOrderQty, 0);
  assert.equal(result.recommendations.some((row) => row.code === "delivery-gap"), true);
});

test("a mapped stock minimum is a target floor rather than simultaneous excess and shortage", () => {
  const result = evaluateTurnoverRisks({
    ...riskInput, closingQty: 50, stockDays: 50, periodQuantity: 14, recentQuantity: 14,
    sales14Quantity: 14, dailyQuantity: 1, daysWithoutMovement: 1, minimumStock: 100,
    change: { pct: 0, status: "comparable" }
  }, norms);
  assert.equal(result.excessQty, 0);
  assert.equal(result.deficitQty, 50);
  assert.equal(result.recommendedOrderQty, 50);
  assert.equal(result.risks.includes("overstock"), false);
  assert.equal(result.risks.includes("deficit"), true);
});

test("long lead time increases the target even when the default thirty-day target is covered", () => {
  const result = evaluateTurnoverRisks({
    ...riskInput, closingQty: 40, stockDays: 40, periodQuantity: 14, recentQuantity: 14,
    sales14Quantity: 14, dailyQuantity: 1, daysWithoutMovement: 1,
    change: { pct: 0, status: "comparable" }
  }, { ...norms, leadTimeDays: 60 });
  assert.equal(result.recommendedOrderQty, 20);
  assert.equal(result.excessQty, 0);
});

test("a real minimum without observed demand does not manufacture a purchase", () => {
  const result = evaluateTurnoverRisks({ ...riskInput, closingQty: 50, minimumStock: 100, daysWithoutMovement: 1 }, norms);
  assert.equal(result.recommendedOrderQty, 0);
  assert.equal(result.recommendations.some((row) => row.code === "order"), false);
});

test("arithmetic extremes retain finite means without infinite financial metrics", () => {
  assert.equal(chronologicalAverage([Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE]), Number.MAX_VALUE);
  assert.deepEqual(turnoverRatios(Number.MAX_VALUE, Number.MIN_VALUE, 30), { coefficient: null, days: null });
  assert.deepEqual(salesChange(Number.MAX_VALUE, Number.MIN_VALUE), { pct: null, status: "missing" });
});

// Reusing a donor for every recipient would exceed actual movable stock.
test("transfers cap both ends and never cross stores or recorded units", () => {
  const row = (store: string, excess: number, deficit: number, unit = "шт"): TurnoverRow => ({
    sku: "item", name: "Item", storeKey: store, storeName: store, unit,
    closingQty: excess || 1, excessQty: excess, deficitQty: deficit,
    openOrderQty: 0, recommendedOrderQty: deficit
  } as TurnoverRow);
  const transfers = planTurnoverTransfers([
    row("a", 6, 0), row("b", 0, 4), row("c", 0, 5), row("a", 0, 9), row("d", 0, 9, "л")
  ]);
  assert.equal(transfers.reduce((sum, transfer) => sum + transfer.quantity, 0), 6);
  assert.equal(transfers.some((transfer) => transfer.fromStoreKey === transfer.toStoreKey), false);
  assert.equal(transfers.some((transfer) => transfer.toStoreKey === "d"), false);
  assert.ok(transfers.filter((transfer) => transfer.toStoreKey === "b").reduce((sum, transfer) => sum + transfer.quantity, 0) <= 4);
});
