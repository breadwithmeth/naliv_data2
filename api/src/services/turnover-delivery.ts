import type { Writable } from "node:stream";
import { writeReportJson } from "../lib/report-json.js";
import { getTurnoverPreview, getTurnoverReport, getTurnoverRow, turnoverQuerySchema, turnoverWorkbookQuerySchema } from "./turnover.js";
import { writeTurnoverWorkbook } from "./turnover-workbook.js";
import { getReloadReadiness } from "./reload-readiness.js";

export async function deliverTurnover(
  kind: "turnover-preview" | "turnover-row" | "turnover-xlsx",
  query: unknown,
  output: Writable,
  headers: (values: Record<string, string>) => void,
  reloadReader = getReloadReadiness
): Promise<void> {
  if (kind === "turnover-xlsx") {
    const { summaryLayout, ...params } = turnoverWorkbookQuerySchema.parse(query);
    const report = await getTurnoverReport(params, reloadReader);
    const filename = `turnover_${params.from}_${report.params.to}.xlsx`;
    headers({
      "X-Report-Rows": String(report.summary.rowCount),
      "X-Report-Generated-At": report.generatedAt,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    });
    await writeTurnoverWorkbook(report, output, summaryLayout);
    return;
  }

  const params = turnoverQuerySchema.parse(query);
  const report = kind === "turnover-preview" ? await getTurnoverPreview(params, reloadReader) : await getTurnoverRow(params, reloadReader);
  headers({});
  await writeReportJson(report, output);
}
