import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import { writeMarketingCompensationWorkbook } from "../src/services/marketing-compensation-workbook.js";
import type {
  CompensationRow, CompensationTotals, MarketingCompensationReport
} from "../src/services/marketing-compensation-types.js";

export const complete = (compensation: number): CompensationTotals => ({
  compensation, knownCompensation: compensation, incompleteRows: 0
});
export function item(overrides: Partial<CompensationRow> = {}): CompensationRow {
  return {
    itemKey: "same-item", characteristicKey: "characteristic", name: "=1+1", barcode: "000123",
    price: 631, discountPct: 20, unitCompensation: 126.2, quantity: 2, compensation: 252.4,
    from: "2026-09-01", to: "2026-09-16", issues: [], ...overrides
  };
}
export function fixture(): MarketingCompensationReport {
  return {
    from: "2026-09-01", to: "2026-10-01", activityKey: null, calculationMode: "retail-rule", issues: [], totals: complete(366.2),
    coverage: { status: "verified", requestedFrom: "2026-09-01", requestedToExclusive: "2026-10-01", from: "2026-09-01", toExclusive: "2026-10-01" },
    activities: [
      {
        key: "activity-a", name: "Маркетинг А", number: "001", startsOn: "2026-08-25", endsOn: "2026-09-15",
        from: "2026-09-01", to: "2026-09-16", issues: [], totals: complete(126.2), branches: [
          { key: "branch-a", name: "Филиал А", hasSales: true, hasReturns: false, rows: [item()], totals: complete(252.4), issues: [] },
          { key: "branch-b", name: "Филиал Б", hasSales: false, hasReturns: true, rows: [item({ quantity: -1, compensation: -126.2 })], totals: complete(-126.2), issues: [] }
        ]
      },
      {
        key: "activity-b", name: "Маркетинг Б", number: null, startsOn: "2026-09-15", endsOn: "2026-10-05",
        from: "2026-09-15", to: "2026-10-01", issues: [], totals: complete(240), branches: [
          {
            key: "branch-a", name: "Филиал А", hasSales: true, hasReturns: false, rows: [item({
              price: 800, discountPct: 10, unitCompensation: 80, quantity: 3, compensation: 240,
              from: "2026-09-15", to: "2026-10-01"
            })], totals: complete(240), issues: []
          }
        ]
      }
    ]
  };
}
export async function load(report: MarketingCompensationReport): Promise<ExcelJS.Workbook> {
  const output = new PassThrough();
  const [, bytes] = await Promise.all([writeMarketingCompensationWorkbook(report, output), buffer(output)]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  return workbook;
}
export function rows(sheet: ExcelJS.Worksheet): ExcelJS.Row[] {
  const result: ExcelJS.Row[] = [];
  sheet.eachRow(row => result.push(row));
  return result;
}
export function values(row: ExcelJS.Row): ExcelJS.CellValue[] {
  return Array.from({ length: 7 }, (_, index) => row.getCell(index + 1).value);
}
export function unavailable(cell: ExcelJS.Cell) {
  assert.equal(cell.type, ExcelJS.ValueType.String);
  assert.equal(cell.value, "Нет данных");
}
export function noteText(cell: ExcelJS.Cell): string {
  const note = cell.note;
  return typeof note === "string" ? note : note?.texts?.map(part => part.text ?? "").join("") ?? "";
}
