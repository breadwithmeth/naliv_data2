import ExcelJS from "exceljs";
import type { Writable } from "node:stream";
import type { SalesPlanReport } from "./build.js";
import { addDays } from "./workbook-days.js";
import { addCallCenter, addChecksPlan } from "./workbook-derived.js";
import { addSplit, addSplitDays } from "./workbook-split.js";
import { addChecks, addSales } from "./workbook-years.js";
import { bold, border, col, formula, grid, header, money, percent, share100 } from "./workbook-style.js";

const planLabel = { computed: "расчёт", recent: "новый: прошлый месяц + прирост сети", pace: "новый: предварительно", manual: "вручную", none: "введите план вручную" } as const;
const percent1 = "0.0%";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Sheets repeat the layout of the "Расчет плана продаж" workbook; the plan of all stores comes first. */
export async function writeSalesPlanWorkbook(report: SalesPlanReport, output: Writable): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Naliv";
  addPlan(workbook, report);
  addPlanFact(workbook, report);
  addSplit(workbook, report);
  addSales(workbook, report);
  addChecksPlan(workbook, report);
  if (report.checks) { addChecks(workbook, report.checks, "workbook"); addChecks(workbook, report.checks, "actual"); }
  addDays(workbook, report);
  addSplitDays(workbook, report);
  addGroups(workbook, report);
  addPurchase(workbook, report, "month");
  addPurchase(workbook, report, "year");
  addCallCenter(workbook, report);
  await workbook.xlsx.write(output);
}

