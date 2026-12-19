import { Writable } from "node:stream";
import { writeMarketingCompensationWorkbook } from "../../services/marketing-compensation-workbook.js";
import { writeTurnoverWorkbook } from "../../services/turnover-workbook.js";
import type { MarketingCompensationReport } from "../../services/marketing-compensation-types.js";
import type { TurnoverReport } from "../../services/turnover-types.js";
import { PrismaClient } from "@prisma/client";
import { jsonValue, compareSemanticValues, workbookSemantics, query, object, array, key } from "./core.js";
import type { Json, RequestCase } from "./core.js";
import type { WorkbookOracle } from "./readiness-identity.js";

/** Full semantic oracle from independently fetched JSON/service inputs, not from the download.
 * Shared writers retain exact formula expressions and their stored results; no recalculation claim. */
export async function readinessWorkbookOracle(entry: RequestCase, read: (path: string) => Promise<Json | null>, db: PrismaClient | null = null): Promise<WorkbookOracle | null> {
  const url = new URL(entry.path, "http://readiness.invalid");
  const params = Object.fromEntries(url.searchParams);
  let input: Json = null;
  const chunks: Buffer[] = [];
  const output = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  let source: string;
  if (url.pathname === "/api/marketing/compensations.xlsx") {
    const report = await read(query("/api/marketing/compensations", params));
    if (report === null || !Array.isArray(object(report).activities)) return null;
    input = report;
    await writeMarketingCompensationWorkbook(report as unknown as MarketingCompensationReport, output);
    source = "same-parameter compensation JSON: all rows, strings, NULL/n/a, totals and diagnostics";
  } else if (url.pathname === "/api/reports/turnover.xlsx") {
    const preview = await read(query("/api/reports/turnover", params));
    if (preview === null || !Array.isArray(object(preview).rows) || !array(object(preview).rows).length) return null;
    const rows: Json[] = [];
    for (const previewRow of array(object(preview).rows).map(object)) {
      const auditGroup = key(previewRow.key);
      if (!auditGroup) return null;
      const detail = await read(query("/api/reports/turnover/row", { ...params, auditGroup }));
      const row = detail === null ? null : object(detail).row;
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      // Preview and row must agree on every field exposed in both endpoints.
      const projected: Record<string, Json> = { ...row, primaryAction: key(object(array(row.recommendations)[0] ?? null).action) };
      for (const name of Object.keys(previewRow)) if (!Object.hasOwn(projected, name) || compareSemanticValues(previewRow[name], projected[name]).length) throw Object.assign(new Error("Turnover preview/drilldown mismatch"), { readinessMismatch: true });
      rows.push(row);
    }
    await writeTurnoverWorkbook({ ...object(preview), rows } as unknown as TurnoverReport, output);
    input = { ...object(preview), rows };
    source = "same-parameter turnover preview plus actual auditGroup row JSON for every exported row";
  } else if (url.pathname === "/api/reports/year-comparison.xlsx") {
    if (!db) return null;
    // These modules capture environment-bound config/the shared client transitively.
    // Static imports would run before readiness validates and installs its read-only target.
    const { getYearComparison, yearComparisonQuerySchema } = await import("../../services/year-comparison.js");
    const { writeYearComparisonWorkbook } = await import("../../services/year-comparison-workbook.js");
    const report = await db.$transaction((client) => getYearComparison(yearComparisonQuerySchema.parse(params), { client }), { isolationLevel: "RepeatableRead", timeout: 120_000 });
    const json = await read(query("/api/reports/year-comparison", params));
    if (json === null) return null;
    const visible = { periods: report.periods, stores: report.stores, coverage: report.coverage, quality: report.dataQuality.periods };
    if (compareSemanticValues(visible, json).length) throw Object.assign(new Error("Year-comparison HTTP/internal oracle mismatch"), { readinessMismatch: true });
    await writeYearComparisonWorkbook(report, output);
    input = jsonValue.parse(JSON.parse(JSON.stringify(report)));
    source = "same-parameter getYearComparison on the independently bound read-only target, cross-checked with HTTP JSON";
  } else if (url.pathname === "/api/reports/presentation.xlsx") {
    if (!db) return null;
    // Same guarded environment-initialization boundary as the year-comparison oracle.
    const { getPresentationReport } = await import("../../services/presentation-report.js");
    const { writePresentationReportWorkbook } = await import("../../services/presentation-report-workbook.js");
    const report = await db.$transaction((client) => getPresentationReport({ from: params.from, to: params.to, monthFrom: params.monthFrom, monthTo: params.monthTo }, client), { isolationLevel: "RepeatableRead", timeout: 120_000 });
    await writePresentationReportWorkbook(report, output);
    input = jsonValue.parse(JSON.parse(JSON.stringify(report)));
    source = "same-parameter getPresentationReport on the independently bound read-only target (no presentation JSON route)";
  } else return null;
  return { value: await workbookSemantics(Buffer.concat(chunks)), source, input };
}
