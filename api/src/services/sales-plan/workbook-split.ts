// Separate sheets of the stores ("точки") and the call center: plan, plan against fact, plan by day.
import type ExcelJS from "exceljs";
import type { SalesPlanReport } from "./build.js";
import { periodOf, periodRange } from "./calc.js";
import type { SplitPart, SplitReport } from "./split.js";
import { bold, col, dayFormat, formula, grid, header, money, orange, utcDate } from "./workbook-style.js";

const PARTS = [["points", "точки"], ["calls", "колл-центр"]] as const;
type PartKey = (typeof PARTS)[number][0];
const PERIODS = [0, 1, 2] as const;
const percent1 = "0.0%";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const totalOf = (split: SplitReport, key: PartKey, pick: (part: SplitPart) => number | null) => sum(split.stores.map((s) => pick(s[key]) ?? 0));

export function addSplit(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const { split } = report;
  if (!split?.stores.length) return;
  addPlans(workbook, report, split);
  if (report.factThrough) for (const [key, name] of PARTS) addFact(workbook, report.factThrough, split, key, name);
}

/** Store plan = points + call center, then the ten-day periods of both. */
function addPlans(workbook: ExcelJS.Workbook, report: SalesPlanReport, split: SplitReport) {
  const sheet = workbook.addWorksheet("План точки и колл-центр", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  const ranges = PERIODS.map((p) => periodRange(p, report.daysInMonth));
  const heads = ["магазин", `план магазина на ${report.month}`, "план колл-центр", "план точки", "доля колл-центра", ...PARTS.flatMap(([, name]) => ranges.map(([from, to]) => `${name} с ${from} по ${to}`))];
  header(sheet.addRow(heads), heads.length, 48);
  for (const s of split.stores) {
    const r = sheet.rowCount + 1;
    const row = sheet.addRow([s.name, s.plan, s.calls.plan, formula(`B${r}-C${r}`, s.points.plan), s.plan > 0 ? formula(`C${r}/B${r}`, s.calls.plan / s.plan) : "", ...PARTS.flatMap(([key]) => s[key].periods)]);
    grid(row, heads.length, money); row.getCell(5).numFmt = percent1;
  }
  const last = sheet.rowCount, r = last + 1, total = (c: number, value: number) => formula(`SUM(${col(c)}2:${col(c)}${last})`, value);
  const plan = sum(split.stores.map((s) => s.plan)), calls = totalOf(split, "calls", (p) => p.plan);
  const row = sheet.addRow(["Итого", total(2, plan), total(3, calls), total(4, totalOf(split, "points", (p) => p.plan)), plan > 0 ? formula(`C${r}/B${r}`, calls / plan) : "",
    ...PARTS.flatMap(([key], k) => PERIODS.map((p) => total(6 + k * 3 + p, totalOf(split, key, (part) => part.periods[p]))))]);
  grid(row, heads.length, money); row.getCell(5).numFmt = percent1; row.font = bold;
  [58, 18, 18, 18, 12, 16, 16, 16, 16, 16, 16].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

function addFact(workbook: ExcelJS.Workbook, through: string, split: SplitReport, key: PartKey, name: string) {
  const sheet = workbook.addWorksheet(`План-факт ${name}`, { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  const line = (label: string, month: ExcelJS.CellValue, planCell: ExcelJS.CellValue, factCell: ExcelJS.CellValue, plan: number, actual: number, monthPlan: number | null) => {
    const r = sheet.rowCount + 1;
    const row = sheet.addRow([label, month, planCell, factCell, formula(`D${r}-C${r}`, actual - plan), plan > 0 ? formula(`D${r}/C${r}`, actual / plan) : "", ...(monthPlan === null ? [] : [monthPlan > 0 ? formula(`D${r}/B${r}`, actual / monthPlan) : ""])]);
    grid(row, monthPlan === null ? 6 : 7, money); row.getCell(6).numFmt = percent1; if (monthPlan !== null) row.getCell(7).numFmt = percent1;
    return row;
  };
  header(sheet.addRow([`${name}: магазин`, "план на месяц", `план по ${through}`, `факт по ${through}`, "отклонение", "выполнение", "выполнено от месяца"]), 7, 32);
  for (const s of split.stores) { const p = s[key], plan = p.planToDate ?? 0, actual = p.actual ?? 0; line(s.name, p.plan, plan, actual, plan, actual, p.plan); }
  const last = sheet.rowCount, total = (c: string, value: number) => formula(`SUM(${c}2:${c}${last})`, value);
  const month = totalOf(split, key, (p) => p.plan), plan = totalOf(split, key, (p) => p.planToDate), actual = totalOf(split, key, (p) => p.actual);
  line("Итого", total("B", month), total("C", plan), total("D", actual), plan, actual, month).font = bold;
  sheet.addRow([]);
  header(sheet.addRow([`${name}: все магазины по дням`, "", "план", "факт", "отклонение", "выполнение"]), 6, 20);
  split.dates.forEach((date, i) => {
    if (split.stores[0]![key].days[i]!.actual === null) return;
    const dayPlan = totalOf(split, key, (p) => p.days[i]!.plan), fact = totalOf(split, key, (p) => p.days[i]!.actual);
    line(date, "", dayPlan, fact, dayPlan, fact, null);
  });
  [58, 18, 18, 18, 18, 13, 16].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

/** One row per store, a column per day, an orange total after each ten-day period; below it the same table of the fact. */
export function addSplitDays(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const { split, factThrough } = report;
  if (!split?.stores.length) return;
  const n = report.daysInMonth, days = Array.from({ length: n }, (_, i) => i + 1);
  const dayColumn = (day: number) => 1 + day + periodOf(day), periodColumn = (p: 0 | 1 | 2) => dayColumn(periodRange(p, n)[1]) + 1, width = periodColumn(2) + 1;
  for (const [key, name] of PARTS) {
    const sheet = workbook.addWorksheet(`По дням ${name}`, { views: [{ state: "frozen", xSplit: 1 }] });
    const table = (title: string, value: (part: SplitPart, day: number) => number | null) => {
      const head = sheet.addRow([title]);
      header(head, width, 32);
      for (const d of days) { const cell = head.getCell(dayColumn(d)); cell.value = utcDate(split.dates[d - 1]!); cell.numFmt = dayFormat; }
      for (const p of PERIODS) { const [from, to] = periodRange(p, n); head.getCell(periodColumn(p)).value = `с ${from} по ${to}`; }
      head.getCell(width).value = "итого";
      const first = sheet.rowCount + 1;
      const line = (label: string, cell: (day: number) => ExcelJS.CellValue, of: (day: number) => number | null) => {
        const row = sheet.addRow([label]), r = row.number;
        for (const d of days) if (of(d) !== null) row.getCell(dayColumn(d)).value = cell(d);
        for (const p of PERIODS) {
          const [from, to] = periodRange(p, n), c = row.getCell(periodColumn(p));
          c.value = formula(`SUM(${col(dayColumn(from))}${r}:${col(dayColumn(to))}${r})`, sum(days.slice(from - 1, to).map((d) => of(d) ?? 0)));
        }
        row.getCell(width).value = formula(PERIODS.map((p) => `${col(periodColumn(p))}${r}`).join("+"), sum(days.map((d) => of(d) ?? 0)));
        grid(row, width, money); for (const p of PERIODS) row.getCell(periodColumn(p)).fill = orange;
        return row;
      };
      for (const s of split.stores) line(s.name, (d) => value(s[key], d), (d) => value(s[key], d));
      const last = sheet.rowCount, all = (d: number) => value(split.stores[0]![key], d) === null ? null : totalOf(split, key, (part) => value(part, d));
      line("Итого", (d) => formula(`SUM(${col(dayColumn(d))}${first}:${col(dayColumn(d))}${last})`, all(d) ?? 0), all).font = bold;
      sheet.addRow([]);
    };
    table(`План ${name} на ${report.month}`, (part, d) => part.days[d - 1]!.plan);
    if (factThrough) table(`Факт ${name} по ${factThrough}`, (part, d) => part.days[d - 1]!.actual);
    sheet.getColumn(1).width = 58;
    for (let c = 2; c <= width; c++) sheet.getColumn(c).width = 13;
  }
}
