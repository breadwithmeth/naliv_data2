import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { once } from "node:events";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { legacyNote } from "../lib/legacy-note.js";
import type {
  CompensationActivity, CompensationBranch, CompensationIssue, CompensationRow,
  MarketingCompensationReport
} from "./marketing-compensation-types.js";
import {
  type CompensationBasis, compensationBases, isInactiveCompensationActivity, isInactiveCompensationBranch,
  projectCompensationReport, retailFallbackLabel, retailFallbackNotice, salesOnlyLabel
} from "./marketing-compensation-presentation.js";

const unavailable = "Нет данных";
const moneyFormat = '#,##0.00;[Red](#,##0.00);0.00';
const quantityFormat = '#,##0.###;[Red](#,##0.###);0';
// '0.###' leaves a bare decimal separator after a whole number.
const wholeFormat = '#,##0;[Red](#,##0);0';
const percentFormat = '0.00%;[Red](0.00%);0.00%';
const mainName = "Компенсации";
const diagnosticsName = "Диагностика";
const border: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD9D9D9" } },
  bottom: { style: "thin", color: { argb: "FFD9D9D9" } },
  left: { style: "thin", color: { argb: "FFD9D9D9" } },
  right: { style: "thin", color: { argb: "FFD9D9D9" } }
};
type BranchBlock = { activity: CompensationActivity; branch: CompensationBranch };
type StreamingSheet = ExcelJS.Worksheet & { commit(): void };
type StreamingWorkbook = ExcelJS.stream.xlsx.WorkbookWriter & { zip: EventEmitter & { abort(): void } };

function date(value: string): string {
  return `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}`;
}
function period(from: string, to: string): string {
  const lastDay = new Date(`${to}T00:00:00Z`);
  lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  return `${date(from)}–${date(lastDay.toISOString().slice(0, 10))}`;
}
function activityLabel(activity: CompensationActivity): string {
  return activity.name === activity.key || activity.name === activity.number ? "Акция без названия" : activity.name;
}
function activityPeriod(activity: Pick<CompensationActivity, "startsOn" | "endsOn">): string {
  return `${activity.startsOn === null ? unavailable : date(activity.startsOn)}–${activity.endsOn === null ? unavailable : date(activity.endsOn)}`;
}
const collator = new Intl.Collator("ru");
/** Stores by name, then activities by name; keys keep homonyms apart and in a stable order. */
function compareBlocks(a: BranchBlock, b: BranchBlock): number {
  return collator.compare(a.branch.name, b.branch.name) || (a.branch.key ?? "").localeCompare(b.branch.key ?? "")
    || collator.compare(a.activity.name, b.activity.name) || a.activity.key.localeCompare(b.activity.key);
}

