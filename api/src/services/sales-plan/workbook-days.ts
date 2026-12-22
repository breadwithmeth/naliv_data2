// Sheet "По дням" of the workbook: the same month of the previous years day by day, their shares, the average and the plan.
import type ExcelJS from "exceljs";
import type { SalesPlanReport } from "./build.js";
import { periodOf, periodRange, type PeriodIndex } from "./calc.js";
import { bold, border, col, dayFormat, formula, grid, money, orange, share100, utcDate } from "./workbook-style.js";

/** Columns: name, two per day, one total after each ten-day period, grand total. */
const moneyColumn = (day: number) => 1 + 2 * day + periodOf(day);
const periodColumn = (period: PeriodIndex, n: number) => moneyColumn(periodRange(period, n)[1]) + 1;
const PERIODS = [0, 1, 2] as const;

export function addDays(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const n = report.daysInMonth, width = periodColumn(2, n) + 1, days = Array.from({ length: n }, (_, i) => i + 1);
  const sheet = workbook.addWorksheet("По дням", { views: [{ state: "frozen", xSplit: 1 }] });
  const factDays = report.factThrough ? Number(report.factThrough.slice(8, 10)) : 0;
  const cells = (period: PeriodIndex, r: number) => days.filter((d) => periodOf(d) === period).map((d) => `${col(moneyColumn(d))}${r}`).join("+");
  const dates = (month: string) => {
    const row = sheet.addRow([]);
    for (const d of days) {
      const c = moneyColumn(d) - 1, date = utcDate(`${month}-${String(d).padStart(2, "0")}`);
      row.getCell(c).value = date.getUTCMonth() + 1 === Number(month.slice(5)) ? date : "";
      sheet.mergeCells(row.number, c, row.number, c + 1);
    }
    row.getCell(width).value = "итого";
    grid(row, width, dayFormat); row.eachCell((cell) => { cell.alignment = { horizontal: "center" }; });
    return row;
  };
  const paint = (row: ExcelJS.Row) => { for (const p of PERIODS) row.getCell(periodColumn(p, n)).fill = orange; };

  for (const s of report.stores) {
    sheet.addRow([s.name]).font = { bold: true, size: 14 };
    for (const year of s.baseYears) {
      dates(year.month);
      const sub = sheet.addRow(["Магазин"]);
      for (const d of days) { sub.getCell(moneyColumn(d) - 1).value = "шт"; sub.getCell(moneyColumn(d)).value = "тг"; }
      grid(sub, width);
      const at = new Map(year.days.map((d) => [d.day, d]));
      const period = (p: PeriodIndex) => year.days.filter((d) => periodOf(d.day) === p).reduce((a, d) => a + d.revenue, 0);
      const total = period(0) + period(1) + period(2);
      const row = sheet.addRow([s.baseScope === "network" ? "Вся сеть (магазин новый)" : s.name]), r = row.number;
      const share = sheet.addRow(["доля дня"]), yard = sheet.addRow(["по трем меркам"]);
      const T = `${col(width)}${r}`;
      for (const d of days) {
        const sale = at.get(d), c = moneyColumn(d), p = periodOf(d);
        if (!sale) continue;
        row.getCell(c - 1).value = sale.qty; row.getCell(c).value = sale.revenue;
        if (total > 0) share.getCell(c).value = formula(`${col(c)}${r}/${T}*100`, sale.revenue / total * 100);
        if (period(p) > 0) yard.getCell(c).value = formula(`${col(c)}${r}/${col(periodColumn(p, n))}${r}*100`, sale.revenue / period(p) * 100);
      }
      for (const p of PERIODS) {
        const c = periodColumn(p, n);
        row.getCell(c).value = formula(cells(p, r), period(p));
        if (total > 0) yard.getCell(c).value = formula(`${col(c)}${r}/${T}*100`, period(p) / total * 100);
      }
      row.getCell(width).value = formula(PERIODS.map((p) => `${col(periodColumn(p, n))}${r}`).join("+"), total);
      grid(row, width, money); grid(share, width, share100); grid(yard, width, share100); paint(row); paint(yard);
      sheet.addRow([]);
    }
    // The average is the figure the plan is spread with: rounded to 0.01% and brought back to 100% inside each period.
    const target = dates(report.month);
    const average = sheet.addRow(["Среднее"]), plan = sheet.addRow([`План на ${report.month}`]);
    const fact = factDays ? sheet.addRow([`Факт по ${report.factThrough}`]) : null, done = fact ? sheet.addRow(["Выполнение, %"]) : null;
    const summary = (fact ? target.number + 5 : target.number + 3) + 1; // row "План" of the small table below
    for (const d of s.days) {
      const c = moneyColumn(d.day);
      average.getCell(c).value = d.dayShare * 100;
      plan.getCell(c).value = formula(`$C$${summary + 1 + d.period}*${col(c)}${average.number}/100`, d.plan);
      if (fact && done && d.actual !== null) {
        fact.getCell(c).value = d.actual;
        if (d.plan > 0) done.getCell(c).value = formula(`${col(c)}${fact.number}/${col(c)}${plan.number}*100`, d.actual / d.plan * 100);
      }
    }
    for (const p of s.periods) {
      const c = periodColumn(p.period, n);
      average.getCell(c).value = p.share * 100;
      plan.getCell(c).value = formula(cells(p.period, plan.number), p.plan);
      if (fact && p.actual !== null) fact.getCell(c).value = p.actual;
    }
    plan.getCell(width).value = formula(PERIODS.map((p) => `${col(periodColumn(p, n))}${plan.number}`).join("+"), s.plan);
    if (fact && s.fact) fact.getCell(width).value = s.fact.actual;
    grid(average, width, share100); grid(plan, width, money); paint(average); paint(plan); plan.font = bold;
    if (fact) grid(fact, width, money); if (done) grid(done, width, share100);
    while (sheet.rowCount < summary - 1) sheet.addRow([]).commit();
    const head = sheet.getRow(summary); head.getCell(1).value = "План"; head.getCell(2).value = s.plan;
    for (const p of s.periods) {
      const row = sheet.getRow(summary + 1 + p.period);
      row.getCell(1).value = `с ${p.fromDay} по ${p.toDay}`;
      row.getCell(2).value = formula(`${col(periodColumn(p.period, n))}${average.number}`, p.share * 100);
      row.getCell(3).value = formula(`$B$${summary}*B${row.number}/100`, p.plan);
    }
    for (let r = summary; r <= summary + 3; r++) for (const c of [1, 2, 3]) { const cell = sheet.getCell(r, c); cell.border = border; if (c > 1) cell.numFmt = c === 2 && r > summary ? share100 : money; }
    sheet.getRow(summary + 5).getCell(1).value = "";
  }
  sheet.getColumn(1).width = 44;
  for (let c = 2; c <= width; c++) sheet.getColumn(c).width = 12;
}
