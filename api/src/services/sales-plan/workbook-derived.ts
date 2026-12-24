// Plan of receipts and the call center sheet.
import type ExcelJS from "exceljs";
import type { NamedPlan, SalesPlanReport } from "./build.js";
import { bold, col, formula, grid, header, money, percent, share100 } from "./workbook-style.js";
import { addYears } from "./workbook-years.js";

const percent1 = "0.0%";

/** Network line, then the stores; `perUnit` adds the average receipt the sales plan needs. */
export function addDerivedPlan(sheet: ExcelJS.Worksheet, report: SalesPlanReport, plan: NamedPlan, title: string, perUnit: boolean) {
  const window = `${report.network.windowMonths[0] ?? ""} – ${report.network.windowMonths.at(-1) ?? ""}`;
  header(sheet.addRow([title, `LFL ${window}`, "прирост", "итого с приростом", "доля месяца", "план LFL", "LFL к прошлому году"]), 7, 32);
  const top = sheet.rowCount + 1;
  const net = sheet.addRow(["Магазины LFL", plan.windowSum, plan.growth, formula(`B${top}*(1+C${top})`, plan.windowSum * (1 + plan.growth)), plan.monthShare, formula(`D${top}*E${top}`, plan.target), plan.yearGrowth ?? ""]);
  grid(net, 7, money); for (const c of [3, 5, 7]) net.getCell(c).numFmt = percent;
  sheet.addRow([]);
  const fact = !!report.factThrough;
  const heads = ["магазин", report.baseMonths[0]!, `итого ${window}`, "прирост к прошлому году", "доля магазина", "план", ...(perUnit ? ["средний чек по плану"] : []), ...(fact ? [`план по ${report.factThrough}`, `факт по ${report.factThrough}`, "выполнение"] : [])];
  header(sheet.addRow(heads), heads.length, 32);
  const first = sheet.rowCount + 1;
  for (const s of plan.stores) {
    const r = sheet.rowCount + 1, sales = report.stores.find((x) => x.key === s.key)?.plan ?? 0;
    const row = sheet.addRow([s.name, s.base, s.window, s.yearGrowth ?? "", s.isNew ? "" : s.share * 100, s.isNew ? s.plan ?? "" : formula(`F$${top}*E${r}/100`, s.plan ?? 0),
      ...(perUnit ? [s.plan ? sales / s.plan : ""] : []), ...(fact ? [s.planToDate ?? "", s.actual ?? "", s.planToDate ? (s.actual ?? 0) / s.planToDate : ""] : [])]);
    grid(row, heads.length, money); row.getCell(4).numFmt = percent; row.getCell(5).numFmt = share100; if (fact) row.getCell(heads.length).numFmt = percent1;
  }
  const last = sheet.rowCount, r = last + 1, sum = (pick: (s: NamedPlan["stores"][number]) => number | null) => plan.stores.reduce((a, s) => a + (pick(s) ?? 0), 0);
  const total = (c: string, value: number) => last >= first ? formula(`SUM(${c}${first}:${c}${last})`, value) : 0;
  const withPlan = plan.stores.filter((s) => s.plan), sales = withPlan.reduce((a, s) => a + (report.stores.find((x) => x.key === s.key)?.plan ?? 0), 0);
  const at = perUnit ? ["H", "I"] : ["G", "H"], toDate = sum((s) => s.planToDate), actual = sum((s) => s.actual);
  const row = sheet.addRow(["Итого", total("B", sum((s) => s.base)), total("C", sum((s) => s.window)), "", "", total("F", plan.plan), ...(perUnit ? [plan.plan > 0 ? sales / plan.plan : ""] : []),
    ...(fact ? [total(at[0]!, toDate), total(at[1]!, actual), toDate > 0 ? formula(`${at[1]}${r}/${at[0]}${r}`, actual / toDate) : ""] : [])]);
  grid(row, heads.length, money); row.font = bold; if (fact) row.getCell(heads.length).numFmt = percent1;
  sheet.addRow([]);
}

