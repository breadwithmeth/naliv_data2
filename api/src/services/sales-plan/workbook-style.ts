// Look of the "Расчет плана продаж" workbook: Calibri 11, orange headers, thin black grid.
import type ExcelJS from "exceljs";

export const money = "#,##0", percent = "0.00%", share100 = "0.00", monthFormat = "mmm-yy", dayFormat = "dd/mm/yyyy (ddd)";
export const bold = { bold: true } as const;
export const orange: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFF6600" } };
const line = { style: "thin", color: { argb: "FF000000" } } as const;
export const border: Partial<ExcelJS.Borders> = { top: line, left: line, bottom: line, right: line };

/** Letters of a 1-based column. */
export function col(n: number): string { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; }
export const utcDate = (day: string) => new Date(`${day}T00:00:00Z`);
export const formula = (text: string, result: number): ExcelJS.CellFormulaValue => ({ formula: text, result, date1904: false });

/** Thin grid over the first `columns` cells of a row, with a number format from column `from` on. */
export function grid(row: ExcelJS.Row, columns: number, numFmt?: string, from = 2) {
  for (let c = 1; c <= columns; c++) { const cell = row.getCell(c); cell.border = border; if (numFmt && c >= from) cell.numFmt = numFmt; }
}

export function header(row: ExcelJS.Row, columns: number, height?: number) {
  for (let c = 1; c <= columns; c++) { const cell = row.getCell(c); cell.border = border; cell.fill = orange; cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }; }
  if (height) row.height = height;
}
