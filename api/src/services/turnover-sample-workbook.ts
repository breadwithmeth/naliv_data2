import ExcelJS from "exceljs";
import { once } from "node:events";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { TurnoverMode, TurnoverReport, TurnoverRow, TurnoverSales, TurnoverTotal } from "./turnover-types.js";
import type { TurnoverStandardColumn, TurnoverStandardMetrics } from "./turnover-presentation.js";
import { formatTurnoverCoefficientRange, styleTurnoverCoefficient } from "./turnover-coefficient-workbook.js";
import {
  TURNOVER_IDLE_LABEL, turnoverStandardColumns, turnoverStandardDates, turnoverStandardTotalRows,
  turnoverStandardDisplayValue, turnoverStandardValue, turnoverUnitDisplayName, turnoverUnitLabels
} from "./turnover-presentation.js";
import { completeTurnoverReport, TURNOVER_COEFFICIENT_THRESHOLDS } from "./turnover-domain.js";
import { D, amountNumber, multiplyTurnoverAmounts, turnoverAmounts, type Decimal } from "./turnover-decimal.js";
import { knownPeriodSalesCost, previewIdleTotals, previewMoneyTotals } from "./turnover-scope-totals.js";
import { TurnoverFilterSummary } from "./turnover-filter-summary.js";

const MAIN_UNITS = "рассчет оборачиваемости";
const MAIN_MONEY = "рассчет оборачиваемости ";
const SALES_SHEET = "Продажи за период ";
const QUANTITY_FORMAT = "#,##0.##";
const MONEY_FORMAT = '#,##0.00" ₸"';
const PARTIAL_MONEY_FORMAT = '"Частично: "#,##0.00" ₸";"Частично: "-#,##0.00" ₸";"Частично: "0.00" ₸";"Частично: "@" ₸"';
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
  salesReference: string; salesKeys: string; salesValues: string; salesKey: string; unavailable: "n/a" | null;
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
  entry: RowInput, layout: CalculationLayout, rowNumber: number, salesRow: number, alignedDaily: boolean, salesAmount: number | string | null, product: boolean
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
        const direct = `${salesReference}${salesRow}`;
        const directValue = `IF(ISNUMBER(${direct}),${direct},${missing})`;
        if (product) {
          // The sales sheet can be sorted independently. Follow the sortable
          // position ID, not a possibly homonymous SKU or its old coordinates.
          const found = `INDEX(${layout.salesValues},MATCH(${salesRow},${layout.salesKeys},0))`;
          formula = `IF(${layout.salesKey}$${salesRow}=${salesRow},${directValue},IF(ISNUMBER(${found}),${found},${missing}))`;
        } else formula = directValue;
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

