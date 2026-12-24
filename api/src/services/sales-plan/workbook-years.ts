// Yearly tables of the workbook's "Лист2": sales with LFL, and receipts with the average receipt.
import type ExcelJS from "exceljs";
import type { SalesPlanReport } from "./build.js";
import { bold, col, formula, grid, header, money, monthFormat, share100, utcDate } from "./workbook-style.js";

const WIDTH = 27; // name + 12 months × 2 + two totals
const Z = col(26);

/** Two header rows: months over pairs of columns. */
function yearHeader(sheet: ExcelJS.Worksheet, title: string, year: number, pair: [string, string], totals: [string, string]) {
  const months = Array.from({ length: 12 }, (_, i) => utcDate(`${year}-${String(i + 1).padStart(2, "0")}-01`));
  const top = sheet.addRow([title, ...months.flatMap((m) => [m, m]), ...totals]);
  const sub = sheet.addRow(["магазин", ...months.flatMap(() => pair), ...totals]);
  header(top, WIDTH); header(sub, WIDTH);
  for (let c = 2; c <= 25; c += 2) { top.getCell(c).numFmt = monthFormat; sheet.mergeCells(top.number, c, top.number, c + 1); }
  for (const c of [26, 27]) sheet.mergeCells(top.number, c, sub.number, c);
}

function widths(sheet: ExcelJS.Worksheet) {
  sheet.getColumn(1).width = 58;
  for (let c = 2; c <= 25; c++) sheet.getColumn(c).width = 13;
  sheet.getColumn(26).width = 17; sheet.getColumn(27).width = 14;
}

export function addSales(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  addYears(workbook.addWorksheet("Продажи", { views: [{ state: "frozen", xSplit: 1 }] }), "Продажи", report.lfl);
}

export function addYears(sheet: ExcelJS.Worksheet, title: string, years: SalesPlanReport["lfl"]) {
  for (const year of years) {
    yearHeader(sheet, title, year.year, ["шт", "тг"], ["итого", "доля магазина"]);
    const first = sheet.rowCount + 1, last = first + year.stores.length - 1, totalRow = last + 1;
    const moneyCells = (r: number) => year.months.map((_, i) => `${col(3 + 2 * i)}${r}`).join("+");
    for (const s of year.stores) {
      const r = sheet.rowCount + 1;
      const row = sheet.addRow([s.name, ...Array.from({ length: 12 }, (_, i) => [s.units?.[i] || "", s.months[i] || ""]).flat(), formula(moneyCells(r), s.total), formula(`${Z}${r}/(${Z}${totalRow}/100)`, s.share * 100)]);
      grid(row, WIDTH, money); row.getCell(27).numFmt = share100;
    }
    const byMonth = (cells: (i: number) => [ExcelJS.CellValue, ExcelJS.CellValue]) => Array.from({ length: 12 }, (_, i) => i < year.months.length ? cells(i) : ["", ""]).flat();
    const total = sheet.addRow(["Итого", ...byMonth((i) => [year.units ? formula(`SUM(${col(2 + 2 * i)}${first}:${col(2 + 2 * i)}${last})`, year.units.totals[i]!) : "", formula(`SUM(${col(3 + 2 * i)}${first}:${col(3 + 2 * i)}${last})`, year.totals[i]!)]),
      formula(moneyCells(totalRow), year.total), year.totalGrowth === null ? "" : year.totalGrowth * 100]);
    const lflCells = (c: number, i: number) => year.stores.flatMap((s, n) => s.comparable[i] ? [`${col(c)}${first + n}`] : []).join("+") || "0";
    const lfl = sheet.addRow(["LFL итого", ...byMonth((i) => [year.units ? formula(lflCells(2 + 2 * i, i), year.units.lfl[i]!) : "", formula(lflCells(3 + 2 * i, i), year.lfl[i]!)]),
      formula(moneyCells(totalRow + 1), year.lflTotal), year.lflGrowth === null ? "" : year.lflGrowth * 100]);
    for (const row of [total, lfl]) { grid(row, WIDTH, money); row.getCell(27).numFmt = share100; row.font = bold; }
    const change = sheet.addRow(["кэф", ...byMonth((i) => {
      const step = (c: number, values: number[]) => i && values[i - 1]! > 0 ? formula(`(${col(c)}${lfl.number}-${col(c - 2)}${lfl.number})/${col(c - 2)}${lfl.number}*100`, (values[i]! / values[i - 1]! - 1) * 100) : "";
      return [year.units ? step(2 + 2 * i, year.units.lfl) : "", step(3 + 2 * i, year.lfl)];
    })]);
    grid(change, WIDTH, share100);
    if (year.yearChange.some((v) => v !== null)) grid(sheet.addRow([`LFL к ${year.year - 1}, %`, ...byMonth((i) => ["", year.yearChange[i] === null ? "" : year.yearChange[i]! * 100])]), WIDTH, share100);
    const months = sheet.addRow(["доля месяца", ...byMonth((i) => ["", year.total > 0 ? formula(`${col(3 + 2 * i)}${totalRow}/${Z}${totalRow}*100`, year.totals[i]! / year.total * 100) : ""])]);
    grid(months, WIDTH, share100);
    if (year.comparableGrowth !== null) grid(sheet.addRow([`LFL к ${year.year - 1} при одинаковом составе магазинов, %`, year.comparableGrowth * 100]), 2, share100);
    sheet.addRow([]);
  }
  widths(sheet);
}

