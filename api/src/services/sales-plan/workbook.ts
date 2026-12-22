import ExcelJS from "exceljs";
import type { Writable } from "node:stream";
import type { SalesPlanReport } from "./build.js";
import { addDays } from "./workbook-days.js";
import { addChecks, addSales } from "./workbook-years.js";
import { bold, border, col, formula, grid, header, money, percent, share100 } from "./workbook-style.js";

const planLabel = { computed: "расчёт", recent: "новый: прошлый месяц + прирост LFL", pace: "новый: предварительно", manual: "вручную", none: "нет базы" } as const;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Sheets repeat the layout of the "Расчет плана продаж" workbook; the plan of all stores comes first. */
export async function writeSalesPlanWorkbook(report: SalesPlanReport, output: Writable): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Naliv";
  addPlan(workbook, report);
  addSales(workbook, report);
  if (report.checks) { addChecks(workbook, report.checks, "workbook"); addChecks(workbook, report.checks, "actual"); }
  addDays(workbook, report);
  addGroups(workbook, report);
  addPurchase(workbook, report);
  await workbook.xlsx.write(output);
}

function addPlan(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  const sheet = workbook.addWorksheet("План", { views: [{ state: "frozen", ySplit: 5, xSplit: 1 }] });
  const net = report.network, n = report.daysInMonth, through = report.factThrough;
  header(sheet.addRow([`План на ${report.month}`, `итого ${net.windowMonths[0] ?? ""} – ${net.windowMonths.at(-1) ?? ""}`, "рост", "итого с ростом", "доля месяца", "план сети"]), 6, 32);
  const calc = sheet.addRow(["Вся сеть", net.windowSales, 1 + net.growth, formula("B2*C2", net.grownSales), net.monthShare, formula("D2*E2", net.target)]);
  grid(calc, 6, money); calc.getCell(3).numFmt = "0.00"; calc.getCell(5).numFmt = percent;
  sheet.addRow([]);
  const factHead = through ? ["план на дату", `факт по ${through}`, "отклонение", "выполнение"] : [];
  const heads = ["магазин", `продажи ${report.baseMonths[0]}`, "итого за период", "доля магазина", "план", "как получен план", "с 1 по 10", "с 11 по 20", `с 21 по ${n}`, ...factHead, "примечания"];
  sheet.addRow([]);
  header(sheet.addRow(heads), heads.length, 32);
  const first = 6, last = first + report.stores.length - 1;
  for (const s of report.stores) {
    const row = sheet.addRow([s.name, s.baseSales, s.windowSales, s.share * 100, s.plan, planLabel[s.planSource], ...s.periods.map((p) => p.plan),
      ...(through ? s.fact ? [s.fact.planToDate, s.fact.actual, s.fact.deviation, s.fact.completion ?? ""] : ["", "", "", ""] : []), s.notes.join(" ")]);
    grid(row, heads.length, money);
  }
  const at = (c: string, value: number) => last >= first ? formula(`SUM(${c}${first}:${c}${last})`, value) : 0;
  const total = sheet.addRow(["Итого", at("B", sum(report.stores.map((s) => s.baseSales))), at("C", sum(report.stores.map((s) => s.windowSales))), "", at("E", net.plan), "",
    ...[0, 1, 2].map((i) => at(col(7 + i), sum(report.stores.map((s) => s.periods[i]!.plan)))),
    ...(through ? net.fact ? [net.fact.planToDate, net.fact.actual, net.fact.deviation, net.fact.completion ?? ""] : ["", "", "", ""] : []), ""]);
  grid(total, heads.length, money); total.font = bold;
  for (let r = first; r <= last + 1; r++) { sheet.getCell(r, 4).numFmt = share100; if (through) sheet.getCell(r, 13).numFmt = percent; }
  [58, 18, 18, 14, 18, 34, 16, 16, 16, ...(through ? [18, 18, 18, 13] : []), 90].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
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
  }
  [70, 16, 18, 16, 16, 18].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
}

function addPurchase(workbook: ExcelJS.Workbook, report: SalesPlanReport) {
  if (!report.stores.some((s) => s.purchase)) return;
  const sheet = workbook.addWorksheet("Закуп", { views: [{ state: "frozen", ySplit: 1 }], properties: { outlineLevelRow: 2 } });
  const heads = ["Номенклатура", `продажи шт ${report.purchasePeriod.from} – ${report.purchasePeriod.to}`, "доля продаж", "Нормативный запас", "Цена закуп", "Розничная цена", "план, тг", "план, шт", "план продаж", "план закуп", "валовая прибыль"];
  header(sheet.addRow(heads), heads.length, 48);
  const formats = [undefined, "#,##0.##", "0.0000", "0", money, money, money, "#,##0.##", money, money, money];
  const line = (values: ExcelJS.CellValue[]) => { const row = sheet.addRow(values); for (let c = 1; c <= heads.length; c++) { const cell = row.getCell(c); cell.border = border; const f = formats[c - 1]; if (f) cell.numFmt = f; } return row; };
  for (const s of report.stores) {
    const p = s.purchase;
    if (!p?.groups.length) continue;
    line([s.name, sum(p.items.map((i) => i.sold)), "", "", "", "", s.plan, "", p.sales, p.cost, p.profit]).font = bold;
    for (const g of p.groups) {
      const items = p.items.filter((i) => i.group === g.key);
      const head = line([g.unpriced ? `${g.name} (без цены: ${g.unpriced})` : g.name, sum(items.map((i) => i.sold)), 1, "", "", "", g.plan, "", g.sales, g.cost, g.profit]);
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
