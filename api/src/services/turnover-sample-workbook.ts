import ExcelJS from "exceljs";
import { once } from "node:events";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { TurnoverMode, TurnoverReport, TurnoverRow, TurnoverSales, TurnoverTotal, TurnoverUnitTotal } from "./turnover-types.js";
import type { TurnoverStandardColumn, TurnoverStandardMetrics } from "./turnover-presentation.js";
import { formatTurnoverCoefficientRange, styleTurnoverCoefficient } from "./turnover-coefficient-workbook.js";
import {
  TURNOVER_IDLE_LABEL, turnoverStandardColumns, turnoverStandardDates, turnoverStandardTotalRows,
  turnoverStandardDisplayValue, turnoverStandardValue, turnoverUnitDisplayName, turnoverUnitLabels
} from "./turnover-presentation.js";
import { completeTurnoverReport, TURNOVER_COEFFICIENT_THRESHOLDS } from "./turnover-domain.js";
import { D, amountNumber, multiplyTurnoverAmounts, type Decimal } from "./turnover-decimal.js";
import { categoryPreviewTotals, previewIdleTotals, previewMoneyTotals } from "./turnover-scope-totals.js";

const MAIN_UNITS = "рассчет оборачиваемости";
const MAIN_MONEY = "рассчет оборачиваемости ";
const SALES_SHEET = "Продажи за период ";
const QUANTITY_FORMAT = "#,##0.###";
const MONEY_FORMAT = "#,##0.00";
const MARGINS = { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 };
export const turnoverCostEstimateLabel = "В т. ч. расчётная оценка";
type PageSetupWithCopies = ExcelJS.PageSetup & { copies?: number };

function setFullPageSetup(sheet: ExcelJS.Worksheet) {
  const setup = sheet.pageSetup;
  setup.paperSize = 9;
  setup.orientation = "landscape";
  setup.fitToPage = false;
  setup.fitToWidth = 1;
  setup.fitToHeight = 1;
  setup.scale = 100;
  setup.pageOrder = "downThenOver";
  setup.horizontalDpi = 0;
  setup.verticalDpi = 0;
  setup.blackAndWhite = false;
  setup.draft = false;
  setup.cellComments = "None";
  setup.errors = "displayed";
  setup.margins = MARGINS;
  // ExcelJS reads/writes this print field but omits it from PageSetup's type.
  const printable = setup as PageSetupWithCopies;
  printable.copies = 4;
}

type LayoutEntry = { kind: "section"; label: string; column: number; store?: string } | { kind: "product"; row: TurnoverRow }
  | { kind: "category"; group: string; store: string | null; start: number; end: number }
  | { kind: "total"; label: string; store: string | null; start: number; end: number; row?: TurnoverTotal; byUnit?: readonly TurnoverUnitTotal[] };
type Basis = Exclude<TurnoverMode, "both">;
type FormulaColumns = { fullFirst: string; halfFirst: string; halfLast: string; fullLast: string;
  weighted: string; average: string; coefficient: string; periodDays: string; sales: string };
type CalculationRow = TurnoverStandardMetrics & Pick<TurnoverRow, "idleStock" | "stockCostEstimated"> & {
  unit: string | null;
  daily: readonly (TurnoverStandardMetrics["daily"][number] & Pick<TurnoverRow["daily"][number], "stockCostEstimated">)[];
};
type RowInput = { row: CalculationRow; quantity: boolean; money: boolean; context: ExcelJS.CellValue[];
  partialStock?: boolean; partialSales?: boolean };
type CalculationLayout = {
  columns: readonly TurnoverStandardColumn[]; refs: FormulaColumns; basis: Basis; periodDays: number;
  salesReference: string; unavailable: "n/a" | null;
  costSource: boolean;
};
type StreamingSheet = ExcelJS.Worksheet & { commit(): void };
type StreamingWorkbook = ExcelJS.stream.xlsx.WorkbookWriter & { zip: EventEmitter & { abort(): void }; stream: Writable };