function sheet(workbook: StreamingWorkbook, name: string, widths: number[], formats: string[]): StreamingSheet {
  const result = workbook.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: 3 }],
    properties: { defaultRowHeight: 21 },
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  }) as StreamingSheet;
  result.columns = widths.map((width, index) => ({
    width, style: { font: { name: "Calibri", size: 11 }, numFmt: formats[index] ?? "@" }
  }));
  result.pageSetup.printTitlesRow = "1:3";
  return result;
}
function styleRow(row: ExcelJS.Row, kind: "body" | "heading" | "total" = "body"): void {
  for (let column = 1, end = Math.max(7, row.cellCount); column <= end; column++) {
    const cell = row.getCell(column);
    cell.font = { name: "Calibri", size: 11, bold: kind !== "body" };
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = border;
    if (kind !== "body") cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2EFDA" } };
  }
  if (kind === "heading") {
    row.height = 45;
    row.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  }
}
function mergedRow(worksheet: ExcelJS.Worksheet, text: string, title = false, height = title ? 30 : 36): void {
  const row = worksheet.addRow([text]);
  worksheet.mergeCells(row.number, 1, row.number, worksheet.columns.length);
  row.getCell(1).font = { name: title ? "Arial" : "Calibri", size: title ? 13 : 11, bold: title };
  row.getCell(1).alignment = { vertical: "middle", wrapText: true };
  row.height = height;
  row.commit();
}
function topRows(worksheet: ExcelJS.Worksheet, title: string, note: string, labels: string[]): void {
  mergedRow(worksheet, title, true);
  mergedRow(worksheet, note, false, 84);
  const heading = worksheet.addRow(labels);
  styleRow(heading, "heading");
  heading.commit();
}
function reportNote(report: MarketingCompensationReport, basis: CompensationBasis): string {
  const { coverage } = report;
  const requested = `Запрошенный период: ${period(coverage.requestedFrom, coverage.requestedToExclusive)} (включительно).`;
  if (coverage.status === "unavailable") {
    return `${requested}\nПериод расчёта: нет подтверждённых закрытых дней.\nРежим: ${basis.title}.`;
  }
  const effective = `Период расчёта: ${period(coverage.from, coverage.toExclusive)} (включительно).`;
  const dates = coverage.status === "partial" ? `${requested}\n${effective} Дни вне расчётного периода не включены в суммы.` : effective;
  const legacy = coverage.legacyBefore ? `\n${legacyNote(coverage.legacyBefore)}` : "";
  const missingRows = Math.max(report.totals.incompleteRows, report.excludedIncompleteRows ?? 0);
  const omissions = `${missingRows ? ` Строк без расчёта: ${missingRows}.` : ""}${report.excludedIncompleteBlocks ? ` Скрыто блоков: ${report.excludedIncompleteBlocks}.` : ""}`;
  const priceCaveat = report.calculationMode === "purchase-title"
    ? " Возврат — на дату и в магазине движения; цена поступления не привязана к проданной партии." : "";
  const replacement = report.calculationMode === "purchase-title" ? `\n${retailFallbackNotice}` : "";
  return `${dates}${legacy}\nРежим: ${basis.title}.${priceCaveat} Рассчитанная часть не заменяет полный итог.${omissions}${replacement}`;
}
type ReportColumn = { label: string; width: number; format: string; indent?: number };
const text = (label: string, width: number): ReportColumn => ({ label, width, format: "@" });
const contextColumns = [text("Магазин", 34), text("Акция", 44), text("Период расчёта", 24), text("Штрихкод", 18), text("Товар", 50)];
type Total = { rows: number; known: number; sum: Prisma.Decimal; excluded: number };
type Group = Total & { id: number; label: string };
const emptyTotal = (): Total => ({ rows: 0, known: 0, sum: new Prisma.Decimal(0), excluded: 0 });
type ReportRow = { block: BranchBlock; label: string; barcode: string | null; from: string; to: string; values: (string | number | null)[] };

/**
 * One filterable table: a row is a shop, an activity and a product. Totals below follow the filter. Hidden shop and
 * activity numbers lie inside the filter range, so sorting moves them with their row; the visibility mark lies outside
 * it and belongs to the sheet row, so shop and activity totals stay correct in any order.
 */
class ReportTable {
  private readonly idColumn: number;
  private readonly visibleColumn: number;
  private readonly amountColumn: number;
  private readonly groups = [new Map<string | null, Group>(), new Map<string | null, Group>()] as const;
  private readonly overall = emptyTotal();
  readonly sheet: StreamingSheet;

  constructor(workbook: StreamingWorkbook, name: string, private readonly columns: ReportColumn[], private readonly amount: string) {
    this.sheet = workbook.addWorksheet(name, {
      views: [{ state: "frozen", xSplit: 2, ySplit: 1 }], properties: { defaultRowHeight: 18 },
      pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:1" }
    }) as StreamingSheet;
    this.idColumn = columns.length + 1;
    this.visibleColumn = columns.length + 3;
    this.amountColumn = columns.findIndex(column => column.label === amount) + 1;
    this.sheet.columns = [...columns.map(({ width, format, indent }) => ({ width, style: { font: { name: "Calibri", size: 11 }, numFmt: format,
      ...(indent && { alignment: { horizontal: "left" as const, indent } }) } })),
      { hidden: true }, { hidden: true }, { hidden: true }];
    this.heading(this.sheet.addRow(columns.map(column => column.label)), columns.map((_, index) => index + 1));
  }

