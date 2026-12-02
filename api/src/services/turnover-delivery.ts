import type { Writable } from "node:stream";
import { writeReportJson } from "../lib/report-json.js";
import { getTurnoverPreview, getTurnoverReport, getTurnoverRow, turnoverQuerySchema } from "./turnover.js";
import { writeTurnoverWorkbook } from "./turnover-workbook.js";
import { readReloadReadiness } from "./reload-readiness.js";
import { createTurnoverMonthReader, turnoverMonthItemQuery } from "./turnover-month.js";

const month = createTurnoverMonthReader({
  directory: process.env.TURNOVER_MONTH_DIRECTORY,
  manifestSha256: process.env.TURNOVER_MONTH_MANIFEST_SHA256,
  generation: async () => {
    const readiness = await readReloadReadiness();
    return readiness.status === "ready" ? readiness.binding : null;
  }
});

export async function deliverTurnover(
  kind: "turnover-preview" | "turnover-row" | "turnover-xlsx" | "turnover-month-item",
  query: unknown,
  output: Writable,
  headers: (values: Record<string, string>) => void,
  options: { customNorms?: boolean; expectedGeneration?: string } = {}
): Promise<void> {
  if (kind === "turnover-month-item") {
    const detail = await month.item(turnoverMonthItemQuery.parse(query));
    headers({ "Content-Type": "application/json; charset=utf-8" });
    await writeReportJson(detail, output);
    return;
  }
  const params = turnoverQuerySchema.parse(query);
  if (kind === "turnover-preview") {
    const prepared = await month.summary(params, options.customNorms);
    if (prepared) {
      headers({ "Content-Type": "application/json; charset=utf-8" });
      await writeReportJson(prepared, output);
      return;
    }
  }
  if (kind === "turnover-xlsx") {
    const prepared = await month.workbook(params, options.customNorms, options.expectedGeneration);
    if (prepared) {
      headers({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="turnover-2026-11.xlsx"' });
      output.end(prepared);
      return;
    }
    const report = await getTurnoverReport(params);
    const filename = `turnover_${params.from}_${report.params.to}.xlsx`;
    headers({
      "X-Report-Rows": String(report.summary.rowCount),
      "X-Report-Generated-At": report.generatedAt,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    });
    await writeTurnoverWorkbook(report, output);
    return;
  }

  const report = kind === "turnover-preview" ? await getTurnoverPreview(params) : await getTurnoverRow(params);
  headers({});
  await writeReportJson(report, output);
}
