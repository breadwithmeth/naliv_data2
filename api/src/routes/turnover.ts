import { Router } from "express";
import { sendCachedJson } from "../lib/cached-json.js";
import { sendHeavyReport } from "../lib/heavy-reports.js";
import { asyncHandler } from "../lib/http.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getTurnoverOptions, turnoverQuerySchema } from "../services/turnover.js";
import { z } from "zod";
import { turnoverMonthItemQuery } from "../services/turnover-month.js";

export const turnoverRouter = Router();
turnoverRouter.use(requireAuth, requireRole("admin"));

turnoverRouter.get("/turnover", asyncHandler(async (req, res) => {
  const query = turnoverQuerySchema.parse(req.query);
  await sendHeavyReport(res, { kind: "turnover-preview", query, customNorms: Object.hasOwn(req.query, "norms") });
}));

turnoverRouter.get("/turnover/options", asyncHandler(async (req, res) => {
  await sendCachedJson(req, res, ["getTurnoverOptions"], () => getTurnoverOptions(), { kind: "all" });
}));

turnoverRouter.get("/turnover/month/item", asyncHandler(async (req, res) => {
  const query = turnoverMonthItemQuery.parse(req.query);
  await sendHeavyReport(res, { kind: "turnover-month-item", query });
}));

turnoverRouter.get("/turnover/row", asyncHandler(async (req, res) => {
  const query = turnoverQuerySchema.parse(req.query);
  await sendHeavyReport(res, { kind: "turnover-row", query });
}));

turnoverRouter.get("/turnover.xlsx", asyncHandler(async (req, res) => {
  const query = turnoverQuerySchema.parse(req.query);
  const expectedGeneration = z.string().min(1).max(1000).optional().parse(req.query.generation);
  await sendHeavyReport(res, { kind: "turnover-xlsx", query, customNorms: Object.hasOwn(req.query, "norms"), expectedGeneration });
}));