  add({ block: { activity, branch }, label, barcode, from, to, values }: ReportRow) {
    // Assign source strings directly: a leading '=' is text, never an Excel formula.
    const row = this.sheet.addRow([branch.name, activityLabel(activity), period(from, to), barcode, label, ...values]);
    const amount = row.getCell(this.amountColumn).value;
    this.columns.forEach(({ format }, index) => {
      const cell = row.getCell(index + 1);
      if (format === quantityFormat && Number.isInteger(cell.value)) cell.numFmt = wholeFormat;
    });
    this.groupsOf({ activity, branch }).forEach((group, index) => {
      row.getCell(this.idColumn + index).value = group.id;
      for (const total of index ? [group] : [group, this.overall]) {
        total.rows++;
        if (typeof amount === "number") { total.known++; total.sum = total.sum.plus(amount); }
      }
    });
    row.getCell(this.visibleColumn).value = { formula: `SUBTOTAL(103,${this.ref(5, row.number)})`, result: 1 };
    row.commit();
  }

  /** Rows left out of the table keep their shop and activity totals marked as partial. */
  exclude(block: BranchBlock, rows: number) {
    for (const total of [...this.groupsOf(block), this.overall]) total.excluded += rows;
  }

  private groupsOf({ activity, branch }: BranchBlock): Group[] {
    return ([[branch.key, branch.name], [activity.key, activityLabel(activity)]] as const).map(([key, label], index) => {
      const groups = this.groups[index]!;
      let group = groups.get(key);
      if (!group) groups.set(key, group = { id: groups.size + 1, label, ...emptyTotal() });
      return group;
    });
  }

  /** `empty` explains a table without rows; `notes` state what the figures cover. */
  finish(empty: string, notes: readonly string[]) {
    const last = this.overall.rows + 1;
    this.sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: last, column: this.idColumn + 1 } };
    this.sheet.addRow([]).commit();
    if (this.overall.rows) {
      this.total("ИТОГО", this.overall, last, "", true);
      this.sheet.addRow([]).commit();
      ["Итоги по магазинам", "Итоги по акциям"].forEach((title, index) => {
        const row = this.sheet.addRow([title]);
        row.getCell(5).value = "Строк";
        row.getCell(this.amountColumn).value = this.amount;
        row.getCell(this.columns.length).value = "Примечание";
        this.heading(row, [1, 5, this.amountColumn, this.columns.length]);
        const groups = [...this.groups[index]!.values()];
        if (index) groups.sort((a, b) => collator.compare(a.label, b.label) || a.id - b.id);
        for (const group of groups) this.total(group.label, group, last, `,${this.range(this.idColumn + index, last)},${group.id}`);
        this.sheet.addRow([]).commit();
      });
    } else this.note(empty);
    for (const line of notes) this.note(line);
  }

  private ref(column: number, row: number) { return `$${this.sheet.getColumn(column).letter}$${row}`; }
  private range(column: number, last: number) { return `${this.ref(column, 2)}:${this.ref(column, last)}`; }

  private heading(row: ExcelJS.Row, columns: readonly number[]) {
    row.height = 30;
    for (const column of columns) {
      const cell = row.getCell(column);
      cell.numFmt = "@";
      cell.font = { name: "Calibri", size: 11, bold: true };
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
    }
    row.commit();
  }

  private total(label: string, { rows, sum, known, excluded }: Total, last: number, scope: string, bold = false) {
    const eligible = `${this.range(this.visibleColumn, last)},1${scope}`;
    const amounts = this.range(this.amountColumn, last);
    const row = this.sheet.addRow([label]);
    const count = this.ref(5, row.number), missing = `${count}-COUNTIFS(${eligible},${amounts},">=-9E+307")`;
    row.getCell(5).value = { formula: `COUNTIFS(${eligible})`, result: rows };
    row.getCell(5).numFmt = "#,##0";
    row.getCell(5).alignment = { horizontal: "left" };
    // Without a single calculated row the sum would be a false zero.
    row.getCell(this.amountColumn).value = { formula: `IF(${missing}=${count},"",SUMIFS(${amounts},${eligible}))`, result: known ? sum.toNumber() : "" };
    const note = row.getCell(this.columns.length);
    const partial = excluded ? `Рассчитанная часть, исключено строк: ${excluded}` : "";
    note.numFmt = "General";
    note.value = { formula: `IF(${count}=0,"Скрыто фильтром",IF(${missing}>0,"Рассчитанная часть, без суммы: "&(${missing}),"${partial}"))`,
      result: known < rows ? `Рассчитанная часть, без суммы: ${rows - known}` : partial };
    if (bold) for (let column = 1; column <= this.columns.length; column++) {
      row.getCell(column).font = { name: "Calibri", size: 11, bold: true };
      row.getCell(column).border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
    }
    row.commit();
  }

  private note(line: string) {
    const row = this.sheet.addRow([line]);
    this.sheet.mergeCells(row.number, 1, row.number, 5);
    row.getCell(1).alignment = { vertical: "top", wrapText: true };
    row.height = 16 * Math.ceil(line.length / 150);
    row.commit();
  }
}

