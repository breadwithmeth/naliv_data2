import ExcelJS from "exceljs";
import type { Writable } from "node:stream";
import type { SalesPlanReport } from "./build.js";

const money = "#,##0";
const percent = "0.00%";
const bold = { bold: true } as const;
const head: Partial<ExcelJS.Style> = { font: bold, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EBF0" } }, alignment: { vertical: "middle", horizontal: "center", wrapText: true } };

const planLabel = { computed: "расчёт", manual: "вручную", none: "нет базы" } as const;

function styleHeader(row: ExcelJS.Row) { row.eachCell((cell) => { cell.style = head; }); row.height = 32; }

export async function writeSalesPlanWorkbook(report: SalesPlanReport, output: Writable): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Naliv";
  const n = report.daysInMonth;

  const summary = workbook.addWorksheet("Сводка", { views: [{ state: "frozen", ySplit: 3, xSplit: 1 }] });
  summary.addRow([`План продаж на ${report.month}`]).font = { bold: true, size: 14 };
  const net = report.network;
  summary.addRow([`План сети = продажи ${net.windowMonths[0]}…${net.windowMonths.at(-1)} (${Math.round(net.windowSales).toLocaleString("ru")}) × ${1 + net.growth} × доля месяца ${Math.round(net.monthShare * 100)}% = ${Math.round(net.target).toLocaleString("ru")}. Дни: доли за ${report.baseMonths.join(", ")}. Группы: доли за ${report.groupPeriod.from}…${report.groupPeriod.to}.`]);
  const through = report.factThrough;
  const factHead = through ? ["План на дату", `Факт по ${through}`, "Отклонение", "Выполнение"] : [];
  styleHeader(summary.addRow(["Магазин", "Базовый месяц", "Продажи базового месяца", "Продажи за период расчёта", "Доля магазина", "План на месяц", "Как получен план", "1–10", "11–20", `21–${n}`, ...factHead, "Примечания"]));
  for (const s of report.stores) {
    summary.addRow([s.name, s.baseMonth, s.baseSales, s.windowSales, s.share, s.plan, planLabel[s.planSource],
      ...s.periods.map((p) => p.plan),
      ...(s.fact ? [s.fact.planToDate, s.fact.actual, s.fact.deviation, s.fact.completion ?? ""] : []), s.notes.join(" ")]);
  }
  const first = 4, last = 3 + report.stores.length;
  const total = summary.addRow(["Итого", "", { formula: `SUM(C${first}:C${last})`, result: report.stores.reduce((a, s) => a + s.baseSales, 0) }, { formula: `SUM(D${first}:D${last})`, result: report.stores.reduce((a, s) => a + s.windowSales, 0) }, "",
    { formula: `SUM(F${first}:F${last})`, result: report.network.plan }, "",
    ...[0, 1, 2].map((i) => ({ formula: `SUM(${String.fromCharCode(72 + i)}${first}:${String.fromCharCode(72 + i)}${last})`, result: report.stores.reduce((a, s) => a + s.periods[i]!.plan, 0) })),
    ...(report.network.fact ? [report.network.fact.planToDate, report.network.fact.actual, report.network.fact.deviation, report.network.fact.completion ?? ""] : []), ""]);
  total.font = bold;
  for (const col of ["C", "D", "F", "H", "I", "J"]) summary.getColumn(col).numFmt = money;
  summary.getColumn("E").numFmt = percent;
  summary.getColumn("A").width = 46; summary.getColumn("B").width = 12; summary.getColumn("C").width = 18; summary.getColumn("D").width = 18;
  summary.getColumn("E").width = 14; summary.getColumn("F").width = 18; summary.getColumn("G").width = 16;
  for (const col of ["H", "I", "J"]) summary.getColumn(col).width = 16;
  if (through) {
    for (const col of ["K", "L", "M"]) { summary.getColumn(col).numFmt = money; summary.getColumn(col).width = 18; }
    summary.getColumn("N").numFmt = percent; summary.getColumn("N").width = 12; summary.getColumn("O").width = 80;
  } else summary.getColumn("K").width = 80;

  const days = workbook.addWorksheet("По дням", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  styleHeader(days.addRow(["Магазин", ...Array.from({ length: n }, (_, i) => i + 1), "1–10", "11–20", `21–${n}`, "Итого"]));
  for (const s of report.stores) days.addRow([s.name, ...s.days.map((d) => d.plan), ...s.periods.map((p) => p.plan), s.plan]);
  const totalDays = days.addRow(["Итого", ...report.totalsByDay.map((d) => d.plan),
    ...[0, 1, 2].map((i) => report.stores.reduce((a, s) => a + s.periods[i]!.plan, 0)), report.network.plan]);
  totalDays.font = bold;
  days.getColumn(1).width = 46;
  for (let c = 2; c <= n + 5; c++) { days.getColumn(c).width = 13; days.getColumn(c).numFmt = money; }

  if (through) {
    const factDays = Number(through.slice(8, 10));
    const facts = workbook.addWorksheet("Факт по дням", { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }] });
    styleHeader(facts.addRow(["Магазин", "Строка", ...Array.from({ length: factDays }, (_, i) => i + 1), "Итого"]));
    for (const s of report.stores) {
      const elapsed = s.days.slice(0, factDays);
      facts.addRow([s.name, "План", ...elapsed.map((d) => d.plan), s.fact!.planToDate]);
      facts.addRow([s.name, "Факт", ...elapsed.map((d) => d.actual), s.fact!.actual]);
    }
    facts.getColumn(1).width = 46; facts.getColumn(2).width = 8;
    for (let c = 3; c <= factDays + 3; c++) { facts.getColumn(c).width = 13; facts.getColumn(c).numFmt = money; }
  }

  const shares = workbook.addWorksheet("Доли", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  styleHeader(shares.addRow(["Магазин", "Годы в долях", "1–10", "11–20", `21–${n}`, ...Array.from({ length: n }, (_, i) => `день ${i + 1}`)]));
  for (const s of report.stores) shares.addRow([s.name, s.shareMonths.join(", "), ...s.periods.map((p) => p.share), ...s.days.map((d) => d.dayShare)]);
  shares.getColumn(1).width = 46; shares.getColumn(2).width = 26;
  for (let c = 3; c <= n + 5; c++) { shares.getColumn(c).width = 11; shares.getColumn(c).numFmt = percent; }

  const groups = workbook.addWorksheet("Группы", { views: [{ state: "frozen", ySplit: 1 }], properties: { outlineLevelRow: 6 } });
  styleHeader(groups.addRow(["Магазин", "Группа / товар", "Продажи базы", "Количество", "Доля", "План", ...(through ? [`Факт по ${through}`] : [])]));
  for (const s of report.stores) {
    if (!s.groups.length) continue;
    const title = groups.addRow([s.name, `Доли за ${report.groupPeriod.from}…${report.groupPeriod.to}`, s.groups.filter((g) => g.depth === 0).reduce((a, g) => a + g.revenue, 0), "", 1, s.plan, ...(s.fact ? [s.fact.actual] : [])]);
    title.font = bold;
    for (const g of s.groups) {
      const row = groups.addRow(["", g.name, g.revenue, g.qty, g.share, g.plan, ...(through ? [g.actual] : [])]);
      row.getCell(2).alignment = { indent: Math.min(g.depth, 8) };
      row.outlineLevel = Math.min(g.depth + 1, 7);
      if (g.folder) row.font = bold;
    }
  }
  groups.getColumn(1).width = 46; groups.getColumn(2).width = 70;
  groups.getColumn(3).numFmt = money; groups.getColumn(3).width = 16;
  groups.getColumn(4).numFmt = "#,##0.###"; groups.getColumn(4).width = 14;
  groups.getColumn(5).numFmt = percent; groups.getColumn(5).width = 10;
  groups.getColumn(6).numFmt = money; groups.getColumn(6).width = 16;
  if (through) { groups.getColumn(7).numFmt = money; groups.getColumn(7).width = 18; }

  const lfl = workbook.addWorksheet("LFL", { views: [{ state: "frozen", xSplit: 1 }] });
  for (const year of report.lfl) {
    const pad = Array.from({ length: 12 - year.months.length }, () => "");
    styleHeader(lfl.addRow([`Продажи ${year.year}`, ...Array.from({ length: 12 }, (_, i) => i + 1), "Итого", "Доля магазина"]));
    for (const s of year.stores) lfl.addRow([s.name, ...s.months.map((v) => v || ""), ...pad, s.total, s.share]);
    lfl.addRow(["Итого", ...year.totals, ...pad, year.total, 1]).font = bold;
    lfl.addRow(["LFL итого", ...year.lfl, ...pad, year.lflTotal]).font = bold;
    const change = lfl.addRow(["кэф (к прошлому месяцу)", ...year.change.map((v) => v ?? "")]);
    for (let c = 2; c <= 13; c++) change.getCell(c).numFmt = percent;
    for (const [label, value] of [["Вся сеть к прошлому году", year.totalGrowth], ["LFL к прошлому году (как в таблице)", year.lflGrowth], ["LFL при одинаковом составе магазинов", year.comparableGrowth]] as const) {
      if (value !== null) lfl.addRow([label, value]).getCell(2).numFmt = percent;
    }
    lfl.addRow([]);
  }
  lfl.getColumn(1).width = 60;
  for (let c = 2; c <= 14; c++) { lfl.getColumn(c).width = 15; lfl.getColumn(c).eachCell((cell) => { if (!cell.numFmt) cell.numFmt = money; }); }
  lfl.getColumn(15).width = 10; lfl.getColumn(15).eachCell((cell) => { if (typeof cell.value === "number") cell.numFmt = percent; });

  await workbook.xlsx.write(output);
}
