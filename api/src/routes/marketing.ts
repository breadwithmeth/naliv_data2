import { sendCachedJson } from "../lib/cached-json.js";
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/http.js";
import { reportRangeFields, resolveReportRange } from "../lib/report-range.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getMarketingReport } from "../services/marketing.js";
import { compensationPeriodSchema, compensationQuerySchema, getMarketingCompensationActivities } from "../services/marketing-compensation.js";
import { sendHeavyReport } from "../lib/heavy-reports.js";
import { businessToday, getReloadReadiness, ReloadIncompleteError } from "../services/reload-readiness.js";
import { getCertifiedRetailCoverage } from "../services/retail-report-coverage.js";

const querySchema = z.object({
  period: z.enum(["day", "week", "month"]).default("day"),
  ...reportRangeFields
});

export const marketingRouter = Router();

marketingRouter.use(requireAuth, requireRole("admin", "marketing"));

marketingRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = resolveReportRange(querySchema.parse(req.query));
    const readiness = await getReloadReadiness();
    const today = businessToday();
    const from = query.from ?? new Date(readiness.from ?? "2026-06-01");
    const to = query.to ?? new Date(Date.parse(today) + 86_400_000);
    if (from >= to) throw new ReloadIncompleteError(readiness, "retail");
    const coverage = getCertifiedRetailCoverage(readiness, { from, to }, today);
    if (coverage.status === "unavailable") throw new ReloadIncompleteError(readiness, "retail");
    // Only requests for the same certified generation and effective range can share a result.
    const effective = { period: query.period, from: new Date(coverage.from), to: new Date(coverage.toExclusive) };
    await sendCachedJson(req, res, ["getMarketingReport", readiness.binding, coverage, effective], async () => ({
      ...await getMarketingReport(effective),
      reloadCoverage: {
        ...coverage,
        verifiedThrough: coverage.toExclusive,
        reason: coverage.status === "partial" ? (coverage.requestedToExclusive > today && coverage.toExclusive === today ? "open_period" : "reloading") : null
      }
    }));
  })
);

marketingRouter.get("/compensations/activities", asyncHandler(async (req, res) => {
  const query = compensationPeriodSchema.parse(req.query);
  await sendCachedJson(req, res, ["getMarketingCompensationActivities", query], () => getMarketingCompensationActivities(query), { kind: "all" });
}));

marketingRouter.get("/compensations", asyncHandler(async (req, res) => {
  const query = compensationQuerySchema.parse(req.query);
  await sendHeavyReport(res, {kind: "compensation-preview", query});
}));

marketingRouter.get("/compensations.xlsx", asyncHandler(async (req, res) => {
  const query = compensationQuerySchema.parse(req.query);
  await sendHeavyReport(res, {kind: "compensation-xlsx", query});
}));