async function finishSheet(workbook: StreamingWorkbook, worksheet: StreamingSheet, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  // Wait for the sheet entry before producing another sheet. Row commits alone do not impose backpressure on ExcelJS's ZIP buffers.
  const entryName = `xl/worksheets/sheet${worksheet.id}.xml`;
  let onEntry!: (entry: { name: string }) => void;
  let onAbort!: () => void;
  const processed = new Promise<void>((resolve, reject) => {
    onEntry = entry => { if (entry.name.replace(/^\/+/, "") === entryName) resolve(); };
    onAbort = () => reject(signal.reason);
    workbook.zip.on("entry", onEntry);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    worksheet.commit();
    await processed;
  } finally {
    workbook.zip.off("entry", onEntry);
    signal.removeEventListener("abort", onAbort);
  }
}

async function writeSheets(workbook: StreamingWorkbook, report: MarketingCompensationReport, signal: AbortSignal): Promise<void> {
  let written = 0;
  const includeIncomplete = report.includeIncomplete === true;
  const basis = compensationBases[report.calculationMode];
  const note = reportNote(report, basis);
  const noMovements = report.coverage.status === "partial" ? "За расчётный период продаж и возвратов не было" : "За выбранный период продаж и возвратов не было";
  const rowContext = { code: "row_context", message: `${basis.priceSource} ${basis.percentageSource}` };
  const replacementContext = { code: "row_context", message: `${retailFallbackLabel}: ${retailFallbackNotice}` };
  const hasExclusions = (report.excludedIncompleteRows ?? 0) > 0 || (report.excludedIncompleteBlocks ?? 0) > 0;
  const checkpoint = async () => { await setImmediate(); signal.throwIfAborted(); };
  workbook.creator = "Налив — аналитика";
  const blocks: BranchBlock[] = [];
  const salesBlocks: BranchBlock[] = [];
  const excluded = new Set<CompensationBranch>();
  for (const activity of report.activities) {
    const unresolved = activity.issues.length > 0 || !Number.isFinite(activity.totals.compensation) || activity.totals.incompleteRows > 0
      || (activity.branches.every(isInactiveCompensationBranch) && !isInactiveCompensationActivity(activity));
    for (const branch of activity.branches) {
      if (!unresolved && isInactiveCompensationBranch(branch)) excluded.add(branch);
      else (activity.salesOnly ? salesBlocks : blocks).push({ activity, branch });
    }
    // An activity whose shops are unknown still has to be seen, not only counted.
    if (!activity.branches.length && (activity.salesOnly || includeIncomplete)) (activity.salesOnly ? salesBlocks : blocks).push({ activity,
      branch: { key: null, name: "Магазин не определён", rows: [], hasSales: false, hasReturns: false, totals: activity.totals, issues: [] } });
  }
  const itemLabel = (item: CompensationRow) => item.name === item.itemKey ? "Товар не определён" : item.name;
  const write = async (table: ReportTable, source: BranchBlock[], values: (item: CompensationRow | null, block: BranchBlock) => ReportRow["values"]) => {
    for (const block of source.sort(compareBlocks)) {
      const { activity, branch } = block;
      for (const item of branch.rows) {
        table.add({ block, label: itemLabel(item), barcode: item.barcode, from: item.from, to: item.to, values: values(item, block) });
        if (++written % 256 === 0) await checkpoint();
      }
      if (branch.excludedIncompleteRows) table.exclude(block, branch.excludedIncompleteRows);
      if (!branch.rows.length) table.add({ block, label: "Нет строк товаров", barcode: null, from: activity.from, to: activity.to, values: values(null, block) });
    }
  };

  const main = new ReportTable(workbook, mainName, [...contextColumns,
    { label: "Цена за единицу, ₸", width: 18, format: moneyFormat }, { label: "Процент", width: 12, format: percentFormat },
    { label: "Компенсация на единицу, ₸", width: 20, format: moneyFormat }, { label: "Нетто количество", width: 15, format: quantityFormat },
    { label: "Компенсация, ₸", width: 20, format: moneyFormat }, { ...text("Основание цены", 28), indent: 1 }, text("Статус", 44)], "Компенсация, ₸");
  await write(main, blocks, (item, { activity, branch }) => {
    const review = activity.issues.length > 0 || branch.issues.length > 0 || (!branch.hasSales && !branch.hasReturns);
    const status = item && item.compensation === null ? "Нет расчёта" : review ? "Нужна проверка" : branch.hasSales ? "Рассчитано" : "Возврат";
    return item ? [item.price ?? unavailable, item.discountPct === null ? unavailable : item.discountPct / 100, item.unitCompensation ?? unavailable,
      item.quantity ?? unavailable, item.compensation ?? unavailable, item.retailFallback ? retailFallbackLabel : basis.priceLabel, status]
      : [null, null, null, null, null, null, status];
  });
  const shown = blocks.flatMap(({ branch }) => branch.rows).reduce((sum, item) => sum.plus(item.compensation ?? 0), new Prisma.Decimal(0));
  const reportTotal = report.totals.compensation ?? report.totals.knownCompensation;
  main.finish(report.coverage.status === "unavailable" ? "Расчёт недоступен: нет подтверждённых закрытых дней."
    : hasExclusions ? "Нет строк с полным расчётом. Причины — на листе «Диагностика»."
      : salesBlocks.length ? `Компенсаций нет. Продажи по акциям без процента — на листе «${salesOnlyLabel}».`
        : report.issues.length || !Number.isFinite(report.totals.compensation) ? "Расчёт не завершён. Причины — на листе «Диагностика»." : noMovements,
  [...note.split("\n"), ...(reportTotal !== null && !shown.eq(reportTotal)
    ? [`Итог отчёта — ${reportTotal.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₸ — отличается от суммы строк. Причины — на листе «Диагностика».`] : [])]);
  await finishSheet(workbook, main.sheet, signal);

  if (salesBlocks.length) {
    const sales = new ReportTable(workbook, salesOnlyLabel, [...contextColumns,
      { label: "Продано", width: 14, format: quantityFormat }, { label: "Возвраты", width: 14, format: quantityFormat },
      { label: "Нетто количество", width: 15, format: quantityFormat }, { label: "Сумма продаж нетто, ₸", width: 22, format: moneyFormat }, text("Статус", 44)],
    "Сумма продаж нетто, ₸");
    await write(sales, salesBlocks, (item, { activity, branch }) => {
      const status = activity.issues.length || branch.issues.length || item?.issues.length || !item ? "Нужна проверка" : "Без компенсации";
      return item ? [item.sales?.sold ?? unavailable, item.sales?.returned ?? unavailable, item.quantity ?? unavailable, item.sales?.netAmount ?? unavailable, status]
        : [null, null, null, null, status];
    });
    sales.finish(noMovements, ["Фактические движения товаров в рамках акций, не подтверждение выдачи подарка. Суммы не входят в компенсацию."]);
    await finishSheet(workbook, sales.sheet, signal);
  }

  const diagnostics = sheet(workbook, diagnosticsName, [18, 52, 45, 60, 64, 32, 85], []);
  topRows(diagnostics, "Диагностика исходных данных", note, [
    "Уровень", "Маркетинг", "Филиал", "Номенклатура / характеристика", "Контекст дат", "Код", "Сообщение"
  ]);
  let diagnosticsLastRow = 3;
  const addIssues = (issues: CompensationIssue[], level: string, activity: string | null, branch: string | null, item: string | null, dates: string) => {
    for (const issue of issues) {
      signal.throwIfAborted();
      const row = diagnostics.addRow([level, activity, branch, item, dates, issue.code, issue.message]);
      styleRow(row);
      diagnosticsLastRow = row.number;
      row.commit();
    }
  };
  const coverage = report.coverage;
  const reportDates = coverage.status === "unavailable"
    ? `Запрошено: ${period(coverage.requestedFrom, coverage.requestedToExclusive)}`
    : period(coverage.from, coverage.toExclusive);
  addIssues(report.issues, "Отчёт", null, null, null, reportDates);
  for (const activity of report.activities) {
    const label = `${activity.name} [${activity.key}]; номер документа: ${activity.number ?? unavailable}`;
    const dates = `Расчёт ${period(activity.from, activity.to)}; активность ${activityPeriod(activity)}; исходный интервал [${activity.from}, ${activity.to})`;
    addIssues(activity.issues.length ? activity.issues : [{
      code: "activity_context", message: "Идентификатор и период активности."
    }], "Маркетинг", label, null, null, dates);
    for (const branch of activity.branches) {
      const branchIdentity = `${branch.name} [${branch.key ?? unavailable}]`;
      addIssues(branch.issues, "Филиал", label, branchIdentity, null, dates);
      if (!branch.hasSales && !branch.hasReturns) addIssues([{
        code: excluded.has(branch) ? "no_movements" : "unresolved_movements",
        message: excluded.has(branch)
          ? "Блок не включён в таблицу: за выбранный период продаж и возвратов не было."
          : "Блок включён в таблицу со статусом «Нужна проверка»: отсутствие движений не подтверждено или не разрешены ограничения активности."
      }], "Филиал", label, branchIdentity, null, dates);
      else if (!branch.issues.length) addIssues([{
        code: "branch_context", message: `Продажи: ${branch.hasSales ? "есть" : "не отмечены"}; возвраты: ${branch.hasReturns ? "есть" : "не отмечены"}.`
      }], "Филиал", label, branchIdentity, null, dates);
      for (const item of branch.rows) {
        addIssues(item.issues.length || activity.salesOnly ? item.issues : [item.retailFallback ? replacementContext : rowContext], "Строка", label, branchIdentity,
        `${item.name} [${item.itemKey}]; характеристика: ${item.characteristicKey ?? unavailable}${item.barcode ? `; штрихкод: ${item.barcode}` : ""}`,
        `Расчёт ${period(item.from, item.to)}; исходный интервал [${item.from}, ${item.to})`);
        if (++written % 256 === 0) await checkpoint();
      }
    }
  }
  for (const entry of report.excludedIncompleteDiagnostics ?? []) {
    const activity = entry.activity;
    const dates = entry.row ? `Расчёт ${period(entry.row.from, entry.row.to)}; исходный интервал [${entry.row.from}, ${entry.row.to})`
      : `Расчёт ${period(activity.from, activity.to)}; активность ${activityPeriod(activity)}`;
    addIssues(entry.issues, entry.row ? "Строка" : entry.branch ? "Филиал" : "Маркетинг",
      `${activity.name} [${activity.key}]; номер документа: ${activity.number ?? unavailable}`,
      entry.branch ? `${entry.branch.name} [${entry.branch.key ?? unavailable}]` : null,
      entry.row ? `${entry.row.name} [${entry.row.itemKey}]; характеристика: ${entry.row.characteristicKey ?? unavailable}${entry.row.barcode ? `; штрихкод: ${entry.row.barcode}` : ""}` : null,
      dates);
    if (++written % 256 === 0) await checkpoint();
  }
  diagnostics.autoFilter = { from: { row: 3, column: 1 }, to: { row: diagnosticsLastRow, column: 7 } };
  await finishSheet(workbook, diagnostics, signal);
}

export async function writeMarketingCompensationWorkbook(report: MarketingCompensationReport, output: Writable): Promise<void> {
  if (output.destroyed) throw new Error("Excel download was closed");
  report = projectCompensationReport(report);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: output, useStyles: true, useSharedStrings: false
  }) as StreamingWorkbook;
  const archive = workbook.zip;
  const canceled = new AbortController();
  const onError = (error: Error) => canceled.abort(error);
  const onClose = () => { if (!output.writableFinished) canceled.abort(new Error("Excel download was closed")); };
  output.once("error", onError);
  output.once("close", onClose);
  archive.once("error", onError);
  const interrupted = once(canceled.signal, "abort");
  try {
    await writeSheets(workbook, report, canceled.signal);
    canceled.signal.throwIfAborted();
    await Promise.race([
      workbook.commit(),
      interrupted.then(() => { throw canceled.signal.reason; })
    ]);
  } catch (error) {
    archive.abort();
    output.destroy();
    throw error;
  } finally {
    output.removeListener("error", onError);
    output.removeListener("close", onClose);
    archive.removeListener("error", onError);
    canceled.abort();
  }
}
