import type { ComparisonCoverage, YearComparisonOptions, YearComparisonReport } from "../src/services/year-comparison.js";
import type { ReloadCoverage } from "../src/services/reload-readiness.js";

process.env.DATABASE_URL = process.env.ANALYTICS_TEST_DATABASE_URL ?? "postgresql://test:test@localhost:5432/test";
process.env.PGSCHEMA = "pg_temp";
process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
// Dynamic imports are required here: config/Prisma read process.env at module
// evaluation, after the isolated pg_temp/test database environment above.
export const { yearComparisonQuerySchema, previousCalendarYear, getYearComparison, certifyYearComparisonReload, comparisonMethodology } = await import("../src/services/year-comparison.js");
export const { writeYearComparisonWorkbook } = await import("../src/services/year-comparison-workbook.js");

export type ComparisonPayload = Omit<YearComparisonReport, "periods" | "cohort" | "methodology" | "coverage"> & {
  coverage: Array<Omit<ComparisonCoverage, "reloadCoverage">>;
};

export function comparisonPayload(from: string, to: string): ComparisonPayload {
  const expectedDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return {
    generatedAt: "2026-11-12T00:00:00Z",
    stores: [{ key: "key:s1", name: "Точка", city: "Город", sourceStoreKeys: ["s1"], comparableByActivity: false }],
    coverage: [
      { period: "current", coveredDays: expectedDays, expectedDays, receiptCount: expectedDays, status: "observed",
        dateFrom: from, dateTo: new Date(Date.parse(to) - 86_400_000).toISOString().slice(0, 10), missingDays: [] },
      { period: "previous", coveredDays: 0, expectedDays, receiptCount: 0, status: "empty", dateFrom: null, dateTo: null,
        missingDays: Array.from({ length: expectedDays }, (_, index) =>
          new Date(Date.parse(previousCalendarYear(from)) + index * 86_400_000).toISOString().slice(0, 10)) }
    ],
    aggregates: [{
      period: "current", scope: "store", scopeKey: "key:s1", groupKind: "comparison", groupKey: "combined",
      quantity: 2, revenue: 120, estimatedCost: null, estimatedGrossIncome: null,
      valuedCost: 0, valuedRevenue: 0, unvaluedRevenue: 120, absoluteQuantity: 2, unvaluedQuantity: 2,
      lineCount: expectedDays, receiptCount: expectedDays,
      avgQuantityPerReceipt: 2 / expectedDays, avgAmountPerReceipt: 120 / expectedDays
    }],
    dataQuality: {
      periods: (["current", "previous"] as const).map((period) => ({
        period, headerRevenue: period === "current" ? 120 : null, lineRevenue: period === "current" ? 120 : null,
        difference: period === "current" ? 0 : null, headerCount: period === "current" ? expectedDays : 0,
        positiveSaleReceiptCount: period === "current" ? expectedDays : 0, returnReceiptCount: 0, receiptsWithoutLines: 0,
        lineCount: period === "current" ? expectedDays : 0, absoluteQuantity: period === "current" ? 2 : 0,
        unvaluedQuantity: period === "current" ? 2 : 0, valuedCost: period === "current" ? 0 : null,
        unvaluedRevenue: period === "current" ? 120 : null, estimatedGrossIncome: null
      })),
      global: { dateFrom: from, dateTo: from, coveredDays: expectedDays },
      sourceStores: [{ key: "s1", name: "Точка", physicalKey: "key:s1", city: "Город" }],
      taxonomy: [], valuation: []
    }
  };
}

export function reloadCoverage(from: string, to: string, status: ReloadCoverage["status"], reason: ReloadCoverage["reason"], verifiedThrough: string | null): ReloadCoverage {
  return { status, requestedFrom: from, requestedToExclusive: to, verifiedThrough, reason };
}

export const preparedReloadReadiness = {
  status: "ready" as const, from: "2026-06-01", toExclusive: "2026-11-12",
  completedJobs: 1, totalJobs: 1, sources: [], databaseBytes: 100, pauseAtBytes: 1_000
};

export const verifiedReloadReader: NonNullable<YearComparisonOptions["reloadReader"]> = {
  getReloadReadiness: async () => preparedReloadReadiness,
  evaluateReloadCoverage: async (_kind, window) => reloadCoverage(
    window.from.toISOString().slice(0, 10), window.to.toISOString().slice(0, 10), "verified", null,
    window.to.toISOString().slice(0, 10)
  ),
  assertReloadReady: async () => {}
};
