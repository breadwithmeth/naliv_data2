import ExcelJS from "exceljs";
import { once } from "node:events";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { TurnoverMode, TurnoverRow, TurnoverSales, TurnoverStandardReport, TurnoverStandardRow, TurnoverTotal } from "./turnover-types.js";
import type { TurnoverStandardColumn, TurnoverStandardMetrics } from "./turnover-presentation.js";
import { formatTurnoverCoefficientRange, styleTurnoverCoefficient } from "./turnover-coefficient-workbook.js";
import {
  PROFIT_LABEL, PROFIT_NOTE, PURCHASE_LABEL, PURCHASE_QTY_LABEL, RETAIL_LABEL, RETAIL_NOTE, SOLD_LABEL, TURNOVER_IDLE_LABEL, turnoverStandardColumns, turnoverStandardDates,
  turnoverStandardDisplayValue, turnoverStandardValue, turnoverUnitDisplayName
} from "./turnover-presentation.js";
import { completeTurnoverReport, TURNOVER_COEFFICIENT_THRESHOLDS } from "./turnover-domain.js";
import { D, amountNumber, multiplyTurnoverAmounts, turnoverAmounts, type Decimal } from "./turnover-decimal.js";
import { excessStockCost, knownPeriodSalesCost } from "./turnover-scope-totals.js";
import { TurnoverFilterSummary } from "./turnover-filter-summary.js";

const SHEET_NAME = "Оборачиваемость";
const QUANTITY_FORMAT = "#,##0.##";
const MONEY_FORMAT = '#,##0.00" ₸"';
const PROFIT_FORMAT = '0.00"%"';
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
  partialSales?: boolean };
type CalculationLayout = {
  columns: readonly TurnoverStandardColumn[]; refs: FormulaColumns; basis: Basis; periodDays: number; unavailable: "n/a" | null;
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

function storeLabel(row: TurnoverStandardRow) {
  return row.storeKey === null ? "Магазин не определён" : row.storeName || "Магазин без названия";
}

function groupLabel(row: TurnoverStandardRow) {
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
  entry: RowInput, layout: CalculationLayout, rowNumber: number, alignedDaily: boolean, salesAmount: number | string | null
): ExcelJS.CellValue[] {
  const { row, context: values } = entry;
  const { columns, refs, basis, periodDays, unavailable } = layout;
  const stockField = basis === "money" ? "stockCost" : "quantity";
  const averageField = basis === "money" ? "averageCost" : "averageQty";
  const averageAmount = entry[basis] ? excelTurnoverAmount(row[averageField], row.exact?.[averageField], basis === "money" ? 2 : 3) : null;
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
        if (!alignedDaily || textDailyOperand || typeof weightedAmount === "string" || typeof averageAmount === "string") break;
        const start = `${refs.halfFirst}${rowNumber}`, end = `${refs.halfLast}${rowNumber}`;
        const sum = `${refs.weighted}${rowNumber}`;
        const weight = `COUNTIF(${start}:${end},">0")-IF(${start}>0,0.5,0)-IF(${end}>0,0.5,0)`;
        formula = `IFERROR(IF(ISNUMBER(${sum}),IF(${sum}=0,0,${sum}/(${weight})),${missing}),${missing})`;
        break;
      }
      case "coefficient": {
        if (typeof salesAmount === "string" || typeof averageAmount === "string" || (basis === "money" && entry.partialSales)) break;
        const sales = `${refs.sales}${rowNumber}`, average = `${refs.average}${rowNumber}`;
        formula = `IFERROR(IF(AND(ISNUMBER(${sales}),ISNUMBER(${average}),${sales}>=0,${average}>0),${sales}/${average},${missing}),${missing})`;
        break;
      }
      case "turnoverDays": {
        const coefficient = `${refs.coefficient}${rowNumber}`;
        formula = `IFERROR(IF(AND(ISNUMBER(${coefficient}),${coefficient}>0),${refs.periodDays}${rowNumber}/${coefficient},${missing}),${missing})`;
        break;
      }
    }
    values.push(formula ? { formula, result: value ?? unavailable ?? "" } : value ?? unavailable);
  }
  return values;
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

