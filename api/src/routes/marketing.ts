import { sendCachedJson } from "../lib/cached-json.js";
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/http.js";
import { reportRangeFields, resolveReportRange } from "../lib/report-range.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getMarketingReport, requireMarketingAttribution } from "../services/marketing.js";
import { compensationPeriodSchema, compensationQuerySchema, compensationWorkbookQuerySchema, getMarketingCompensationActivities } from "../services/marketing-compensation.js";
import { sendHeavyReport } from "../lib/heavy-reports.js";
import { businessToday, evaluateCoverage, ReloadIncompleteError } from "../services/reload-readiness.js";
import { getHistoryReadiness, historyFor, readHistoryReadiness } from "../services/legacy-history.js";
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
    // The entry check may use the one-second shared reader; the recheck after computing stays uncached.
    const readiness = await getHistoryReadiness();
    const today = businessToday();
    const from = query.from ?? new Date(readiness.from ?? "2026-06-01");
    const to = query.to ?? new Date(Date.parse(today) + 86_400_000);
    if (from >= to) throw new ReloadIncompleteError(readiness, "retail");
    const coverage = getCertifiedRetailCoverage(readiness, { from, to }, today);
    if (coverage.status === "unavailable") throw new ReloadIncompleteError(readiness, "retail");
    requireMarketingAttribution(readiness);
    const { verifiedThrough } = evaluateCoverage(readiness, "retail", { from, to }, today);
    const history = historyFor(readiness, coverage.from);
    const reloadCoverage = {
      ...coverage,
      ...(history ? { legacyBefore: history.liveFrom } : {}),
      verifiedThrough,
      reason: coverage.status === "partial" ? (coverage.requestedToExclusive > today && coverage.toExclusive === today ? "open_period" : "reloading") : null
    };
    const effective = { period: query.period, from: new Date(coverage.from), to: new Date(coverage.toExclusive) };
    await sendCachedJson(req, res, ["getMarketingReport", readiness.binding, query.period, reloadCoverage], async () => {
      const report = await getMarketingReport(effective, readiness.binding, history);
      // A reload during computation must not publish or cache a mixed result.
      const latest = await readHistoryReadiness();
      if (latest.binding !== readiness.binding) throw new ReloadIncompleteError(latest, "all");
      return { ...report, reloadCoverage };
    });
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
  const query = compensationWorkbookQuerySchema.parse(req.query);
  // Preserve the validated calendar-date representation for the worker's pinned query.
  await sendHeavyReport(res, {kind: "compensation-xlsx", query: {...query, from: req.query.from, to: req.query.to}});
}));
