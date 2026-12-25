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
const cached = (cell: ExcelJS.Cell) => cell.type === ExcelJS.ValueType.Formula ? cell.result ?? "" : cell.value;
export type Line = Record<string, ExcelJS.CellValue | ExcelJS.CellFormulaValue["result"]>;
/** The filterable table of a sheet by heading, with the totals and notes that follow it. */
export function table(workbook: ExcelJS.Workbook, name = "Компенсации") {
  const sheet = workbook.getWorksheet(name)!;
  const labels = (sheet.getRow(1).values as string[]).slice(1);
  const filter = sheet.autoFilter as string;
  const end = Number(/^A1:[A-Z]+(\d+)$/.exec(filter)![1]);
  const line = (row: ExcelJS.Row): Line => Object.fromEntries(labels.map((label, index) => [label, cached(row.getCell(index + 1))]));
  const body = Array.from({ length: end - 1 }, (_, index) => sheet.getRow(index + 2));
  const rest = rows(sheet).filter(row => row.number > end);
  const amount = labels.findIndex(label => /^(Компенсация|Сумма продаж нетто), ₸$/.test(label)) + 1;
  const total = (row: ExcelJS.Row) => [row.getCell(1).value, cached(row.getCell(5)), cached(row.getCell(amount)), cached(row.getCell(labels.length))];
  const section = (title: string) => {
    const start = rest.findIndex(row => row.getCell(1).value === title) + 1;
    if (!start) return [];
    const found = [];
    for (let i = start; i < rest.length && rest[i]!.number === rest[start]!.number + i - start; i++) found.push(total(rest[i]!));
    return found;
  };
  const overall = rest.find(row => row.getCell(1).value === "ИТОГО");
  return { sheet, labels, body, lines: body.map(line), overall: overall && total(overall),
    stores: section("Итоги по магазинам"), activities: section("Итоги по акциям"),
    text: rest.map(row => String(row.getCell(1).value ?? "")).join("\n") };
}
export const diagnostics = (workbook: ExcelJS.Workbook) => rows(workbook.getWorksheet("Диагностика")!);