/** `workbook` counts receipts the way the file does (distinct amounts), `actual` counts every receipt. */
export function addChecks(workbook: ExcelJS.Workbook, years: NonNullable<SalesPlanReport["checks"]>, mode: "actual" | "workbook") {
  const sheet = workbook.addWorksheet(mode === "workbook" ? "Чеки" : "Чеки (все)", { views: [{ state: "frozen", xSplit: 1 }] });
  sheet.addRow([mode === "workbook" ? "Как в исходной таблице: шт — число разных сумм чеков за месяц." : "Каждый проведённый чек продажи."]);
  for (const year of years) {
    const view = year[mode];
    yearHeader(sheet, "Чеки", year.year, ["шт", "средний чек"], ["итого шт", "Средний чек за год"]);
    const line = (name: string, row: typeof view.total) => {
      const added = sheet.addRow([name, ...Array.from({ length: 12 }, (_, i) => [row.counts[i] || "", row.averages[i] ?? ""]).flat(), row.count, row.average ?? ""]);
      grid(added, WIDTH, money); return added;
    };
    for (const s of view.stores) line(s.name, s);
    const total = line("Итого", view.total); total.font = bold;
    line("LFL итого", view.lfl).font = bold;
    const step = (c: number, values: (number | null)[], i: number) => i && values[i] && values[i - 1] ? formula(`(${col(c)}${total.number}-${col(c - 2)}${total.number})/${col(c - 2)}${total.number}*100`, (values[i]! / values[i - 1]! - 1) * 100) : "";
    grid(sheet.addRow(["кэф", ...year.months.flatMap((_, i) => [step(2 + 2 * i, view.total.counts, i), step(3 + 2 * i, view.total.averages, i)])]), WIDTH, share100);
    const monthly = view.monthlyGrowth, share = (v: number | null | undefined) => v === null || v === undefined ? "" : v * 100;
    if (monthly) grid(sheet.addRow([`LFL к ${year.year - 1}, %`, ...year.months.flatMap((_, i) => [share(monthly.counts[i]), share(monthly.averages[i])])]), WIDTH, share100);
    if (view.countGrowth !== null) grid(sheet.addRow([`LFL: чеки к ${year.year - 1}, %`, view.countGrowth * 100]), 2, share100);
    if (view.averageGrowth !== null) grid(sheet.addRow([`LFL: средний чек к ${year.year - 1}, %`, view.averageGrowth * 100]), 2, share100);
    sheet.addRow([]);
  }
  widths(sheet);
}