function columnLetter(index: number): string {
  let value = index;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function storeLabel(row: TurnoverRow) {
  return row.storeKey === null ? "Магазин не определён" : row.storeName || "Магазин без названия";
}

function groupLabel(row: TurnoverRow) {
  return row.rootGroupKey === null ? "Без группы" : row.rootGroupName || "Группа без названия";
}

function* reportLayout(report: TurnoverReport, splitStores: boolean): Generator<LayoutEntry> {
  const storeTotals = new Map(report.totals.byStore.map(total => [total.storeKey, total]));
  let storeStart = 0, groupStart = 0;
  for (let index = 0; index < report.rows.length; index++) {
    const row = report.rows[index]!;
    const previous = report.rows[index - 1];
    const storeChanged = splitStores && row.storeKey !== previous?.storeKey;
    const store = splitStores ? storeLabel(row) : null;
    if (storeChanged) {
      storeStart = index;
      yield { kind: "section", label: store!, column: 1 };
    }
    if (storeChanged || row.rootGroupKey !== previous?.rootGroupKey) {
      groupStart = index;
      yield { kind: "section", label: groupLabel(row), column: splitStores ? 2 : 1, store: store ?? undefined };
    }
    yield { kind: "product", row };
    const next = report.rows[index + 1];
    const storeEnds = splitStores && row.storeKey !== next?.storeKey;
    if (storeEnds || row.rootGroupKey !== next?.rootGroupKey) {
      yield { kind: "category", group: groupLabel(row), store, start: groupStart, end: index + 1 };
    }
    if (storeEnds) {
      const total = storeTotals.get(row.storeKey);
      yield { kind: "total", label: "ИТОГО по магазину", store, start: storeStart, end: index + 1, row: total?.total, byUnit: total?.byUnit };
    }
  }
  yield { kind: "total", label: "ИТОГО", store: null, start: 0, end: report.rows.length, row: report.totals.overall, byUnit: report.totals.byUnit };
}

function numeric(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function excelTurnoverAmount(value: number | null | undefined, exact?: string, calculatedPlaces?: number): number | string | null {
  const number = exact === undefined ? value : Number(exact);
  if (!numeric(number)) return exact ?? null;
  if (exact === undefined && Number(number.toPrecision(15)) === number) return number;
  const decimal = new D(exact ?? number);
  const rounded = Number(number.toPrecision(15));
  // Keep calculated averages numeric if Excel's precision preserves every displayed place.
  // Source amounts, including values larger than Excel can store, must still round-trip.
  if (decimal.eq(rounded) || (calculatedPlaces !== undefined && rounded !== 0 &&
      decimal.toFixed(calculatedPlaces) === new D(rounded).toFixed(calculatedPlaces))) return rounded;
  return exact ?? decimal.toFixed();
}

export function hasEstimatedSalesCost(sales: Pick<TurnoverSales, "estimated" | "cost" | "exact">): boolean {
  return sales.estimated === true && (sales.exact?.cost !== undefined || numeric(sales.cost));
}

function excelCalculatedAmount(value: Decimal): number | string {
  const number = amountNumber(value);
  return number !== null && Number(number.toPrecision(15)) === number && value.eq(number) ? number : value.toFixed();
}

function mainCellValues(
  entry: RowInput, layout: CalculationLayout, rowNumber: number, salesRow: number, alignedDaily: boolean, salesAmount: number | string | null
): ExcelJS.CellValue[] {
  const { row, context: values } = entry;
  const { columns, refs, basis, periodDays, unavailable, salesReference } = layout;
  const showProvenance = layout.costSource && entry.money;
  const stockField = basis === "money" ? "stockCost" : "quantity";
  const averageField = basis === "money" ? "averageCost" : "averageQty";
  const averageAmount = entry[basis] ? excelTurnoverAmount(row[averageField], row.exact?.[averageField], basis === "money" ? 2 : 3) : null;
  let estimatedDates: string[] | undefined;
  let hasEstimatedWeightedStock = false;
  let hasEstimatedAverage = false;
  let textDailyOperand = false;
  let weightedAmount: number | string | null = null;
  const missing = unavailable ? '"n/a"' : '""';
  for (const column of columns) {
    if (column.kind === "periodDays") {
      values.push(periodDays);
      continue;
    }
    if (!entry[basis]) {
      values.push(null);
      continue;
    }
    if (column.kind === "turnoverDays" && "idleStock" in row && row.idleStock) {
      values.push(TURNOVER_IDLE_LABEL);
      continue;
    }
    let value: number | string | null;
    if (column.kind === "day") {
      const day = row.daily[column.index];
      const full = day?.date === column.date ? excelTurnoverAmount(day[stockField], day.exact?.[stockField]) : null;
      value = full;
      if (column.half && full !== null) {
        value = typeof full === "number" && Number.isSafeInteger(full)
          ? excelTurnoverAmount(full / 2) : excelCalculatedAmount(multiplyTurnoverAmounts(new D(full), 0.5));
      }
      if (column.half || (column.index > 0 && column.index < periodDays - 1)) textDailyOperand ||= typeof value === "string";
      if (showProvenance && !column.half && value !== null && day?.stockCostEstimated) {
        (estimatedDates ??= []).push(column.date);
      }
      if (column.half && alignedDaily && typeof full !== "string" && typeof value !== "string") {
        const fullRef = `${column.index === 0 ? refs.fullFirst : refs.fullLast}${rowNumber}`;
        values.push({ formula: `IF(ISNUMBER(${fullRef}),${fullRef}/2,"")`, result: value ?? "" });
      } else {
        values.push(value);
      }
      continue;
    }
    switch (column.kind) {
      case "weighted": {
        const weighted = alignedDaily ? turnoverStandardDisplayValue(row, column, basis, periodDays) : null;
        weightedAmount = typeof weighted === "string" ? weighted : excelTurnoverAmount(weighted);
        value = weightedAmount;
        break;
      }
      case "average": value = averageAmount; break;
      case "sales": value = salesAmount; break;
      default: value = turnoverStandardValue(row, column, basis, periodDays);
    }
    let formula: string | undefined;
    if (!alignedDaily && value === null) {
      values.push(unavailable);
      continue;
    }
    switch (column.kind) {
      case "weighted": {
        if (!alignedDaily || textDailyOperand || typeof weightedAmount === "string") break;
        // Start and end at the half-days, excluding the duplicate full endpoints.
        // COUNT rejects blank, text and error cells without treating them as numeric zero.
        const range = `${refs.halfFirst}${rowNumber}:${refs.halfLast}${rowNumber}`;
        formula = `IFERROR(IF(COUNT(${range})=${periodDays},SUMIF(${range},">0"),${missing}),${missing})`;
        break;
      }
      case "average": {
        if (!alignedDaily || textDailyOperand || typeof weightedAmount === "string" || typeof averageAmount === "string" || (basis === "money" && entry.partialStock)) break;
        const start = `${refs.halfFirst}${rowNumber}`, end = `${refs.halfLast}${rowNumber}`;
        const sum = `${refs.weighted}${rowNumber}`;
        const weight = `COUNTIF(${start}:${end},">0")-IF(${start}>0,0.5,0)-IF(${end}>0,0.5,0)`;
        formula = `IFERROR(IF(ISNUMBER(${sum}),IF(${sum}=0,0,${sum}/(${weight})),${missing}),${missing})`;
        break;
      }
      case "coefficient": {
        if (typeof salesAmount === "string" || typeof averageAmount === "string" || (basis === "money" && (entry.partialStock || entry.partialSales))) break;
        const sales = `${refs.sales}${rowNumber}`, average = `${refs.average}${rowNumber}`;
        formula = `IFERROR(IF(AND(ISNUMBER(${sales}),ISNUMBER(${average}),${sales}>=0,${average}>0),${sales}/${average},${missing}),${missing})`;
        break;
      }
      case "sales": {
        if (typeof salesAmount === "string") break;
        const source = `${salesReference}${salesRow}`;
        formula = `IF(ISNUMBER(${source}),${source},${missing})`;
        break;
      }
      case "turnoverDays": {
        const coefficient = `${refs.coefficient}${rowNumber}`;
        formula = `IFERROR(IF(AND(ISNUMBER(${coefficient}),${coefficient}>0),${refs.periodDays}${rowNumber}/${coefficient},${missing}),${missing})`;
        break;
      }
    }
    if (showProvenance && row.stockCostEstimated && value !== null) {
      if (column.kind === "average") hasEstimatedAverage = true;
      if (column.kind === "weighted") hasEstimatedWeightedStock = true;
    }
    values.push(formula ? { formula, result: value ?? unavailable ?? "" } : value ?? unavailable);
  }
  const hasEstimatedSales = showProvenance && hasEstimatedSalesCost(row.periodSales);
  if (estimatedDates || hasEstimatedAverage || hasEstimatedWeightedStock || hasEstimatedSales) {
    const metrics: string[] = [];
    if (hasEstimatedWeightedStock) metrics.push("сумма остатков");
    if (hasEstimatedAverage) metrics.push("средний запас");
    if (estimatedDates) metrics.push(`дневные остатки: ${estimatedDates.length === periodDays ? "все даты" : estimatedDates.join(", ")}`);
    if (hasEstimatedSales) metrics.push("себестоимость продаж");
    values.push(`${turnoverCostEstimateLabel} · ${metrics.join("; ")}`);
  }
  return values;
}

function sectionRow(sheet: StreamingSheet, label: string, column: number, store?: string) {
  const row = sheet.addRow([]);
  row.font = { name: "Calibri", size: 11, bold: true };
  if (store !== undefined) row.getCell(1).value = store;
  row.getCell(column).value = label;
  row.getCell(column).alignment = { wrapText: true, vertical: "middle" };
  row.commit();
  return row.number;
}

async function finishSheet(workbook: StreamingWorkbook, sheet: StreamingSheet, signal: AbortSignal) {
  signal.throwIfAborted();
  const entryName = `xl/worksheets/sheet${sheet.id}.xml`;
  let onEntry!: (entry: { name: string }) => void;
  let onAbort!: () => void;
  const processed = new Promise<void>((resolve, reject) => {
    onEntry = entry => { if (entry.name.replace(/^\/+/, "") === entryName) resolve(); };
    onAbort = () => reject(signal.reason);
    workbook.zip.on("entry", onEntry);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    sheet.commit();
    await processed;
  } finally {
    workbook.zip.off("entry", onEntry);
    signal.removeEventListener("abort", onAbort);
  }
}

function addHeader(sheet: StreamingSheet, labels: string[]) {
  const row = sheet.addRow(labels);
  row.height = 30;
  row.eachCell(cell => {
    cell.font = { bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
  });
  return row;
}

function calculationHeader(column: TurnoverStandardColumn, basis: Basis): string {
  if (column.kind === "day") return column.half ? `${column.label} / 2` : column.label;
  if (basis === "money") {
    if (column.kind === "weighted" || column.kind === "average") return `${column.label}, ₸`;
    if (column.kind === "sales") return "Себестоимость продаж, ₸";
  }
  return column.label;
}

async function createSheets(workbook: StreamingWorkbook, report: TurnoverReport, days: string[], basis: Basis, signal: AbortSignal, totalsMatchRows: boolean) {
  const splitStores = report.params.profile !== "sample";
  const itemColumn = splitStores ? 3 : 2;
  const identity = [...(splitStores ? ["Магазин"] : []), "Группа", "Номенклатура", "Ед. учёта"];
  const identityColumns = [...(splitStores ? [{ width: 26 }] : []), { width: 28 }, { width: 44 }, { width: 13 }];
  const columns = turnoverStandardColumns(days);
  const firstDay = identity.length + 1;
  const firstSummary = firstDay + days.length + 2;
  const metric = (kind: TurnoverStandardColumn["kind"]) => firstDay + columns.findIndex(column => column.kind === kind);
  const refs: FormulaColumns = {
    fullFirst: columnLetter(firstDay), halfFirst: columnLetter(firstDay + 1),
    halfLast: columnLetter(firstSummary - 2), fullLast: columnLetter(firstSummary - 1),
    weighted: columnLetter(metric("weighted")), average: columnLetter(metric("average")),
    coefficient: columnLetter(metric("coefficient")), periodDays: columnLetter(metric("periodDays")), sales: columnLetter(metric("sales"))
  };
  const money = basis === "money";
  const storeTotals = report.totals.byStore;
  const salesCostSource = hasEstimatedSalesCost(report.totals.overall.periodSales)
    || (splitStores && storeTotals.some(({ total }) => hasEstimatedSalesCost(total.periodSales)))
    || report.rows.some(row => hasEstimatedSalesCost(row.periodSales));
  const hasVisibleStockSource = (row: TurnoverTotal) =>
    (row.stockCostEstimated && (numeric(row.averageCost) || row.exact?.averageCost !== undefined)) ||
    row.daily.some(day => day.stockCostEstimated && (numeric(day.stockCost) || day.exact?.stockCost !== undefined));
  const costSource = money && (salesCostSource ||
    hasVisibleStockSource(report.totals.overall) ||
    (splitStores && storeTotals.some(({ total }) => hasVisibleStockSource(total))) ||
    report.rows.some(hasVisibleStockSource)
  );
  const unavailable = report.params.includeIncomplete ? "n/a" : null;
  const salesReference = `'${SALES_SHEET}'!${columnLetter(identity.length + (money ? 2 : 1))}`;
  const calculation: CalculationLayout = { columns, refs, basis, periodDays: days.length, salesReference, unavailable, costSource };
  const views: ExcelJS.AddWorksheetOptions["views"] = [{ state: "frozen", xSplit: itemColumn, ySplit: 1 }];
  const main = workbook.addWorksheet(money ? MAIN_MONEY : MAIN_UNITS, {
    views, properties: { outlineLevelCol: 1, outlineProperties: { summaryBelow: true, summaryRight: true } }
  }) as StreamingSheet;
  const sales = workbook.addWorksheet(SALES_SHEET, { views }) as StreamingSheet;
  const measureFormat = money ? MONEY_FORMAT : QUANTITY_FORMAT;
  main.columns = [...identityColumns, ...columns.map((column, index) => {
    if (column.kind === "day") return { width: 11, hidden: true, outlineLevel: 1, style: { numFmt: measureFormat } };
    const numFmt = column.kind === "periodDays" ? "0" : column.kind === "coefficient" || column.kind === "turnoverDays"
      ? "0.00" : measureFormat;
    // ExcelJS coalesces adjacent equal-width/style columns without comparing `collapsed`.
    return { width: firstDay + index === firstSummary ? 24 : 19, style: { numFmt } };
  })];
  if (costSource) main.getColumn(identity.length + columns.length + 1).width = 38;
  // Excel needs a single collapse flag on the visible summary column to the right of the hidden detail.
  // Override only these instances; ExcelJS derives the flag from outlineLevel on the detail columns.
  const detail = { get: () => false };
  for (let index = firstDay; index < firstSummary; index++) {
    Object.defineProperty(main.getColumn(index), "collapsed", detail);
  }
  Object.defineProperty(main.getColumn(firstSummary), "collapsed", { get: () => true });
  sales.columns = [...identityColumns, { width: 16, style: { numFmt: QUANTITY_FORMAT } }, { width: 25, style: { numFmt: MONEY_FORMAT } }];
  if (salesCostSource) sales.getColumn(identity.length + 3).width = 29;
  setFullPageSetup(main);
  if (money) setFullPageSetup(sales);
  else sales.pageSetup.margins = MARGINS;
  const { poorStart, mediumStart, goodStart } = TURNOVER_COEFFICIENT_THRESHOLDS;
  const mainLabels = [...identity, ...columns.map(column => calculationHeader(column, basis))];
  if (costSource) mainLabels.push("Источник стоимости");
  const mainHeader = addHeader(main, mainLabels);
  mainHeader.getCell(refs.coefficient).note = `Коэффициент: Плохо [${poorStart}; ${mediumStart}) · Средне [${mediumStart}; ${goodStart}) · Хорошо ≥ ${goodStart}`;
  mainHeader.commit();
  const salesLabels = [...identity, "Кол-во", "Продажи за период по себестоимости, ₸"];
  if (salesCostSource) salesLabels.push("Источник стоимости");
  addHeader(sales, salesLabels).commit();
  const unitLabels = turnoverUnitLabels(report.totals.byUnit);
  let firstCoefficientRow: number | undefined;
  let lastCoefficientRow = 0, lastRow = 1, beforeOverall = 1;
  const addProduct = (entry: RowInput, footer = false) => {
    const alignedDaily = entry.row.daily.length === days.length && entry.row.daily.every((day, index) => day.date === days[index]);
    if (!footer && !alignedDaily) throw new Error("Для сводного отчёта нужны дневные остатки за весь период");
    const { quantity, cost, exact, estimated } = entry.row.periodSales;
    const salesQty = entry.quantity ? excelTurnoverAmount(quantity, exact?.quantity) : null;
    const salesCost = entry.money ? excelTurnoverAmount(cost, exact?.cost) : null;
    const salesValues = [
      ...entry.context,
      entry.quantity ? salesQty ?? unavailable : null,
      entry.money ? salesCost ?? unavailable : null
    ];
    if (salesCostSource && estimated && salesCost !== null) salesValues.push(turnoverCostEstimateLabel);
    const salesRow = sales.addRow(salesValues);
    const mainRow = main.addRow([]);
    mainRow.values = mainCellValues(entry, calculation, mainRow.number, salesRow.number, alignedDaily, money ? salesCost : salesQty);
    if (footer) for (const row of [mainRow, salesRow]) {
      row.font = { name: "Calibri", size: 11, bold: true };
      row.eachCell(cell => { cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } }; });
      if (entry.row.unit === null) row.getCell(itemColumn).note = "Количество в итогах не складывается: разные или неизвестные единицы.";
    }
    if (entry.partialSales) {
      const note = hasEstimatedSalesCost(entry.row.periodSales)
        ? "Неполная сумма: только по известным стоимостям продаж, в т. ч. расчётная оценка."
        : "Неполная сумма: только по известным стоимостям продаж.";
      const target = salesRow.getCell(identity.length + 2);
      target.note = note;
      target.numFmt = '"Частично: "#,##0.00';
      if (money) {
        const linked = mainRow.getCell(refs.sales);
        linked.note = note;
        linked.numFmt = target.numFmt;
      }
    }
    if (money && entry.partialStock) {
      const average = mainRow.getCell(refs.average);
      average.note = "Неполная сумма: только по известным стоимостям остатков.";
      average.numFmt = '"Частично: "#,##0.00';
    }
    if (entry[basis]) styleTurnoverCoefficient(mainRow.getCell(refs.coefficient), money ? entry.row.turnoverCost : entry.row.turnoverQty);
    firstCoefficientRow ??= mainRow.number;
    lastCoefficientRow = mainRow.number;
    lastRow = mainRow.number;
    mainRow.commit();
    salesRow.commit();
  };
  const addIdle = (label: string, store: string | null, group: string | null, start: number, end: number, overall = false) => {
    if (start === end || (report.idleStockCertified !== true && !(overall && report.idleStockCertified === false))) return;
    const context = [...(splitStores ? [store] : []), group, label, null];
    const mainRow = main.addRow(context), salesRow = sales.addRow(context);
    const excluded = overall ? report.excludedIncompleteRows ?? 0 : 0;
    const totals = report.idleStockCertified ? previewIdleTotals(report.rows, start, end) : null;
    for (const [row, column] of [[mainRow, firstSummary], [salesRow, identity.length + 1]] as const) {
      row.font = { name: "Calibri", size: 11, bold: true };
      row.getCell(itemColumn).alignment = { wrapText: true, vertical: "middle" };
      if (!totals) {
        row.getCell(column).value = "ТБД не рассчитан";
        row.getCell(itemColumn).note = "Не подтверждена полная загрузка продаж, возвратов, чеков или поступлений за период.";
        row.commit();
        continue;
      }
      const noun = overall && splitStores ? "позиций (магазин × SKU)" : "SKU";
      const counts = `Без движения: ${totals.idle} из ${totals.skus} ${noun}`;
      const qty = totals.byUnit.map(unit => {
        const value = unit.exact?.quantity ?? unit.quantity;
        return `${value === null ? "—" : String(value).replace(".", ",")} ${unitLabels.get(unit.unitKey) ?? turnoverUnitDisplayName(unit.unit, unit.unitKey)}`;
      });
      if (totals.unknownUnit) qty.push(`${totals.unknownUnit} без единицы`);
      const unavailableCost = totals.idle > 0 && totals.stockCost === null && totals.exact?.stockCost === undefined;
      const notes = [totals.partialStockCost && "Неполная сумма", totals.stockCostEstimated && "расчётная оценка",
        unavailableCost && "Стоимость не рассчитана", excluded > 0 && `без учёта ${excluded} строк без полного расчёта`]
        .filter(Boolean).join(" · ");
      const percentage = row.getCell(row === mainRow ? column + 3 : column);
      percentage.value = totals.idle / totals.skus;
      percentage.numFmt = '"ТБД "0.00%';
      const cost = row.getCell(row === mainRow ? column + 4 : column + 1);
      cost.value = excelTurnoverAmount(totals.stockCost, totals.exact?.stockCost);
      cost.numFmt = '#,##0.00" ₸"';
      const stock = row.getCell(itemColumn + 1);
      stock.value = row === mainRow ? (qty.length ? qty.join(" · ") : null) : [`${totals.idle} из ${totals.skus}`, ...qty].join("\n");
      stock.alignment = { wrapText: true, vertical: "middle" };
      row.height = stock.value !== null || notes ? Math.min(96, 18 + 14 * (qty.length + 1)) : 30;
      if (row === mainRow) {
        row.getCell(column).value = totals.idle;
        row.getCell(column).numFmt = '"Без движения: "0';
        row.getCell(column + 1).value = totals.skus;
        row.getCell(column + 1).numFmt = '"Из "0';
        row.getCell(column + 5).value = notes || null;
        row.getCell(column + 5).alignment = { wrapText: true, vertical: "middle" };
      } else if (notes) {
        cost.note = notes;
      }
      row.getCell(itemColumn).note = [
        counts, qty.length && `Остаток: ${qty.join(" · ")}`, notes,
        overall && "Весь выгруженный отбор; фильтры листа не меняют итог."
      ].filter(Boolean).join("\n");
      row.commit();
    }
    lastRow = mainRow.number;
  };
  let written = 0;
  for (const entry of reportLayout(report, splitStores)) {
    signal.throwIfAborted();
    if (entry.kind === "section") {
      lastRow = sectionRow(main, entry.label, entry.column, entry.store);
      sectionRow(sales, entry.label, entry.column, entry.store);
    } else if (entry.kind === "category") {
      const { group, store, start, end } = entry;
      const { total, byUnit } = categoryPreviewTotals(report.rows, start, end, days, money);
      const label = "ИТОГО по категории";
      const prefix = [...(splitStores ? [store] : []), group, label];
      if (!money) for (const unit of byUnit) {
        addProduct({ row: unit, quantity: true, money: false,
          context: [...prefix, unitLabels.get(unit.unitKey) ?? turnoverUnitDisplayName(unit.unit, unit.unitKey)] }, true);
      }
      addProduct({ row: total, quantity: false, money: true, context: [...prefix, "₸"],
        partialStock: total.partialStockCost, partialSales: total.partialSalesCost }, true);
      addIdle("ТБД по категории", store, group, start, end);
    } else if (entry.kind === "total") {
      const overall = entry.store === null;
      if (overall) beforeOverall = lastRow;
      if (entry.row) {
        const authoritative = entry.row;
        const values = totalsMatchRows && entry.start < entry.end
          ? previewMoneyTotals(report.rows, entry.start, entry.end, days, authoritative) : null;
        const scopeTotal = values && values !== authoritative
          ? { ...authoritative, ...values,
            turnoverCost: values.partialStockCost || values.partialSalesCost ? null : authoritative.turnoverCost,
            periodSales: { ...authoritative.periodSales, ...values.periodSales } } : authoritative;
        // The standard quantity sheet still needs the monetary scope row on its sales sheet.
        for (const total of turnoverStandardTotalRows(entry.label, scopeTotal, entry.byUnit ?? [], money ? "money" : "both", unitLabels)) {
          const unit = total.row.unit === null ? null : turnoverUnitDisplayName(total.row.unit, total.key);
          const context = [...(splitStores ? [entry.store] : []), null, total.label, unit];
          const quantity = money ? total.row.unit !== null : total.quantity;
          addProduct({ row: total.row, quantity, money: total.money, context,
            partialStock: total.money && values?.partialStockCost, partialSales: total.money && values?.partialSalesCost }, true);
        }
      }
      addIdle(overall ? "ТБД по всему отбору" : "ТБД по магазину", entry.store, null, entry.start, entry.end, overall);
    } else {
      const row = entry.row;
      const context = [...(splitStores ? [storeLabel(row)] : []), groupLabel(row), row.name, turnoverUnitDisplayName(row.unit)];
      addProduct({ row, quantity: true, money: true, context });
    }
    if (++written % 1024 === 0) {
      await setImmediate();
      signal.throwIfAborted();
      if (workbook.stream.writableNeedDrain) await once(workbook.stream, "drain", { signal });
    }
  }
  if (beforeOverall > 1) {
    main.autoFilter = `A1:${columnLetter(mainLabels.length)}${beforeOverall}`;
    sales.autoFilter = `A1:${columnLetter(salesLabels.length)}${beforeOverall}`;
  }
  if (firstCoefficientRow !== undefined) {
    formatTurnoverCoefficientRange(main, refs.coefficient, firstCoefficientRow, lastCoefficientRow);
  }
  await finishSheet(workbook, main, signal);
  await finishSheet(workbook, sales, signal);
}

export async function writeTurnoverSampleWorkbook(report: TurnoverReport, output: Writable): Promise<void> {
  const source = report;
  report = completeTurnoverReport(source);
  if (output.destroyed) throw new Error("Excel download was closed");
  if (report.params.groupBy !== "sku") throw new Error("Сводный отчёт формируется по товарам (SKU)");
  const days = turnoverStandardDates(report.params.from, report.params.to);
  if (days.length < 2) throw new Error("Сводный отчёт требует период не менее 2 календарных дней");
  const basis = report.params.mode === "money" ? "money" : "quantity";
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: true }) as StreamingWorkbook;
  const canceled = new AbortController();
  const onError = (error: Error) => canceled.abort(error);
  const onClose = () => { if (!output.writableFinished) canceled.abort(new Error("Excel download was closed")); };
  output.once("error", onError);
  output.once("close", onClose);
  workbook.zip.once("error", onError);
  const interrupted = once(canceled.signal, "abort");
  try {
    await createSheets(workbook, report, days, basis, canceled.signal, report === source);
    canceled.signal.throwIfAborted();
    await Promise.race([
      workbook.commit(),
      interrupted.then(() => { throw canceled.signal.reason; })
    ]);
  } catch (error) {
    workbook.zip.abort();
    output.destroy();
    throw error;
  } finally {
    output.removeListener("error", onError);
    output.removeListener("close", onClose);
    workbook.zip.removeListener("error", onError);
    canceled.abort();
  }
}