// Optional decimal places in Excel can leave a trailing separator on integers.
function formatWholeQuantity(cell: ExcelJS.Cell) {
  if (cell.numFmt !== QUANTITY_FORMAT) return;
  const value = cell.result ?? cell.value;
  if (typeof value === "number" && (Number.isInteger(value) || (Math.abs(value - Math.round(value)) < 0.01 &&
      new D(value).toDecimalPlaces(2, D.ROUND_HALF_UP).isInteger()))) cell.numFmt = "#,##0";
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
    || report.rows.some(row => hasEstimatedSalesCost(row.periodSales) || (row.periodSales.cost === null &&
      row.periodSales.exact?.cost === undefined && row.daily.some(day => day.salesCostEstimated && (day.salesCost !== null || day.exact?.salesCost !== undefined))));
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
  const expandedDetail = { get: () => false };
  for (let index = firstDay; index < firstSummary; index++) {
    Object.defineProperty(main.getColumn(index), "collapsed", expandedDetail);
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
  const salesLabels = [...identity, "Кол-во", "Продажи за период по себестоимости, ₸"];
  if (salesCostSource) salesLabels.push("Источник стоимости");
  const mainId = mainLabels.length + 1, salesId = salesLabels.length + 1;
  main.getColumn(mainId).hidden = sales.getColumn(salesId).hidden = true;
  const mainSummary = new TurnoverFilterSummary(main, report, mainId + 1, splitStores,
    { item: itemColumn, ...(money ? { money: metric("sales") } : { quantity: metric("sales") }) });
  const salesSummary = new TurnoverFilterSummary(sales, report, salesId + 1, splitStores,
    { item: itemColumn, quantity: identity.length + 1, money: identity.length + 2 });
  // A split position can have two headers, two subtotals and a store separator.
  const limit = Math.min(1048576, Math.max(2, 1 + report.rows.length * (splitStores ? 6 : 3)));
  const sourceCol = columnLetter(identity.length + (money ? 2 : 1)), sourceId = columnLetter(salesId);
  const calculation: CalculationLayout = { columns, refs, basis, periodDays: days.length, salesReference, unavailable, costSource,
    salesKeys: `'${SALES_SHEET}'!$${sourceId}$2:$${sourceId}$${limit}`, salesKey: `'${SALES_SHEET}'!$${sourceId}`,
    salesValues: `'${SALES_SHEET}'!$${sourceCol}$2:$${sourceCol}$${limit}` };
  const mainHeader = addHeader(main, mainLabels);
  mainHeader.getCell(refs.coefficient).note = `Коэффициент: Плохо [${poorStart}; ${mediumStart}) · Средне [${mediumStart}; ${goodStart}) · Хорошо ≥ ${goodStart}`;
  mainHeader.commit();
  addHeader(sales, salesLabels).commit();
  const unitLabels = turnoverUnitLabels(report.totals.byUnit);
  let firstProduct = 0, lastProduct = 1, filterEnd = 1;
  const addProduct = (entry: RowInput, source?: TurnoverRow) => {
    const alignedDaily = entry.row.daily.length === days.length && entry.row.daily.every((day, index) => day.date === days[index]);
    if (source && !alignedDaily) throw new Error("Для сводного отчёта нужны дневные остатки за весь период");
    const contribution = source ? knownPeriodSalesCost(source, days) : null;
    if (contribution?.partial && contribution.value !== null) {
      const fields = turnoverAmounts({ cost: contribution.value });
      const periodSales = { ...entry.row.periodSales, ...fields, estimated: contribution.estimated ? true as const : undefined,
        exact: { ...entry.row.periodSales.exact, ...fields.exact } };
      entry = { ...entry, partialSales: true, row: { ...entry.row, periodSales, turnoverCost: null, turnoverCostDays: null } };
    }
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
    mainRow.values = mainCellValues(entry, calculation, mainRow.number, salesRow.number, alignedDaily, money ? salesCost : salesQty, source !== undefined);
    formatWholeQuantity(salesRow.getCell(identity.length + 1));
    if (!money) mainRow.eachCell(formatWholeQuantity);
    if (source && contribution) {
      mainRow.getCell(mainId).value = mainRow.number;
      salesRow.getCell(salesId).value = salesRow.number;
      mainSummary.product(mainRow, source, contribution);
      salesSummary.product(salesRow, source, contribution);
    } else for (const row of [mainRow, salesRow]) {
      row.font = { name: "Calibri", size: 11, bold: true };
      row.eachCell(cell => { cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } }; });
      if (entry.row.unit === null) row.getCell(itemColumn).note = "Количество в итогах не складывается: разные или неизвестные единицы.";
    }
    // Excel applies the fourth format section to exact amounts stored as text.
    if (entry.partialSales) {
      const note = hasEstimatedSalesCost(entry.row.periodSales)
        ? "Неполная сумма: только по известным стоимостям продаж, в т. ч. расчётная оценка."
        : "Неполная сумма: только по известным стоимостям продаж.";
      const target = salesRow.getCell(identity.length + 2);
      target.note = note;
      target.numFmt = PARTIAL_MONEY_FORMAT;
      if (money) {
        const linked = mainRow.getCell(refs.sales);
        linked.note = note;
        linked.numFmt = target.numFmt;
      }
    }
    if (money && entry.partialStock) {
      const average = mainRow.getCell(refs.average);
      average.note = "Неполная сумма: только по известным стоимостям остатков.";
      average.numFmt = PARTIAL_MONEY_FORMAT;
    }
    if (entry[basis]) styleTurnoverCoefficient(mainRow.getCell(refs.coefficient), money ? entry.row.turnoverCost : entry.row.turnoverQty);
    if (source) {
      firstProduct ||= mainRow.number;
      lastProduct = mainRow.number;
    }
    mainRow.commit();
    salesRow.commit();
    return mainRow.number;
  };
  for (let i = 0; i < report.rows.length; i++) {
    signal.throwIfAborted();
    const row = report.rows[i]!, previous = report.rows[i - 1];
    const storeChanged = splitStores && (!previous || previous.storeKey !== row.storeKey);
    const store = splitStores ? storeLabel(row) : undefined;
    if (storeChanged) {
      sectionRow(main, store!, 1);
      sectionRow(sales, store!, 1);
    }
    const group = groupLabel(row);
    if (storeChanged || !previous || previous.rootGroupKey !== row.rootGroupKey) {
      sectionRow(main, group, splitStores ? 2 : 1, store);
      sectionRow(sales, group, splitStores ? 2 : 1, store);
    }
    addProduct({ row, quantity: true, money: true,
      context: [...(store === undefined ? [] : [store]), group, row.name, turnoverUnitDisplayName(row.unit)] }, row);
    const next = report.rows[i + 1];
    const lastInStore = splitStores && (!next || next.storeKey !== row.storeKey);
    if (!next || lastInStore || next.rootGroupKey !== row.rootGroupKey) {
      mainSummary.endCategory(store, group);
      filterEnd = salesSummary.endCategory(store, group);
    }
    if (lastInStore) {
      mainSummary.endStore(store!);
      filterEnd = salesSummary.endStore(store!);
      if (next) {
        main.addRow([]).commit();
        sales.addRow([]).commit();
      }
    }
    if ((i + 1) % 1024 === 0) {
      await setImmediate();
      if (workbook.stream.writableNeedDrain) await once(workbook.stream, "drain", { signal });
    }
  }
  main.autoFilter = `A1:${columnLetter(mainId)}${filterEnd}`;
  sales.autoFilter = `A1:${columnLetter(salesId)}${filterEnd}`;
  if (firstProduct) formatTurnoverCoefficientRange(main, refs.coefficient, firstProduct, lastProduct);
  mainSummary.finish();
  salesSummary.finish();

  // These are server totals for the original export, not totals for visible rows.
  for (const sheet of [main, sales]) {
    const heading = sheet.addRow([]);
    const cell = heading.getCell(itemColumn);
    cell.value = "Итого по всей выгрузке — без учёта фильтра";
    cell.font = { bold: true };
    cell.alignment = { vertical: "middle", shrinkToFit: true };
    heading.height = 18;
    heading.commit();
  }
  const authoritative = report.totals.overall;
  const values = totalsMatchRows && report.rows.length
    ? previewMoneyTotals(report.rows, 0, report.rows.length, days, authoritative) : null;
  const total = values && values !== authoritative
    ? { ...authoritative, ...values,
      turnoverCost: values.partialStockCost || values.partialSalesCost ? null : authoritative.turnoverCost,
      periodSales: { ...authoritative.periodSales, ...values.periodSales } } : authoritative;
  let firstTotal = 0, lastTotal = 0;
  for (const footer of turnoverStandardTotalRows("ИТОГО", total, report.totals.byUnit, money ? "money" : "both", unitLabels)) {
    const unit = footer.row.unit === null ? null : turnoverUnitDisplayName(footer.row.unit, footer.key);
    lastTotal = addProduct({ row: footer.row, quantity: money ? footer.row.unit !== null : footer.quantity, money: footer.money,
      context: [...(splitStores ? [null] : []), null, footer.label, unit],
      partialStock: footer.money && values?.partialStockCost, partialSales: footer.money && values?.partialSalesCost });
    firstTotal ||= lastTotal;
  }
  if (firstTotal) formatTurnoverCoefficientRange(main, refs.coefficient, firstTotal, lastTotal);
  const idle = report.idleStockCertified ? previewIdleTotals(report.rows, 0, report.rows.length) : null;
  const idleText = !report.rows.length ? "Нет позиций" : !idle ? "ТБД не рассчитан"
    : `${idle.idle} из ${idle.skus} (${idle.share!.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%)`;
  const detail: string[] = [];
  if (idle) {
    detail.push(splitStores ? "Позиция — магазин × SKU." : "Позиция — SKU.");
    const quantities = idle.byUnit.map(unit => {
      const value = unit.exact?.quantity ?? unit.quantity;
      return `${String(value ?? "—").replace(".", ",")} ${unitLabels.get(unit.unitKey) ?? turnoverUnitDisplayName(unit.unit, unit.unitKey)}`;
    });
    if (idle.unknownUnit) quantities.push(`${idle.unknownUnit} без единицы`);
    if (quantities.length) detail.push(`Остаток: ${quantities.join(" · ")}`);
    const cost = idle.exact?.stockCost ?? idle.stockCost;
    if (cost !== null) detail.push(`Стоимость остатка: ${idle.partialStockCost ? "Частично: " : ""}${String(cost).replace(".", ",")} ₸${idle.stockCostEstimated ? " (расчётная оценка)" : ""}`);
    else if (idle.idle) detail.push("Стоимость остатка не рассчитана.");
  } else if (report.rows.length) detail.push("Полнота данных о движении не подтверждена.");
  if (report.excludedIncompleteRows) detail.push(`Без учёта ${report.excludedIncompleteRows} строк без полного расчёта.`);
  for (const sheet of [main, sales]) {
    const row = sheet.addRow(["ТБД по всему отбору"]);
    row.font = { bold: true };
    row.getCell(itemColumn).value = idleText;
    row.getCell(itemColumn).note = [...detail, "Фильтры листа не меняют этот итог."].join("\n");
    row.commit();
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