async function createSheets(workbook: StreamingWorkbook, report: TurnoverStandardReport, days: string[], basis: Basis, signal: AbortSignal) {
  const splitStores = report.params.profile !== "sample";
  const itemColumn = splitStores ? 3 : 2;
  const identity = [...(splitStores ? ["Магазин"] : []), "Группа", "Номенклатура", "Ед. учёта"];
  // Totals rows never wrap, so the label columns fit the longest store and group name.
  let storeWidth = 26, groupWidth = 30;
  for (const row of report.rows) {
    if (splitStores) storeWidth = Math.max(storeWidth, storeLabel(row).length + 2);
    groupWidth = Math.max(groupWidth, groupLabel(row).length + 2);
  }
  const identityColumns = [...(splitStores ? [{ width: Math.min(storeWidth, 45) }] : []), { width: Math.min(groupWidth, 45) }, { width: 44 }, { width: 13 }];
  const money = basis === "money";
  // A quantity report opens with the figures of the profitability; a money report has none of them.
  const profitColumns = money ? [] : [
    { label: SOLD_LABEL, width: 16, numFmt: QUANTITY_FORMAT },
    { label: RETAIL_LABEL, width: 24, numFmt: MONEY_FORMAT },
    { label: PURCHASE_QTY_LABEL, width: 16, numFmt: QUANTITY_FORMAT },
    { label: PURCHASE_LABEL, width: 24, numFmt: MONEY_FORMAT },
    { label: PROFIT_LABEL, width: 20, numFmt: PROFIT_FORMAT }
  ];
  const columns = turnoverStandardColumns(days).filter(column => money || column.kind !== "sales");
  const firstProfit = identity.length + 1;
  const profit = { sold: firstProfit, revenue: firstProfit + 1, purchaseQty: firstProfit + 2, purchaseCost: firstProfit + 3, percent: firstProfit + 4 };
  const firstDay = firstProfit + profitColumns.length;
  const firstSummary = firstDay + days.length + 2;
  const metric = (kind: TurnoverStandardColumn["kind"]) => firstDay + columns.findIndex(column => column.kind === kind);
  const refs: FormulaColumns = {
    fullFirst: columnLetter(firstDay), halfFirst: columnLetter(firstDay + 1),
    halfLast: columnLetter(firstSummary - 2), fullLast: columnLetter(firstSummary - 1),
    weighted: columnLetter(metric("weighted")), average: columnLetter(metric("average")),
    coefficient: columnLetter(metric("coefficient")), periodDays: columnLetter(metric("periodDays")), sales: columnLetter(money ? metric("sales") : profit.sold)
  };
  const unavailable = report.params.includeIncomplete ? "n/a" : null;
  const missing = unavailable ? '"n/a"' : '""';
  const views: ExcelJS.AddWorksheetOptions["views"] = [{ state: "frozen", xSplit: itemColumn, ySplit: 1 }];
  const sheet = workbook.addWorksheet(SHEET_NAME, {
    views, properties: { outlineLevelCol: 1, outlineProperties: { summaryBelow: true, summaryRight: true } }
  }) as StreamingSheet;
  const measureFormat = money ? MONEY_FORMAT : QUANTITY_FORMAT;
  // A quantity report also shows the preview's cost view; a money report already is one.
  const costColumns = money ? [] : [
    { label: "Средний запас, ₸", width: 26, numFmt: MONEY_FORMAT },
    { label: "Себестоимость продаж, ₸", width: 26, numFmt: MONEY_FORMAT },
    { label: "Излишек запаса, ₸", width: 24, numFmt: MONEY_FORMAT }
  ];
  const firstCost = firstDay + columns.length;
  const cost = { stock: firstCost, sales: firstCost + 1, excess: firstCost + 2 };
  const totals: ConstructorParameters<typeof TurnoverFilterSummary>[4] = {
    ...(splitStores ? { store: 1 } : {}), category: itemColumn - 1, idle: itemColumn, unit: itemColumn + 1,
    // A money report has no quantity columns; its totals show the quantity sold under the period length.
    ...(money ? { quantity: { label: "Продано", column: metric("periodDays") },
      stock: metric("average"), sales: metric("sales"), excess: metric("coefficient") } : {
      quantity: { label: SOLD_LABEL, column: profit.sold }, purchaseQty: profit.purchaseQty,
      stock: cost.stock, sales: cost.sales, excess: cost.excess, revenue: profit.revenue, purchase: profit.purchaseCost, profit: profit.percent,
      ratios: {
        days: columns.flatMap((column, offset) => column.kind === "day"
          ? [{ column: firstDay + offset, index: column.index, half: column.half, label: calculationHeader(column, basis) }] : []),
        weighted: metric("weighted"), average: metric("average"), coefficient: metric("coefficient"),
        periodDays: metric("periodDays"), turnoverDays: metric("turnoverDays")
      }
    })
  };
  sheet.columns = [...identityColumns, ...profitColumns.map(({ width, numFmt }) => ({ width, style: { numFmt } })), ...columns.map((column, index) => {
    if (column.kind === "day") return { width: 11, hidden: true, outlineLevel: 1, style: { numFmt: measureFormat } };
    const numFmt = column.kind === "periodDays" ? "0" : column.kind === "coefficient" ? "0.00"
      : column.kind === "turnoverDays" ? "#,##0.00" : measureFormat;
    // ExcelJS coalesces adjacent equal-width/style columns without comparing `collapsed`.
    return { width: firstDay + index === firstSummary ? 24 : 19, style: { numFmt } };
  }), ...costColumns.map(({ width, numFmt }) => ({ width, style: { numFmt } }))];
  // Excel needs a single collapse flag on the visible summary column to the right of the hidden detail.
  // Override only these instances; ExcelJS derives the flag from outlineLevel on the detail columns.
  const expandedDetail = { get: () => false };
  for (let index = firstDay; index < firstSummary; index++) {
    Object.defineProperty(sheet.getColumn(index), "collapsed", expandedDetail);
  }
  Object.defineProperty(sheet.getColumn(firstSummary), "collapsed", { get: () => true });
  setFullPageSetup(sheet);
  const { poorStart, mediumStart, goodStart } = TURNOVER_COEFFICIENT_THRESHOLDS;
  const labels = [...identity, ...profitColumns.map(({ label }) => label), ...columns.map(column => calculationHeader(column, basis)), ...costColumns.map(({ label }) => label)];
  const idColumn = labels.length + 1;
  sheet.getColumn(idColumn).hidden = true;
  const summary = new TurnoverFilterSummary(sheet, report, idColumn + 1, splitStores, totals, days.length);
  const calculation: CalculationLayout = { columns, refs, basis, periodDays: days.length, unavailable };
  const header = addHeader(sheet, labels);
  header.getCell(refs.coefficient).note = `Коэффициент: Плохо [${poorStart}; ${mediumStart}) · Средне [${mediumStart}; ${goodStart}) · Хорошо ≥ ${goodStart}`;
  if (!money) {
    header.getCell(cost.excess).note = "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0";
    header.getCell(profit.revenue).note = RETAIL_NOTE;
    header.getCell(profit.percent).note = PROFIT_NOTE;
  }
  header.commit();

  let firstProduct = 0, lastProduct = 1;
  const writeProduct = (source: TurnoverStandardRow) => {
    if (source.daily.length !== days.length || !source.daily.every((day, index) => day.date === days[index])) {
      throw new Error("Для сводного отчёта нужны дневные остатки за весь период");
    }
    const contribution = knownPeriodSalesCost(source, days);
    const store = splitStores ? storeLabel(source) : undefined;
    let entry: RowInput = { row: source, quantity: true, money: true,
      context: [...(store === undefined ? [] : [store]), groupLabel(source), source.name, turnoverUnitDisplayName(source.unit),
        ...profitColumns.map(() => null)] };
    if (contribution.partial && contribution.value !== null) {
      const fields = turnoverAmounts({ cost: contribution.value });
      const periodSales = { ...entry.row.periodSales, ...fields, exact: { ...entry.row.periodSales.exact, ...fields.exact } };
      entry = { ...entry, partialSales: true, row: { ...entry.row, periodSales, turnoverCost: null, turnoverCostDays: null } };
    }
    const { quantity, cost: salesCostValue, exact } = entry.row.periodSales;
    const salesQty = excelTurnoverAmount(quantity, exact?.quantity);
    const salesCost = excelTurnoverAmount(salesCostValue, exact?.cost);
    const row = sheet.addRow([]);
    row.values = mainCellValues(entry, calculation, row.number, true, money ? salesCost : salesQty);
    if (!money) {
      row.getCell(profit.sold).value = salesQty ?? unavailable;
      row.getCell(profit.purchaseQty).value = excelTurnoverAmount(source.purchaseQty, source.exact?.purchaseQty) ?? unavailable;
    }
    const excess = excessStockCost(source, days).value;
    if (!money) {
      row.eachCell(formatWholeQuantity);
      const stock = excelTurnoverAmount(entry.row.averageCost, entry.row.exact?.averageCost, 2);
      row.getCell(cost.stock).value = stock ?? unavailable;
      row.getCell(cost.sales).value = salesCost ?? unavailable;
      // Closing stock cost beyond one period of sales; unknown when either side is not fully known.
      row.getCell(cost.excess).value = excess === null ? unavailable : excelCalculatedAmount(excess);
      const revenue = excelTurnoverAmount(source.periodSales.revenue, source.periodSales.exact?.revenue);
      row.getCell(profit.revenue).value = revenue ?? unavailable;
      const purchaseCost = excelTurnoverAmount(source.purchaseCost, source.exact?.purchaseCost);
      row.getCell(profit.purchaseCost).value = purchaseCost ?? unavailable;
      // Blank unless the retail amount is known and a purchase happened.
      const revenueRef = `${columnLetter(profit.revenue)}${row.number}`, purchaseRef = `${columnLetter(profit.purchaseCost)}${row.number}`;
      const known = typeof revenue === "number" && typeof purchaseCost === "number" && purchaseCost > 0;
      row.getCell(profit.percent).value = {
        formula: `IF(AND(ISNUMBER(${revenueRef}),ISNUMBER(${purchaseRef}),${purchaseRef}>0),(${revenueRef}-${purchaseRef})/${purchaseRef}*100,${missing})`,
        result: known ? (revenue - purchaseCost) / purchaseCost * 100 : unavailable ?? ""
      };
    }
    row.getCell(idColumn).value = row.number;
    summary.product(row, source, contribution, excess);
    // Excel applies the fourth format section to exact amounts stored as text.
    if (entry.partialSales) {
      const target = row.getCell(money ? metric("sales") : cost.sales);
      target.note = "Неполная сумма: только по известным стоимостям продаж.";
      target.numFmt = PARTIAL_MONEY_FORMAT;
    }
    if (entry[basis]) styleTurnoverCoefficient(row.getCell(refs.coefficient), money ? entry.row.turnoverCost : entry.row.turnoverQty);
    firstProduct ||= row.number;
    lastProduct = row.number;
    row.commit();
  };
  for (let i = 0; i < report.rows.length; i++) {
    signal.throwIfAborted();
    const row = report.rows[i]!;
    writeProduct(row);
    const next = report.rows[i + 1];
    const lastInStore = splitStores && (!next || next.storeKey !== row.storeKey);
    if (!next || lastInStore || next.rootGroupKey !== row.rootGroupKey) summary.endCategory(groupLabel(row));
    if (lastInStore) {
      summary.endStore(storeLabel(row));
      if (next) sheet.addRow([]).commit();
    }
    if ((i + 1) % 1024 === 0) {
      await setImmediate();
      if (workbook.stream.writableNeedDrain) await once(workbook.stream, "drain", { signal });
    }
  }
  sheet.autoFilter = `A1:${columnLetter(idColumn)}${lastProduct}`;
  if (firstProduct) formatTurnoverCoefficientRange(sheet, refs.coefficient, firstProduct, lastProduct);
  summary.finish();
  await finishSheet(workbook, sheet, signal);
}

export async function writeTurnoverSampleWorkbook(report: TurnoverStandardReport, output: Writable): Promise<void> {
  report = completeTurnoverReport(report);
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
    await createSheets(workbook, report, days, basis, canceled.signal);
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