export function addChecksPlan(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  if (!report.checksPlan) return;
  const sheet = workbook.addWorksheet("План по чекам", { views: [{ state: "frozen", xSplit: 1 }] });
  addDerivedPlan(sheet, report, report.checksPlan, `План чеков на ${report.month}, шт`, true);
  [58, 18, 18, 18, 14, 16, 18, 16, 16, 13].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

export function addCallCenter(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  if (!report.callCenter) return;
  const sheet = workbook.addWorksheet("Колл-центр", { views: [{ state: "frozen", xSplit: 1 }] });
  sheet.addRow([`Оплаченные заказы покупателей по ${report.callCenter.through ?? ""}. Это чеки магазинов: они уже входят в план магазинов.`]);
  addDerivedPlan(sheet, report, report.callCenter.plan, `План заказов на ${report.month}, тг`, false);
  addYears(sheet, "Заказы", report.callCenter.years);
}

/** Stores without the call center: plan, and fact once the month has one. */
export function addHall(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const { hall, factThrough: through } = report;
  if (!hall?.stores.length) return;
  const sheet = workbook.addWorksheet("План-факт без колл-центра", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  const heads = ["магазин", "план магазина", "из него колл-центр", "план без колл-центра", ...(through ? [`план без колл-центра по ${through}`, `факт магазина по ${through}`, "из него колл-центр", "факт без колл-центра", "отклонение", "выполнение"] : [])];
  header(sheet.addRow(heads), heads.length, 48);
  const add = (values: ExcelJS.CellValue[]) => { const row = sheet.addRow(values); grid(row, heads.length, money); if (through) row.getCell(10).numFmt = percent1; return row; };
  /** Hall fact, deviation and completion from columns E–G of row `r`. */
  const compared = (r: number, plan: number, actual: number) => [formula(`F${r}-G${r}`, actual), formula(`H${r}-E${r}`, actual - plan), plan > 0 ? formula(`H${r}/E${r}`, actual / plan) : ""];
  for (const s of hall.stores) {
    const r = sheet.rowCount + 1, plan = s.planToDate ?? 0, actual = s.actual ?? 0, call = s.callActual ?? 0;
    add([s.name, s.plan, s.callPlan, formula(`B${r}-C${r}`, s.hallPlan), ...(through ? [plan, actual + call, call, ...compared(r, plan, actual)] : [])]);
  }
  const last = sheet.rowCount, r = last + 1, sum = (pick: (s: NonNullable<SalesPlanReport["hall"]>["stores"][number]) => number | null) => hall.stores.reduce((a, s) => a + (pick(s) ?? 0), 0);
  const total = (c: number, value: number) => formula(`SUM(${col(c)}2:${col(c)}${last})`, value);
  add(["Итого", total(2, sum((s) => s.plan)), total(3, sum((s) => s.callPlan)), total(4, sum((s) => s.hallPlan)),
    ...(through ? [total(5, sum((s) => s.planToDate)), total(6, sum((s) => (s.actual ?? 0) + (s.callActual ?? 0))), total(7, sum((s) => s.callActual)), ...compared(r, sum((s) => s.planToDate), sum((s) => s.actual))] : [])]).font = bold;
  if (through) {
    sheet.addRow([]);
    header(sheet.addRow(["вся сеть без колл-центра по дням", "план", "факт", "отклонение", "выполнение"]), 5, 20);
    for (const d of hall.days) {
      if (d.actual === null) continue;
      const n = sheet.rowCount + 1, row = sheet.addRow([d.date, d.plan, d.actual, formula(`C${n}-B${n}`, d.actual - d.plan), d.plan > 0 ? formula(`C${n}/B${n}`, d.actual / d.plan) : ""]);
      grid(row, 5, money); row.getCell(5).numFmt = percent1;
    }
  }
  [58, 18, 18, 18, 18, 18, 18, 18, 18, 13].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}
