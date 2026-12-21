import { Router } from "express";
import { z } from "zod";
import { sendCachedJson } from "../lib/cached-json.js";
import { asyncHandler } from "../lib/http.js";
import { reportRangeFields, resolveReportRange } from "../lib/report-range.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getFinanceCashFlow, getFinanceMoney, getFinanceReconciliation } from "../services/finance.js";

const rangeSchema = z.object(reportRangeFields);

export const financeRouter = Router();

// Money from 1C Accounting is the most sensitive data in the app: admin and the dedicated finance account.
financeRouter.use(requireAuth, requireRole("admin", "finance"));

financeRouter.get(
  "/money",
  asyncHandler(async (req, res) => {
    const query = resolveReportRange(rangeSchema.parse(req.query));
    await sendCachedJson(req, res, ["getFinanceMoney", { to: query.to }], () => getFinanceMoney({ to: query.to }));
  })
);

financeRouter.get(
  "/cash-flow",
  asyncHandler(async (req, res) => {
    const query = resolveReportRange(rangeSchema.parse(req.query));
    await sendCachedJson(req, res, ["getFinanceCashFlow", query], () => getFinanceCashFlow(query));
  })
);

financeRouter.get(
  "/reconciliation",
  asyncHandler(async (req, res) => {
    await sendCachedJson(req, res, ["getFinanceReconciliation"], () => getFinanceReconciliation());
  })
);
