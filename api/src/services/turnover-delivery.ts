import { randomBytes } from "node:crypto";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { writeReportJson } from "../lib/report-json.js";
import { reportFileCache, turnoverWorkbookFileKey, type ReportFileCache, type ReportFileHeaders } from "../lib/report-file-cache.js";
import { isStandardTurnoverLayout } from "./turnover-domain.js";
import { getTurnoverPreview, getTurnoverReport, getTurnoverRow, turnoverQuerySchema } from "./turnover.js";
import type { TurnoverPreview, TurnoverRequest, TurnoverStandardReport } from "./turnover-types.js";
import { packTurnoverPreview } from "./turnover-preview-wire.js";
import { writeTurnoverWorkbook } from "./turnover-workbook.js";
import { writeTurnoverSampleWorkbook } from "./turnover-sample-workbook.js";
import { getHistoryReadiness } from "./legacy-history.js";

function workbookHeaders(params: TurnoverRequest, report: TurnoverStandardReport): ReportFileHeaders {
  const filename = `turnover_${params.from}_${report.params.to}.xlsx`;
  return {
    "X-Report-Rows": String(report.summary.rowCount),
    "X-Report-Generated-At": report.generatedAt,
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  };
}

/**
 * Builds the requested workbook completely on disk before anything is sent: a worker that runs
 * out of memory fails with an error response instead of delivering a truncated file.
 */
export async function buildTurnoverWorkbookFile(query: unknown, reloadReader = getHistoryReadiness, cache: ReportFileCache = reportFileCache) {
  const params = turnoverQuerySchema.parse(query);
  const report = await getTurnoverReport(params, reloadReader);
  // Without a data generation the file is never reused; it is still complete before it is sent.
  const key = turnoverWorkbookFileKey(params, report.generation) ?? randomBytes(32).toString("hex");
  await cache.put(key, workbookHeaders(params, report), output => writeTurnoverWorkbook(report, output));
  return key;
}

/** Turns an already loaded standard preview into the matching download, without a second calculation. */
export async function prepareTurnoverWorkbookFile(query: unknown, preview: TurnoverPreview, cache: ReportFileCache = reportFileCache) {
  if (!isStandardTurnoverLayout(preview.params)) return;
  const params = turnoverQuerySchema.parse(query);
  const key = turnoverWorkbookFileKey(params, preview.generation);
  if (!key) return;
  const existing = await cache.open(key);
  if (existing) {
    await existing.handle.close();
    return;
  }
  await cache.put(key, workbookHeaders(params, preview), output => writeTurnoverSampleWorkbook(preview, output));
}

/** Streams a cached file; the headers are sent only once the complete file is open. */
export async function sendTurnoverWorkbookFile(key: string, output: Writable, headers: (values: Record<string, string>) => void, cache: ReportFileCache = reportFileCache) {
  const file = await cache.open(key);
  if (!file) throw new Error("Excel-файл не найден после формирования");
  try {
    headers({ ...file.headers, "Content-Length": String(file.size) });
    await pipeline(file.handle.createReadStream({ autoClose: false }), output);
  } finally {
    await file.handle.close();
  }
}

export async function deliverTurnover(
  kind: "turnover-preview" | "turnover-row" | "turnover-xlsx",
  query: unknown,
  output: Writable,
  headers: (values: Record<string, string>) => void,
  reloadReader = getHistoryReadiness,
  cache: ReportFileCache = reportFileCache
): Promise<TurnoverPreview | undefined> {
  if (kind === "turnover-xlsx") {
    await sendTurnoverWorkbookFile(await buildTurnoverWorkbookFile(query, reloadReader, cache), output, headers, cache);
    return undefined;
  }
  const params = turnoverQuerySchema.parse(query);
  if (kind === "turnover-preview") {
    const preview = await getTurnoverPreview(params, reloadReader);
    headers({});
    await writeReportJson(packTurnoverPreview(preview), output);
    return preview;
  }
  const detail = await getTurnoverRow(params, reloadReader);
  headers({});
  await writeReportJson(detail, output);
  return undefined;
}