function addPlan(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const sheet = workbook.addWorksheet("План", { views: [{ state: "frozen", ySplit: 6, xSplit: 1 }] });
  const net = report.network, first = 7, last = first + report.stores.length - 1;
  const fresh = report.stores.filter((s) => s.isNew), pick = (of: (s: SalesPlanReport["stores"][number]) => number, from = report.stores) => sum(from.map(of));
  header(sheet.addRow([`План на ${report.month}`, `итого ${net.windowMonths[0] ?? ""} – ${net.windowMonths.at(-1) ?? ""}`, "рост", "итого с ростом", "доля месяца", "план"]), 6, 32);
  const lines = [
    sheet.addRow([`Магазины LFL (${net.lflStores})`, net.windowSales, 1 + net.growth, formula("B2*C2", net.grownSales), net.monthShare, formula("D2*E2", net.target)]),
    sheet.addRow([`Новые магазины (${fresh.length})`, pick((s) => s.windowSales, fresh), "", "", "", pick((s) => s.plan, fresh)]),
    sheet.addRow([`Вся сеть (${report.stores.length})`, formula("B2+B3", net.windowSales + pick((s) => s.windowSales, fresh)), "", "", "", report.stores.length ? formula(`E${last + 1}`, net.plan) : 0])
  ];
  for (const row of lines) grid(row, 6, money);
  lines[0]!.getCell(3).numFmt = "0.00"; lines[0]!.getCell(5).numFmt = percent; lines[2]!.font = bold;
  sheet.addRow([]);
  const heads = ["магазин", `продажи ${report.baseMonths[0]}`, "итого за период", "доля магазина", "план", "как получен план", "с 1 по 10", "с 11 по 20", `с 21 по ${report.daysInMonth}`, "примечания"];
  header(sheet.addRow(heads), heads.length, 32);
  for (const s of report.stores)
    grid(sheet.addRow([s.name, s.baseSales, s.windowSales, s.isNew ? "" : s.share * 100, s.plan, planLabel[s.planSource], ...s.periods.map((p) => p.plan), s.notes.join(" ")]), heads.length, money);
  const at = (c: string, value: number) => last >= first ? formula(`SUM(${c}${first}:${c}${last})`, value) : 0;
  const total = sheet.addRow(["Итого", at("B", pick((s) => s.baseSales)), at("C", pick((s) => s.windowSales)), "", at("E", net.plan), "", ...[0, 1, 2].map((i) => at(col(7 + i), pick((s) => s.periods[i]!.plan))), ""]);
  grid(total, heads.length, money); total.font = bold;
  for (let r = first; r <= last + 1; r++) sheet.getCell(r, 4).numFmt = share100;
  [58, 18, 18, 14, 18, 34, 16, 16, 16, 90].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

/** Plan against fact by store, then by day of the network; only for a month that has sales. */
function addPlanFact(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const through = report.factThrough, net = report.network;
  if (!through || !net.fact || !report.stores.length) return;
  const sheet = workbook.addWorksheet("План-факт", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  const ratio = (a: number, b: number) => b > 0 ? a / b : "";
  const line = (values: ExcelJS.CellValue[], shares: number[]) => { const row = sheet.addRow(values); grid(row, values.length, money); for (const c of shares) row.getCell(c).numFmt = percent1; return row; };
  /** Deviation and completion of the row's fact (column D) against its plan to date (C). */
  const compared = (r: number, plan: number, actual: number) => [formula(`D${r}-C${r}`, actual - plan), plan > 0 ? formula(`D${r}/C${r}`, actual / plan) : ""];
  header(sheet.addRow(["магазин", "план на месяц", `план по ${through}`, `факт по ${through}`, "отклонение", "выполнение", "выполнено от месяца"]), 7, 32);
  for (const s of report.stores) {
    const r = sheet.rowCount + 1, plan = s.fact?.planToDate ?? 0, actual = s.fact?.actual ?? 0;
    line([s.name, s.plan, plan, actual, ...compared(r, plan, actual), s.plan > 0 ? formula(`D${r}/B${r}`, ratio(actual, s.plan) as number) : ""], [6, 7]);
  }
  const last = sheet.rowCount, r = last + 1;
  line(["Итого", ...([["B", net.plan], ["C", net.fact.planToDate], ["D", net.fact.actual]] as const).map(([c, v]) => formula(`SUM(${c}2:${c}${last})`, v)),
    ...compared(r, net.fact.planToDate, net.fact.actual), net.plan > 0 ? formula(`D${r}/B${r}`, net.fact.actual / net.plan) : ""], [6, 7]).font = bold;
  sheet.addRow([]);
  header(sheet.addRow(["вся сеть по дням", "", "план", "факт", "отклонение", "выполнение"]), 6, 20);
  for (const d of report.totalsByDay) if (d.actual !== null) line([d.date, "", d.plan, d.actual, ...compared(sheet.rowCount + 1, d.plan, d.actual)], [6]);
  [58, 18, 18, 18, 18, 13, 16].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

function addGroups(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const sheet = workbook.addWorksheet("Доли по группам", { views: [{ state: "frozen", ySplit: 1 }], properties: { outlineLevelRow: 6 } });
  const heads = ["Номенклатура", "Количество товаров", "Сумма продаж", "Доля в вышестоящей группе", "План", ...(report.factThrough ? [`Факт по ${report.factThrough}`] : [])];
  header(sheet.addRow(heads), heads.length, 32);
  const formats = [undefined, "#,##0.000", money, "0.0000", money, money];
  for (const s of report.stores) {
    if (!s.groups.length) continue;
    const top = s.groups.filter((g) => g.depth === 0);
    const line = (values: (string | number)[]) => { const row = sheet.addRow(values); for (let c = 1; c <= heads.length; c++) { const cell = row.getCell(c); cell.border = border; const f = formats[c - 1]; if (f) cell.numFmt = f; } return row; };
    line([`${s.name} (продажи ${s.groupPeriod.from} – ${s.groupPeriod.to})`, sum(top.map((g) => g.qty)), sum(top.map((g) => g.revenue)), 1, s.plan, ...(report.factThrough ? [s.fact?.actual ?? ""] : [])]).font = bold;
    // Shares and plans are formulas over the row of the group one level up, as in the workbook.
    const parents = [sheet.rowCount];
    for (const g of s.groups) {
      const parent = parents[g.depth]!, r = sheet.rowCount + 1;
      const row = line([g.name, g.qty, g.revenue, "", "", ...(report.factThrough ? [g.actual] : [])]);
      row.getCell(4).value = g.parentShare ? formula(`C${r}/C${parent}`, g.parentShare) : 0;
      row.getCell(5).value = g.plan ? formula(`E${parent}*D${r}`, g.plan) : 0;
      row.getCell(1).alignment = { indent: Math.min(g.depth + 1, 8) };
      row.outlineLevel = Math.min(g.depth + 1, 7);
      if (g.folder) row.font = bold;
      parents[g.depth + 1] = r;
    }
    if (s.unplanned) line([`Без галочки «Нормативный запас» (${s.unplanned.items}), не в плане`, s.unplanned.qty, s.unplanned.revenue, "", "", ...(report.factThrough ? [s.unplanned.actual] : [])]).outlineLevel = 1;
  }
  [70, 16, 18, 16, 16, 18].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

function addPurchase(workbook: ExcelJS.Workbook, report: SalesPlanReport, mode: "month" | "year") {
  if (!report.stores.some((s) => s.purchase)) return;
  const sheet = workbook.addWorksheet(mode === "year" ? `Закуп на ${report.month.slice(0, 4)} год` : "Закуп", { views: [{ state: "frozen", ySplit: 1 }], properties: { outlineLevelRow: 2 } });
  const heads = ["Номенклатура", `продажи шт ${report.purchasePeriod.from} – ${report.purchasePeriod.to}`, "доля продаж", "Нормативный запас", "Цена закуп", "Розничная цена", "план, тг", "план, шт", "план продаж", "план закуп", "валовая прибыль"];
  header(sheet.addRow(heads), heads.length, 48);
  const formats = [undefined, "#,##0.##", "0.0000", "0", money, money, money, "#,##0.##", money, money, money];
  const line = (values: ExcelJS.CellValue[]) => { const row = sheet.addRow(values); for (let c = 1; c <= heads.length; c++) { const cell = row.getCell(c); cell.border = border; const f = formats[c - 1]; if (f) cell.numFmt = f; } return row; };
  for (const s of report.stores) {
    const p = mode === "year" ? s.purchaseYear : s.purchase;
    if (!p?.groups.length) continue;
    line([s.name, sum(p.items.map((i) => i.sold)), "", "", "", "", mode === "year" ? s.yearPlan.total : s.plan, "", p.sales, p.cost, p.profit]).font = bold;
    for (const g of p.groups) {
      const items = p.items.filter((i) => i.group === g.key);
      const head = line([`${g.name}${g.inactive ? ` (без галочки норматива: ${g.inactive})` : ""}${g.unpriced ? ` (без цены: ${g.unpriced})` : ""}`, sum(items.map((i) => i.sold)), items.length ? 1 : "", "", "", "", g.plan, "", g.sales, g.cost, g.profit]);
      head.font = bold; head.outlineLevel = 1; head.getCell(1).alignment = { indent: 1 };
      const top = head.number;
      for (const i of items) {
        const r = sheet.rowCount + 1;
        const row = line([i.name, i.sold, formula(`B${r}/B${top}`, i.share), i.normative ?? "", i.buy ?? "", i.retail ?? "", formula(`G${top}*C${r}`, i.target), i.units ?? "",
          ...(i.units ? [formula(`F${r}*H${r}`, i.sales), formula(`E${r}*H${r}`, i.cost), formula(`I${r}-J${r}`, i.profit)] : ["", "", ""])]);
        row.outlineLevel = 2; row.getCell(1).alignment = { indent: 2 };
      }
    }
  }
  [70, 16, 12, 14, 13, 13, 16, 11, 16, 16, 16].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}
