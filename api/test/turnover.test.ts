import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import {
  chronologicalAverage, completeTurnoverReport, isCompleteTurnoverDailyRow, isCompleteTurnoverRow,
  salesChange, sumNullable, turnoverRatios, turnoverSales
} from "../src/services/turnover-domain.js";
import { AtomicTurnoverCalendar } from "../src/services/turnover-history.js";
import type { TurnoverDailyRow, TurnoverPreviewRow } from "../src/services/turnover-types.js";
import { verifiedTurnoverPriceSources } from "./turnover-price-source-fixture.js";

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

test("default turnover population is filtered before daily, grouping and totals, with a distinct normalized opt-in cache identity", async (t) => {
  process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:1/test";
  process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
  process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
  process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
  process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
  process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
  // This test exercises the module-loading boundary: configuration must exist
  // before Prisma/config singletons are loaded, and all SQL is replaced below.
  const { prisma } = await import("../src/prisma.js");
  const { getTurnoverPreview, getTurnoverReport, turnoverQuerySchema } = await import("../src/services/turnover.js");
  const { deliverTurnover } = await import("../src/services/turnover-delivery.js");
  const request = { from: "2026-11-01", to: "2026-11-04", mode: "both" as const };
  assert.equal(turnoverQuerySchema.parse(request).sort, "turnover");
  assert.equal(turnoverQuerySchema.parse({ ...request, sort: "name" }).sort, "name");
  assert.equal(turnoverQuerySchema.parse({ ...request, profile: "sample", sort: "stock-cost" }).sort, "name");
  assert.equal(turnoverQuerySchema.parse(request).includeIncomplete, false);
  assert.equal(turnoverQuerySchema.parse({ ...request, includeIncomplete: "false" }).includeIncomplete, false);
  assert.equal(turnoverQuerySchema.parse({ ...request, includeIncomplete: "true" }).includeIncomplete, true);
  assert.equal(turnoverQuerySchema.parse({ ...request, includeIncomplete: true }).includeIncomplete, true);
  assert.equal(turnoverQuerySchema.safeParse({ ...request, includeIncomplete: "yes" }).success, false);
  assert.notEqual(JSON.stringify(turnoverQuerySchema.parse(request)),
    JSON.stringify(turnoverQuerySchema.parse({ ...request, includeIncomplete: true })));
  const dates = ["2026-11-01", "2026-11-02", "2026-11-03"];
  let unavailableOpening = false;
  let unknownUnit = false;
  let mixedUnits = false;
  let duplicateLitres = false;
  let alternatePrice: number | null = null;
  let pieceLabel = "шт";
  let firstItemName = "complete";
  let blockFirstItemByParent = false;
  let purchaseFacts: [string, string, string | null, string | null][] = [];
  let windowPackets: unknown[] | undefined;
  type StockPacket = [string, string, string | null, [string, string | null][]];
  type SalesPacket = [string, string, string | null, [string, string | null, string | null, boolean, boolean][]];
  const source = () => ({
    items: [
      ...["complete", "missing-cost", "zero-sales", "returns"].map(key => ({
        key, name: key === "complete" ? firstItemName : key, parent: blockFirstItemByParent && key === "complete" ? "bar-child" : null,
        folder: false, article: null, code: null, group: "group", brand: null,
        unit: unknownUnit ? null : mixedUnits && key === "missing-cost" ? "piece" : "litre", minimums: {}
      })),
      ...(blockFirstItemByParent ? [
        { key: "bar", name: "Бар", parent: null }, { key: "bar-child", name: "Холодные напитки", parent: "bar" }
      ].map(folder => ({ ...folder, folder: true, article: null, code: null, group: null, brand: null, unit: null, minimums: {} })) : [])
    ],
    stores: [{ key: "s", name: "Shop" }], warehouses: [], brands: [], groups: [{ key: "group", name: "Group" }],
    units: [{ key: "litre", name: "л" }, { key: "piece", name: pieceLabel }, { key: "fd33bbe6-8cd3-11e8-840d-3085a9455e10", name: "шт" },
      ...(duplicateLitres ? [{ key: "other-litre", name: "л" }] : [])],
    snapshots: unavailableOpening ? dates.slice(1).concat("2026-11-04") : [...dates, "2026-11-04"],
    stock: ["complete", "missing-cost", "zero-sales", "returns"].map((sku): StockPacket =>
      ["s", sku, "", [...dates, "2026-11-04"].map(date => [date, "10"])]),
    sales: ["complete", "missing-cost", "zero-sales", "returns"].map((sku): SalesPacket => ["s", sku, "", dates.map(date =>
      [`${date}T12:00:00.000000`, sku === "zero-sales" ? "0" : sku === "returns" ? "-1" : "2",
        sku === "zero-sales" ? "0" : sku === "returns" ? "-15" : "30", sku !== "returns" && sku !== "zero-sales", sku !== "zero-sales"])]),
    costs: ["complete", "zero-sales", "returns"].map(sku => [0, "s", sku, "", "2026-10-01T00:00:00", 10]),
    orders: [], receipts: [], purchases: purchaseFacts, idleStockActivity: [], lastSales: [], firstStock: [], salesDays: dates.map(date => ["s", date]),
    receiptDays: [], barcodes: [], bounds: { firstStock: dates[0], lastStock: "2026-11-04", firstSales: dates[0], lastSales: dates[2] }
  });
  const originalQuery = prisma.$queryRaw;
  const originalTransaction = prisma.$transaction;
  prisma.$transaction = (async (run: (client: typeof prisma) => Promise<unknown>) => run(prisma)) as typeof originalTransaction;
  const originalUnsafeQuery = prisma.$queryRawUnsafe;
  prisma.$queryRawUnsafe = (async () => []) as typeof prisma.$queryRawUnsafe;
  let directoryRead = 0;
  let extraSkus: string[] = [];
  let previousFactRead = true;
  const pageSizes: number[] = [];
  let transferScenario = false;
  let valuationScenario: "timestamp" | "physical" | "unknown" | "offsets" | "wide" | "overflow" | undefined;
  prisma.$queryRaw = (async (query: TemplateStringsArray | { sql: string; values: unknown[] }) => {
    if (!("sql" in query)) {
      if (valuationScenario === "physical") return [
        { key: "s", name: "Первое юрлицо г. Павлодар, Ленина 1" },
        { key: "r", name: "Второе юрлицо г. Павлодар, Ленина 1" }
      ];
      const stage = directoryRead++ % 2;
      return transferScenario ? [{ key: "s", name: "Donor" }, { key: "r", name: "Receiver" }]
        : stage === 0 ? [{ key: "s", name: "Shop" }] : [{ key: "s" }];
    }
    const data = source();
    if (alternatePrice !== null) data.costs.push([0, "s", "missing-cost", "", "2026-10-01T00:00:00", alternatePrice]);
    if (transferScenario) {
      const history = Array.from({ length: 60 }, (_, index) =>
        new Date(Date.parse("2026-09-05T00:00:00Z") + index * 86_400_000).toISOString().slice(0, 10));
      const snapshots = [...history, "2026-11-04"];
      data.items = data.items.filter(item => item.key === "complete");
      data.snapshots = snapshots;
      data.stock = [["s", "complete", "", snapshots.map(date => [date, "100"])],
        ["r", "complete", "", snapshots.map(date => [date, "1"])]];
      data.sales = ["s", "r"].map((store): SalesPacket => [store, "complete", "",
        history.map(date => [`${date}T12:00:00.000000`, "1", "15", true, true])]);
      data.salesDays = ["s", "r"].flatMap(store => history.map(date => [store, date]));
      data.costs = [[0, "r", "complete", "", "2026-09-01T00:00:00", 10]];
    }
    if (valuationScenario) {
      data.items = data.items.filter(item => item.key === "complete");
      data.sales = [["s", "complete", "", dates.map(date => [`${date}T12:00:00`, "1", "15", true, true])]];
      if (valuationScenario === "physical") {
        data.stock = [
          ["s", "complete", "", data.snapshots.map(date => [date, "9007199254740992.01"])],
          ["r", "complete", "", data.snapshots.map(date => [date, "-4503599627370496"])]
        ];
        data.costs.push([0, "s", "complete", "", "2026-10-01T00:00:01", 1], [0, "r", "complete", "", "2026-10-01T00:00:00", 2]);
        data.sales[0]![3][0]![1] = "9007199254740992.01";
        data.sales.push(["r", "complete", "", dates.map((date, index) =>
          [`${date}T12:00:00`, index === 0 ? "-9007199254740992.01" : "-1", "-15", false, true])]);
      } else if (valuationScenario === "timestamp") {
        data.stock = [["s", "complete", "", data.snapshots.map(date => [date, "0.25"])]];
        data.sales = [["s", "complete", "", [
          ["2026-11-01T09:00:00", "0.25", "2.50", true, true],
          ["2026-11-01T12:00:00.123456", "-0.25", "-2.50", false, true],
          ["2026-11-02T00:00:00.000000", "0.5", "12.50", true, true],
          ["2026-11-03T12:00:00", "0.75", "20", true, true]
        ]]];
        data.costs.push([0, "s", "complete", "", "2026-11-01T12:00:00.123456", 12.4],
          [0, "s", "complete", "", "2026-11-02T00:00:00", 20],
          [0, "s", "complete", "", "2026-11-04T00:00:00", 200]);
      } else if (valuationScenario === "offsets") {
        data.stock = [];
        data.sales = [["s", "complete", "", [
          ["2026-11-01T09:00:00", "1", "15", true, true],
          ["2026-11-01T12:00:00", "-1", "-15", false, true]
        ]]];
      } else if (valuationScenario === "wide") {
        data.sales = [["s", "complete", "", [
          ["2026-11-01T12:00:00", `1${"0".repeat(63)}1`, "15", true, true],
          ["2026-11-02T12:00:00", "1", "15", true, true],
          ["2026-11-03T12:00:00", "-1e64", "-15", false, true]
        ]]];
      } else if (valuationScenario === "overflow") {
        data.stock = [["s", "complete", "", data.snapshots.map(date =>
          [date, date === "2026-11-03" ? `1${"0".repeat(309)}1` : "1e310"])]];
        data.sales = [["s", "complete", "", dates.map(date => [`${date}T12:00:00`, "1e310", "15", true, true])]];
      } else {
        data.stock = [["s", "complete", null, data.snapshots.map(date => [date, date === "2026-11-01" ? "0" : "1"])]];
        data.sales = [["s", "complete", null, dates.map(date => [`${date}T12:00:00`, "1", "15", true, true])]];
      }
    }
    const { items, groups, stock, sales, costs, orders, receipts, purchases, lastSales, firstStock, barcodes, ...context } = data;
    if (query.sql.includes("'snapshot', exists")) return [{ data: windowPackets }];
    if (query.sql.includes("item_cards as")) return [{ data: { items, groups: groups.map(group => ({ ...group, parent: null, folder: true })) } }];
    if (query.sql.includes("'batchSkus'")) {
      return [{ data: { ...context, batchSkus: [...items.map(item => item.key), ...extraSkus] } }];
    }
    if (query.sql.includes("'kinds', coalesce")) return [{ data: { stores: [], kinds: [] } }];
    const keys = query.values.find(Array.isArray) as string[] | undefined;
    if (query.sql.includes("'recounts', coalesce")) {
      const batch = query.values.filter(Array.isArray).at(-1) as string[];
      return [{ data: { recounts: [], prices: costs.filter(row => batch.includes(String(row[2]))).map(([priority, store, sku, variant, at, price]) => ({
        sku, variant, store, priority, at: String(at).replace("T", " "), price: String(price), source: "accounting-register", document: null, line: null })) } }];
    }
    assert.ok(keys?.length, "fact reads must bind a nonempty SKU partition");
    assert.ok(previousFactRead, "process the previous fact packet before fetching another");
    for (const key of keys) if (extraSkus.includes(key)) stock.push(["s", key, "", [["2026-11-04", "1"]]]);
    const page = {
      stock: stock.filter(row => keys.includes(String(row[1]))), sales: sales.filter(row => keys.includes(String(row[1]))),
      orders, receipts, purchases, lastSales, firstStock, barcodes
    };
    if (extraSkus.length) {
      pageSizes.push(keys.length);
      previousFactRead = false;
      const values = page.stock;
      Object.defineProperty(page, "stock", { get() { previousFactRead = true; return values; } });
    }
    return [{ data: page }];
  }) as typeof prisma.$queryRaw;
  const reloadReader = async () => ({
    status: "needs_preparation" as const, from: "2026-06-01", toExclusive: null, completedJobs: 0, totalJobs: 0,
    sources: [], databaseBytes: 0, pauseAtBytes: 9_000_000_000, binding: "test-unverified", returnPriceIntervals: [], coverageSources: [],
    priceSourceEvidence: verifiedTurnoverPriceSources("2026-06-01", "2026-12-15")
  });
  try {
    await t.test("sales take the price at the effective retail timestamp; closing snapshots exclude prices at midnight", async () => {
      valuationScenario = "timestamp";
      try {
        const report = await getTurnoverPreview({ ...request, profile: "summary", sort: "name", mode: "quantity" }, reloadReader);
        const [item] = report.rows;
        assert.ok(item);
        assert.equal(item.openingCost, 2.5);
        assert.equal(item.closingCost, 5);
        assert.equal(item.averageCost, 4.525);
        assert.deepEqual(item.daily.map(day => day.stockCost), [3.1, 5, 5]);
        assert.deepEqual(item.daily.map(day => day.salesCost), [-0.6, 10, 15]);
        assert.equal(item.periodSales.cost, 24.4);
        assert.equal(report.totals.overall.periodSales.cost, 24.4);
      } finally { valuationScenario = undefined; }
    });
    await t.test("raw legal entities keep their own prices until stock and signed retail amounts reach the physical outlet", async () => {
      valuationScenario = "physical";
      try {
        const report = await getTurnoverPreview({ ...request, profile: "summary", sort: "name", mode: "quantity", includeIncomplete: true }, reloadReader);
        assert.equal(report.rows.length, 1);
        const item = report.rows[0]!;
        assert.equal(item.exact?.closingQty, "4503599627370496.01");
        assert.equal(item.daily[0]?.exact?.quantity, "4503599627370496.01");
        assert.equal(report.totals.overall.exact?.closingQty, "4503599627370496.01");
        assert.equal(item.openingCost, 0.01);
        assert.equal(item.closingCost, 0.01);
        assert.equal(item.averageCost, 0.01);
        assert.equal(item.periodSales.quantity, 0);
        assert.equal(item.daily[0]?.exact?.salesCost, "-9007199254740992.01");
        assert.equal(item.periodSales.exact?.cost, "-9007199254740994.01");
        assert.equal(report.totals.byStore[0]?.total.periodSales.exact?.cost, "-9007199254740994.01");
        assert.equal(report.totals.overall.averageCost, 0.01);
      } finally { valuationScenario = undefined; }
    });
    await t.test("an unknown variant cannot borrow a base price; its known zero remains zero", async () => {
      valuationScenario = "unknown";
      try {
        const selection = { ...request, mode: "money" as const, excludeZero: true, sku: "complete" };
        const complete = await getTurnoverReport(selection, reloadReader);
        assert.equal(complete.rows.length, 0);
        assert.equal(complete.excludedIncompleteRows, 1);
        const report = await getTurnoverReport({ ...selection, includeIncomplete: true }, reloadReader);
        const item = report.rows[0]!;
        assert.equal(item.openingCost, 0);
        assert.equal(item.closingQty, 1);
        assert.equal(item.closingCost, null);
        assert.equal(item.periodSales.cost, null);
        assert.equal(item.periodSales.revenue, 45);
      } finally { valuationScenario = undefined; }
    });
    await t.test("excludeZero does not hide recorded sales and returns that cancel", async () => {
      valuationScenario = "offsets";
      try {
        const report = await getTurnoverReport({ ...request, profile: "summary", sort: "name", mode: "quantity",
          excludeZero: true, includeIncomplete: true }, reloadReader);
        assert.equal(report.rows.length, 1);
        const item = report.rows[0]!;
        assert.equal(item.closingQty, 0);
        assert.equal(item.periodSales.cost, 0);
        assert.equal(item.periodSales.quantity, 0);
        assert.equal(item.periodSales.revenue, 0);
        assert.equal(item.idleStock, undefined);
      } finally { valuationScenario = undefined; }
    });
    await t.test("purchases and prior-window idle stock need verified sources; an unproven value is null, never zero or false", async () => {
      const verified = async () => {
        const base = await reloadReader();
        const source = (key: string, entity: string, tables: string[]) => ({
          source: { key, entity, kind: "dated" as const, unavailable: false, tables, floor: "2026-06-01" },
          intervals: [{ from: "2026-06-01", to: "2026-11-04" }]
        });
        return { ...base, status: "ready" as const, coverageSources: [
          source("retail", "Document_ОтчетОРозничныхПродажах", ["document_otchet_o_roznichnyh_prodazhah",
            "document_otchet_o_roznichnyh_prodazhah_tovary", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"]),
          source("receipts", "Document_ЧекККМ", ["document_chek_kkm", "document_chek_kkm_tovary"]),
          source("document_postuplenie_tovarov", "Document_ПоступлениеТоваров", ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"])
        ] } as unknown as Awaited<ReturnType<typeof reloadReader>>;
      };
      const selection = { ...request, profile: "summary" as const, sort: "name" as const, mode: "quantity" as const, includeIncomplete: true };
      const bySku = (rows: { sku: string | null }[]) => new Map(rows.map(row => [row.sku, row as never as Record<string, unknown>]));
      purchaseFacts = [["s", "complete", "5", "50"], ["s", "complete", "3", null], ["s", "zero-sales", "2", "20"], ["s", "ghost", "9", "90"]];
      windowPackets = [
        { snapshot: true, stock: [["s", "complete", "10"], ["s", "zero-sales", "5"], ["s", "returns", "7"]],
          activity: [["returns", "s", null]], salesDays: [["s", "2026-10-01"]], receiptDays: [] },
        { snapshot: true, stock: [["s", "complete", null], ["s", "zero-sales", "5"]], activity: [], salesDays: [], receiptDays: [] }
      ];
      try {
        const proven = await getTurnoverPreview(selection, verified);
        assert.deepEqual(proven.idleWindows, {
          month: { from: "2026-10-01", to: "2026-11-01", certified: true },
          quarter: { from: "2026-07-01", to: "2026-10-01", certified: true }
        });
        const rows = bySku(proven.rows);
        assert.equal(rows.has("ghost"), false, "a receipt alone never creates a position");
        assert.deepEqual(["complete", "zero-sales", "returns", "missing-cost"].map(sku => [rows.get(sku)!.idlePrevMonth, rows.get(sku)!.idlePrevQuarter]),
          [[true, null], [true, true], [false, false], [false, false]], "an unknown closing quantity is null; no stock is not idle; a cheque or sale line disproves idle");
        assert.deepEqual(["complete", "zero-sales", "returns", "missing-cost"].map(sku => [rows.get(sku)!.purchaseQty, rows.get(sku)!.purchaseCost]),
          [[8, null], [2, 20], [0, 0], [0, 0]], "a null line amount makes the position's amount unknown but keeps its quantity");

        // A shop day with cheques but no retail report may be an unclosed shift: nothing can be proven for that shop.
        windowPackets![1] = { snapshot: true, stock: [["s", "zero-sales", "5"]], activity: [], salesDays: [], receiptDays: [["s", "2026-08-01"]] };
        const unreported = bySku((await getTurnoverPreview(selection, verified)).rows);
        assert.deepEqual(["zero-sales", "missing-cost"].map(sku => unreported.get(sku)!.idlePrevQuarter), [null, null]);

        windowPackets![1] = { snapshot: false, stock: [], activity: [], salesDays: [], receiptDays: [] };
        const noSnapshot = bySku((await getTurnoverPreview(selection, verified)).rows);
        assert.deepEqual(["complete", "missing-cost"].map(sku => noSnapshot.get(sku)!.idlePrevQuarter), [null, null]);

        const unverified = await getTurnoverPreview(selection, reloadReader);
        assert.equal(unverified.idleWindows?.month.certified, false);
        assert.equal(unverified.idleWindows?.quarter.certified, false);
        for (const row of unverified.rows) {
          assert.equal(row.idlePrevMonth, null);
          assert.equal(row.idlePrevQuarter, null);
          assert.equal(row.purchaseQty, null, "without verified receipts a missing receipt is not a zero purchase");
          assert.equal(row.purchaseCost, null);
        }
      } finally { purchaseFacts = []; windowPackets = undefined; }
    });
    await t.test("signed period totals preserve digits beyond the decimal division precision", async () => {
      valuationScenario = "wide";
      try {
        const report = await getTurnoverPreview({ ...request, profile: "summary", sort: "name" }, reloadReader);
        const item = report.rows[0]!;
        assert.equal(item.daily[0]?.exact?.salesCost, `1${"0".repeat(63)}10`);
        assert.equal(item.periodSales.quantity, 2);
        assert.equal(item.periodSales.cost, 20);
        assert.equal(report.totals.overall.periodSales.cost, 20);
      } finally { valuationScenario = undefined; }
    });
    await t.test("known amounts outside the numeric projection still participate in averages and eligibility", async () => {
      valuationScenario = "overflow";
      try {
        const report = await getTurnoverPreview({ ...request, profile: "summary", sort: "name" }, reloadReader);
        assert.equal(report.rows.length, 1);
        assert.equal(report.excludedIncompleteRows, 0);
        const item = report.rows[0]!;
        assert.equal(item.averageCost, null);
        assert.equal(item.exact?.averageCost, `1${"0".repeat(310)}5`);
        assert.equal(item.periodSales.exact?.cost, `3${"0".repeat(311)}`);
        assert.equal(item.turnoverCost, 3);
        assert.equal(report.totals.overall.exact?.averageCost, item.exact?.averageCost);
      } finally { valuationScenario = undefined; }
    });
    await t.test("each all-store SKU partition is consumed before the next read; unknown units still veto totals", async () => {
      extraSkus = Array.from({ length: 65 }, (_, n) => `source-only-${n}`);
      try {
        const report = await getTurnoverReport({ ...request, includeIncomplete: true }, reloadReader);
        assert.ok(pageSizes.length > 1);
        assert.equal(report.rows.length, 69);
        assert.equal(report.rows.filter(row => row.sku?.startsWith("source-only-")).length, 65);
        assert.equal(report.totals.overall.closingQty, null);
        assert.equal(report.totals.overall.periodSales.quantity, null);
        assert.equal(report.totals.overall.periodSales.revenue, 135);
      } finally { extraSkus = []; }
    });
    await t.test("worker delivers preview, row and raw XLSX with the same selected turnover values", async () => {
      const download = async (kind: Parameters<typeof deliverTurnover>[0], query: unknown) => {
        const output = new PassThrough();
        let metadata: Record<string, string> | undefined;
        const [bytes] = await Promise.all([
          buffer(output),
          deliverTurnover(kind, query, output, values => { metadata = values; }, reloadReader)
        ]);
        assert.ok(metadata);
        return { bytes, metadata };
      };
      const preview = JSON.parse((await download("turnover-preview", request)).bytes.toString());
      assert.equal(preview.summary.rowCount, 1);
      assert.equal(preview.rows[0].periodSales.cost, 60);
      assert.equal(typeof preview.generation, "string");
      const pinned = { ...preview.params, generation: preview.generation };
      const detail = JSON.parse((await download("turnover-row", { ...pinned, auditGroup: preview.rows[0].key })).bytes.toString());
      assert.equal(detail.row.sku, "complete");
      assert.equal(detail.row.periodSales.cost, 60);

      await assert.rejects(deliverTurnover("turnover-xlsx", { ...pinned, includeIncomplete: true }, new PassThrough(), () => {}, reloadReader),
        { statusCode: 409 });
      const { bytes, metadata } = await download("turnover-xlsx", pinned);
      assert.equal(metadata["X-Report-Rows"], "1");
      assert.equal(metadata["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      assert.match(metadata["Content-Disposition"], /filename="turnover_2026-11-01_2026-11-04\.xlsx"/);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(bytes);
      const parameters = book.getWorksheet("Параметры и методика")!;
      let generatedAt: ExcelJS.CellValue = null;
      parameters.eachRow(row => { if (row.getCell(1).value === "Сформировано UTC") generatedAt = row.getCell(2).value; });
      assert.ok(metadata["X-Report-Generated-At"]);
      assert.equal(generatedAt, metadata["X-Report-Generated-At"]);
      assert.equal(book.getWorksheet("Оборачиваемость")!.getCell("T5").value, 60);

      for (const profile of ["sample", "summary"] as const) {
        const standard = { ...request, profile, sort: "name", sku: "complete" };
        const previewResult = JSON.parse((await download("turnover-preview", standard)).bytes.toString());
        const result = await download("turnover-xlsx", { ...standard, generation: previewResult.generation });
        assert.equal(result.metadata["X-Report-Rows"], "1");
        const standardBook = new ExcelJS.Workbook();
        await standardBook.xlsx.load(result.bytes);
        assert.deepEqual(standardBook.worksheets.map(sheet => sheet.name), ["Оборачиваемость"]);
        const [sheet] = standardBook.worksheets;
        const splitStores = profile === "summary";
        const itemColumn = splitStores ? 3 : 2;
        assert.equal(sheet.getCell("A1").value, splitStores ? "Магазин" : "Группа");
        const headers = sheet.getRow(1).values as ExcelJS.CellValue[];
        const costColumn = headers.indexOf("Себестоимость продаж, ₸");
        assert.ok(costColumn > 0);
        const excessColumn = headers.indexOf("Излишек запаса, ₸");
        assert.ok(excessColumn > 0);
        assert.deepEqual(headers.slice(excessColumn + 1, excessColumn + 4), ["Закуп, шт", "Закуп, ₸", "Рентабельность, %"]);
        let idleTitle = 0;
        sheet.eachRow((row, number) => { if (row.getCell(1).value === "ТБД по периодам") idleTitle = number; });
        assert.ok(idleTitle > 0, "the prior-period ТБД table follows the totals grid");
        assert.match(String(sheet.getRow(idleTitle + 1).getCell(splitStores ? 2 : 1).value), /^Прошлый месяц \(\d{2}\.\d{2}\.\d{4}–\d{2}\.\d{2}\.\d{4}\)$/u);
        assert.equal(headers.includes("Коэффициент оборачиваемости по себестоимости"), false);
        assert.equal(headers.includes("Дни оборота по себестоимости"), false);
        assert.equal(headers.includes("Источник стоимости"), false);
        let product: ExcelJS.Row | undefined;
        let visibleTotal: ExcelJS.Row | undefined;
        sheet.eachRow(row => {
          if (row.getCell(itemColumn).value === "complete") {
            assert.equal(product, undefined, "The selected product must appear only once");
            product = row;
          }
          if (row.getCell(itemColumn - 1).value === "Всего") {
            assert.equal(visibleTotal, undefined, "One total for visible products");
            visibleTotal = row;
          }
        });
        assert.ok(product, "Missing the selected product");
        assert.equal(product.hidden, false);
        if (splitStores) assert.equal(product.getCell(1).value, "Shop");
        const cost = product.getCell(costColumn);
        assert.equal(cost.result ?? cost.value, 60);
        assert.ok(visibleTotal, "Missing the total for visible products");
        const excess = product.getCell(excessColumn);
        assert.equal(excess.value, 40, "100 ₸ closing stock less 60 ₸ period sales");
        assert.equal(excess.numFmt, '#,##0.00" ₸"');
        assert.equal(visibleTotal.getCell(excessColumn).result, 40);
      }
    });
    for (const profile of ["summary", "full"] as const) for (const groupBy of ["sku", "store", "category", "brand", "day"] as const) {
      const report = await getTurnoverReport({ ...request, profile, groupBy }, reloadReader);
      assert.equal(report.excludedIncompleteRows, 3);
      assert.equal(report.totals.overall.periodSales.quantity, 6);
      assert.equal(report.totals.overall.periodSales.cost, 60);
      assert.equal(report.totals.overall.closingCost, 100);
      assert.equal(report.totals.overall.turnoverCost, 0.6);
      assert.equal(report.summary.totalRowCount, 1);
      assert.equal(report.summary.rowCount, groupBy === "day" ? 3 : 1);
      assert.ok(report.warnings.some(warning => /денежных показателей недоступна/.test(warning)),
        "filtering must retain source warnings about excluded rows");
      if (profile === "full" || groupBy === "day") assert.deepEqual(report.daily.map(day => day.salesQty), [2, 2, 2]);
      assert.equal(report.transfers.length, 0);
    }
    const standard = await getTurnoverReport({ ...request, profile: "summary", sort: "name" }, reloadReader);
    const network = await getTurnoverReport({ ...request, profile: "sample" }, reloadReader);
    const analytical = await getTurnoverReport({ ...request, profile: "summary" }, reloadReader);
    assert.deepEqual(standard.rows[0]!.daily.map(day => day.salesQty), [2, 2, 2]);
    for (const combined of [standard, network]) {
      assert.deepEqual(combined.rows.map(row => row.sku), ["complete", "missing-cost"]);
      assert.deepEqual(combined.totals.overall.daily.map(day => day.quantity), [20, 20, 20]);
      assert.deepEqual(combined.totals.overall.daily.map(day => day.stockCost), [null, null, null]);
      assert.equal(combined.totals.overall.periodSales.quantity, 12);
      assert.equal(combined.totals.overall.periodSales.cost, null);
      assert.equal(combined.excludedIncompleteRows, 2);
    }
    assert.deepEqual(analytical.rows.map(row => row.sku), ["complete"]);
    assert.equal(turnoverQuerySchema.safeParse({ ...request, to: "2026-11-02", profile: "summary", sort: "name" }).success, false);
    const quantity = await getTurnoverReport({ ...request, mode: "quantity" }, reloadReader);
    assert.equal(quantity.rows.length, 2, "quantity mode must not require optional cost data");
    const rawDayGap = { ...quantity, populationFiltered: undefined, params: { ...quantity.params, profile: "sample" as const },
      daily: [{ ...standard.rows[0]!.daily[0]!, quantity: null }] };
    const guarded = completeTurnoverReport(rawDayGap);
    assert.deepEqual(guarded.daily, []);
    assert.equal(guarded.totals.overall.periodSales.quantity, null);
    mixedUnits = true;
    const mixed = await getTurnoverReport({ ...request, mode: "quantity", profile: "sample" }, reloadReader);
    assert.equal(mixed.rows.find(row => row.sku === "complete")!.periodSales.cost, 60);
    assert.equal(mixed.rows.find(row => row.sku === "complete")!.turnoverCost, 0.6);
    assert.equal(mixed.rows.find(row => row.sku === "missing-cost")!.unit, "шт");
    assert.equal(mixed.rows.find(row => row.sku === "missing-cost")!.periodSales.cost, null);
    assert.equal(mixed.totals.overall.periodSales.quantity, null);
    assert.equal(mixed.excludedIncompleteRows, 2);
    assert.deepEqual(mixed.totals.byUnit.map(total => [total.unit, total.periodSales.quantity]).sort(), [["л", 6], ["шт", 6]]);
    await t.test("standard quantity previews value SKU and mixed-unit totals without changing the physical population", async () => {
      const previewRequest = { ...request, mode: "quantity" as const, sort: "name" as const };
      alternatePrice = 25;
      try {
        for (const profile of ["sample", "summary"] as const) {
          const selection = { ...previewRequest, profile };
          const preview = await getTurnoverPreview(selection, reloadReader);
          const workbook = await getTurnoverReport(selection, reloadReader);
          assert.equal(preview.params.mode, "quantity");
          assert.deepEqual(preview.rows.map(row => [row.key, row.averageQty, row.turnoverQtyDays]),
            workbook.rows.map(row => [row.key, row.averageQty, row.turnoverQtyDays]));
          assert.deepEqual(preview.rows.map(row => row.sku), ["complete", "missing-cost"]);
          const item = preview.rows[0]!;
          assert.deepEqual(item.daily.map(day => day.stockCost), [100, 100, 100]);
          assert.equal(item.averageCost, 100);
          assert.equal(item.periodSales.cost, 60);
          assert.equal(item.turnoverCostDays, 5);
          assert.equal(workbook.rows[0]!.averageCost, 100);
          assert.equal(workbook.rows[0]!.periodSales.cost, 60);
          const scopes = [preview.totals.overall];
          if (profile === "summary") scopes.push(preview.totals.byStore.find(({ storeKey }) => storeKey === "key:s")!.total);
          for (const total of scopes) {
            assert.equal(total.unit, null);
            assert.equal(total.averageQty, null);
            assert.equal(total.periodSales.quantity, null);
            assert.equal(total.averageCost, 350);
            assert.equal(total.periodSales.cost, 210);
            assert.equal(total.periodSales.revenue, 180);
            assert.equal(total.turnoverCostDays, 5);
          }
        }
        const returns = (await getTurnoverPreview({
          ...previewRequest, profile: "sample", includeIncomplete: true
        }, reloadReader)).rows.find(row => row.sku === "returns")!;
        assert.equal(returns.periodSales.cost, -30);
        assert.equal(returns.turnoverCostDays, null);
        const analyticalPreview = await getTurnoverPreview({ ...request, mode: "quantity" }, reloadReader);
        assert.equal(analyticalPreview.rows[0]!.averageCost, null);
      } finally {
        alternatePrice = null;
      }
      const incomplete = await getTurnoverPreview({ ...previewRequest, profile: "summary" }, reloadReader);
      assert.deepEqual(incomplete.rows.map(row => row.sku), ["complete", "missing-cost"]);
      assert.equal(incomplete.rows[1]!.averageQty, 10);
      assert.equal(incomplete.rows[1]!.averageCost, null);
      assert.equal(incomplete.totals.overall.averageCost, null);
      assert.equal(incomplete.totals.overall.periodSales.cost, null);
      assert.equal(incomplete.totals.overall.turnoverCostDays, null);
      assert.ok(incomplete.warnings.some(warning => /денежных показателей недоступна/.test(warning)));
    });
    duplicateLitres = true;
    pieceLabel = "   ";
    const disambiguated = await getTurnoverReport({ ...request, profile: "sample" }, reloadReader);
    assert.deepEqual(disambiguated.rows.map(row => [row.sku, row.unit]), [["complete", "л (1)"]]);
    assert.equal(disambiguated.totals.overall.unit, "л (1)");
    duplicateLitres = false;
    pieceLabel = "шт";
    mixedUnits = false;
    const money = await getTurnoverReport({ ...request, mode: "money" }, reloadReader);
    assert.equal(money.rows.length, 1);
    unknownUnit = true;
    const noUnits = await getTurnoverReport({ ...request, mode: "quantity" }, reloadReader);
    assert.equal(noUnits.rows.length, 0);
    assert.equal(noUnits.excludedIncompleteRows, 4);
    assert.equal(noUnits.totals.overall.openingQty, null);
    assert.equal((await getTurnoverReport({ ...request, profile: "sample" }, reloadReader)).rows.length, 0,
      "a money-only SKU cannot enter the standard quantity workbook or its sales total");
    assert.equal((await getTurnoverReport({ ...request, mode: "money" }, reloadReader)).rows.length, 1);
    unknownUnit = false;
    unavailableOpening = true;
    const empty = await getTurnoverReport(request, reloadReader);
    assert.equal(empty.rows.length, 0);
    assert.equal(empty.excludedIncompleteRows, 4);
    assert.equal(empty.summary.stockCost, null);
    assert.equal(empty.totals.overall.periodSales.cost, null);
    assert.equal(empty.daily.length, 0);
    assert.equal(empty.transfers.length, 0);
    assert.ok(empty.warnings.some(warning => /начало периода/.test(warning)));
    unavailableOpening = false;
    const raw = await getTurnoverReport({ ...request, includeIncomplete: true }, reloadReader);
    assert.equal(raw.rows.length, 4);
    assert.equal(raw.excludedIncompleteRows, 0);
    assert.equal(raw.totals.overall.periodSales.cost, null);
    assert.equal(raw.rows.find(row => row.sku === "zero-sales")!.turnoverQtyDays, null);
    await t.test("excluded outlet supplies and delivery cannot enter totals, options, exact SKU or Excel", async () => {
      try {
        for (const name of ["Пластиковая бутылка 1л", "Ёршики для Маркса", "Услуга доставки"]) {
          firstItemName = name;
          const selection = { ...request, includeIncomplete: true };
          const withoutItem = await getTurnoverReport(selection, reloadReader);
          assert.equal(withoutItem.rows.some(row => row.sku === "complete"), false, name);
          assert.equal(withoutItem.options.skus.some(option => option.key === "complete"), false, name);
          assert.equal(withoutItem.totals.overall.closingQty, 30, name);
          assert.equal(withoutItem.totals.overall.periodSales.quantity, 3, name);
          assert.equal((await getTurnoverReport({ ...selection, sku: "complete" }, reloadReader)).rows.length, 0, name);
          const preview = await getTurnoverPreview(selection, reloadReader);
          assert.equal(preview.rows.some(row => row.sku === "complete"), false, name);
          assert.equal(preview.totals.overall.closingQty, 30, name);
          const output = new PassThrough();
          const [bytes] = await Promise.all([buffer(output), deliverTurnover("turnover-xlsx", selection, output, () => {}, reloadReader)]);
          const book = new ExcelJS.Workbook();
          await book.xlsx.load(bytes);
          const names = new Set<ExcelJS.CellValue>();
          book.getWorksheet("Оборачиваемость")!.eachRow(row => row.eachCell(cell => { names.add(cell.value); }));
          assert.equal(names.has(name), false, name);
          assert.equal(names.has("missing-cost"), true, name);
        }
      } finally { firstItemName = "complete"; }
    });
    await t.test("an excluded branch cannot reappear in a workbook or through an exact SKU request", async () => {
      blockFirstItemByParent = true;
      firstItemName = "Напиток из бара";
      try {
        const selection = { ...request, includeIncomplete: true };
        const preview = await getTurnoverPreview(selection, reloadReader);
        assert.equal(preview.summary.skuCount, 3);
        assert.equal(preview.totals.overall.closingQty, 30);
        assert.deepEqual(preview.options.categories.map(({ key }) => key).sort(), ["__unknown__", "group"]);
        assert.deepEqual((await getTurnoverReport({ ...selection, sku: "complete", category: "group" }, reloadReader)).rows, []);
        const output = new PassThrough();
        const [bytes] = await Promise.all([buffer(output), deliverTurnover("turnover-xlsx", selection, output, () => {}, reloadReader)]);
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(bytes);
        const values = new Set<ExcelJS.CellValue>();
        book.getWorksheet("Оборачиваемость")!.eachRow(row => row.eachCell(cell => { values.add(cell.value); }));
        assert.equal(values.has("Напиток из бара"), false);
        assert.equal(values.has("missing-cost"), true);
      } finally {
        firstItemName = "complete";
        blockFirstItemByParent = false;
      }
    });
    transferScenario = true;
    const filteredTransfers = await getTurnoverReport(request, reloadReader);
    assert.equal(filteredTransfers.excludedIncompleteRows, 1);
    assert.equal(filteredTransfers.rows.length, 1);
    assert.equal(filteredTransfers.rows[0].storeKey, "key:r");
    assert.equal(filteredTransfers.transfers.length, 0, "an excluded donor cannot remain in transfer recommendations");
    const originalTransfers = await getTurnoverReport({ ...request, includeIncomplete: true }, reloadReader);
    assert.equal(originalTransfers.transfers[0].quantity, 29);
    assert.equal(originalTransfers.transfers[0].fromStoreKey, "key:s");
    assert.equal(originalTransfers.transfers[0].toStoreKey, "key:r");
    await t.test("summary preview discards analytics without changing transfer recommendations, risk scope or store totals", async () => {
      for (const risk of ["all", "deficit"] as const) {
        const selection = { ...request, includeIncomplete: true, profile: "summary" as const, sort: "name" as const, risk };
        const report = await getTurnoverReport(selection, reloadReader);
        const preview = await getTurnoverPreview(selection, reloadReader);
        assert.equal(preview.transfers[0]?.quantity, 29, "including incomplete rows retains counterparts outside the risk filter");
        assert.deepEqual(preview.transfers, report.transfers);
        assert.deepEqual(preview.summary, report.summary);
        assert.deepEqual(preview.totals, report.totals);
        assert.deepEqual(preview.rows.map(row => [row.key, row.primaryAction, row.daily]),
          report.rows.map(row => [row.key, row.recommendations[0]?.action ?? null, row.daily]));
        assert.ok(preview.rows.length > 0);
        assert.equal("windows" in preview.rows[0]!, false);
      }
    });
  } finally {
    prisma.$queryRaw = originalQuery;
    prisma.$transaction = originalTransaction;
    prisma.$queryRawUnsafe = originalUnsafeQuery;
  }
});
