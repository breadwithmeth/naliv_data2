import ExcelJS from "exceljs";
import { once } from "node:events";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type {
  TurnoverChange, TurnoverDailyRow, TurnoverReport, TurnoverRow,
  TurnoverTotal, TurnoverTransfer, TurnoverWindow
} from "./turnover-types.js";
import { excelTurnoverAmount, hasEstimatedSalesCost, turnoverCostEstimateLabel, writeTurnoverSampleWorkbook } from "./turnover-sample-workbook.js";
import { formatTurnoverCoefficientRange, styleTurnoverCoefficient } from "./turnover-coefficient-workbook.js";
import { completeTurnoverReport } from "./turnover-domain.js";
import { D, type Decimal } from "./turnover-decimal.js";

type Value = string | number | null;
type Column<T> = { label: string; block: string; value: (row: T) => Value; footer?: (total: TurnoverTotal, label: string) => Value; footerOnly?: boolean; coefficient?: boolean; optional?: boolean; width?: number; format?: string };
type StreamingSheet = ExcelJS.Worksheet & { commit(): void };
type StreamingWorkbook = ExcelJS.stream.xlsx.WorkbookWriter & { zip: EventEmitter & { abort(): void } };
const decimal = '#,##0.###;[Red](#,##0.###);0';
const money = '#,##0.00;[Red](#,##0.00);0.00';
const percent = '0.0%;[Red](0.0%);0.0%';
const changeNames = { new: "Продажи появились", "no-base": "Нет базы для сравнения", missing: "Нет данных", comparable: "Нет данных" };
const riskNames = { "no-sales": "Нет продаж", overstock: "Излишек", deficit: "Риск дефицита", stagnant: "Без движения" };
const costSourceLabel = "Оценка стоимости";
const costSourceBlock = "Источник стоимости";

function periodCostSource(row: TurnoverTotal, includeComparison: boolean): string | null {
  const opening = row.openingCostEstimated && (row.exact?.openingCost !== undefined || Number.isFinite(row.openingCost));
  const closing = row.closingCostEstimated && (row.exact?.closingCost !== undefined || Number.isFinite(row.closingCost));
  const average = row.stockCostEstimated && (row.exact?.averageCost !== undefined || Number.isFinite(row.averageCost));
  const sales = hasEstimatedSalesCost(row.periodSales);
  const comparison = includeComparison && hasEstimatedSalesCost(row.comparisonSales);
  if (!opening && !closing && !average && !sales && !comparison) return null;
  const metrics: string[] = [];
  if (opening) metrics.push("начальный остаток");
  if (closing) metrics.push("конечный остаток");
  if (average) metrics.push("средний запас");
  if (sales) metrics.push("себестоимость продаж периода");
  if (comparison) metrics.push("себестоимость продаж периода сравнения");
  return `${turnoverCostEstimateLabel} · ${metrics.join(", ")}`;
}

function dailyCostSource(day: TurnoverDailyRow): string | null {
  const stock = day.stockCostEstimated && (day.exact?.stockCost !== undefined || Number.isFinite(day.stockCost));
  const sales = day.salesCostEstimated && (day.exact?.salesCost !== undefined || Number.isFinite(day.salesCost));
  if (sales) return `${turnoverCostEstimateLabel} · ${stock ? "дневной остаток, " : ""}себестоимость продаж`;
  return stock ? turnoverCostEstimateLabel : null;
}

function totalsHaveCostEstimate({ totals }: TurnoverReport, includeComparison: boolean) {
  return periodCostSource(totals.overall, includeComparison) !== null
    || totals.byUnit.some(total => periodCostSource(total, includeComparison) !== null);
}

function windowCostSource(window: TurnoverWindow): string | null {
  const current = hasEstimatedSalesCost(window.sales);
  const previous = hasEstimatedSalesCost(window.previousSales);
  if (!current && !previous) return null;
  const periods = current && previous ? "текущего и предыдущего окон" : current ? "текущего окна" : "предыдущего окна";
  return `${turnoverCostEstimateLabel} · себестоимость продаж ${periods}`;
}

function changeValue(change: TurnoverChange, includeIncomplete: boolean): Value {
  return change.pct === null ? includeIncomplete ? changeNames[change.status] : null : change.pct / 100;
}

function identityColumns(includeBarcodes = true): Column<TurnoverRow>[] {
  const columns: Column<TurnoverRow>[] = [
    { label: "Магазин", block: "Идентификация", value: r => r.storeName, width: 34 },
    { label: "Склад", block: "Идентификация", value: r => r.warehouseName, width: 25 },
    { label: "Категория", block: "Идентификация", value: r => r.categoryName, width: 25 },
    { label: "Бренд", block: "Идентификация", value: r => r.brandName, width: 24 },
    { label: "SKU (ключ 1С)", block: "Идентификация", value: r => r.sku, optional: true, width: 38 },
    { label: "Артикул", block: "Идентификация", value: r => r.article, optional: true, width: 18 },
    { label: "Наименование", block: "Идентификация", value: r => r.name, footer: (_total, label) => label, width: 45 }
  ];
  if (includeBarcodes) columns.push({ label: "Штрихкоды", block: "Идентификация", value: r => r.barcodes.join(", "), width: 24 });
  columns.push({ label: "Единица учёта 1С", block: "Идентификация", value: r => r.unit, footer: total => total.unit, width: 19 });
  return columns;
}

const TRANSFER_COLUMNS: Column<TurnoverTransfer>[] = [
    { label: "SKU", block: "Товар", value: r => r.sku, width: 38 },
    { label: "Наименование", block: "Товар", value: r => r.name, width: 42 },
    { label: "Единица 1С", block: "Товар", value: r => r.unit },
    { label: "Из магазина", block: "Перемещение", value: r => r.fromStoreName, width: 35 },
    { label: "В магазин", block: "Перемещение", value: r => r.toStoreName, width: 35 },
    { label: "Рекомендуемое количество", block: "Перемещение", value: r => r.quantity }
];

/** A totals line of a sheet: values by column label; columns without a total stay empty. */
type Summary = Record<string, Value>;

/** Sum of the known values; null (never a partial sum or zero) as soon as one row is unknown. */
function sumKnown<T>(rows: readonly T[], read: (row: T) => number | null | undefined, exact: (row: T) => string | undefined): Decimal | null {
  let sum: Decimal = new D(0);
  for (const row of rows) {
    const value = exact(row) ?? read(row);
    if (value === null || value === undefined) return null;
    sum = sum.plus(value);
  }
  return sum;
}

function transferTotals(transfers: readonly TurnoverTransfer[]): Summary[] {
  return [...new Set(transfers.map(row => row.unit))].map(unit => ({
    "Наименование": `ИТОГО · ${unit}`, "Единица 1С": unit,
    "Рекомендуемое количество": sumKnown(transfers.filter(row => row.unit === unit), row => row.quantity, () => undefined)?.toNumber() ?? null
  }));
}

/** One line per window length and unit for quantities, then one per window length for money. */
function windowTotals(rows: readonly TurnoverRow[], includeIncomplete: boolean): Summary[] {
  const all = rows.flatMap(row => row.windows.map(window => ({ unit: row.unit, window })));
  const result: Summary[] = [];
  const lengths = [...new Set(all.map(entry => entry.window.days))].sort((a, b) => a - b);
  for (const days of lengths) {
    const sized = all.filter(entry => entry.window.days === days);
    const change = (current: Decimal | null, previous: Decimal | null): Value => current !== null && previous !== null && previous.gt(0)
      ? current.minus(previous).div(previous).toNumber() : includeIncomplete ? "n/a" : null;
    const read = (entries: typeof sized, period: "sales" | "previousSales", key: "quantity" | "cost" | "revenue" | "averageDailyQty" | "averageDailyCost") =>
      sumKnown(entries, entry => entry.window[period][key], entry => entry.window[period].exact?.[key]);
    const excel = (value: Decimal | null): Value => value === null ? null : excelTurnoverAmount(value.toNumber(), value.toFixed(), 3);
    const head = (label: string): Summary => ({ "Наименование": label, "Длина окна, календарных дней": days,
      "Текущий интервал [с, по)": `[${sized[0]!.window.current.from}, ${sized[0]!.window.current.to})`,
      "Предыдущий интервал [с, по)": `[${sized[0]!.window.previous.from}, ${sized[0]!.window.previous.to})` });
    for (const unit of new Set(sized.map(entry => entry.unit))) {
      const entries = sized.filter(entry => entry.unit === unit);
      const now = read(entries, "sales", "quantity"), before = read(entries, "previousSales", "quantity");
      result.push({ ...head(`ИТОГО · ${unit}`), "Единица учёта 1С": unit,
        "Нетто продажи сейчас": excel(now), "Нетто продажи раньше": excel(before),
        "Среднедневные продажи сейчас": excel(read(entries, "sales", "averageDailyQty")),
        "Среднедневные продажи раньше": excel(read(entries, "previousSales", "averageDailyQty")),
        "Изменение количества, % / статус": change(now, before) });
    }
    const now = read(sized, "sales", "cost"), before = read(sized, "previousSales", "cost");
    result.push({ ...head("ИТОГО, ₸"),
      "Себестоимость продаж сейчас, ₸": excel(now), "Себестоимость продаж раньше, ₸": excel(before),
      "Среднедневная себестоимость сейчас, ₸": excel(read(sized, "sales", "averageDailyCost")),
      "Среднедневная себестоимость раньше, ₸": excel(read(sized, "previousSales", "averageDailyCost")),
      "Изменение себестоимости, % / статус": change(now, before),
      "Розничная выручка сейчас, ₸": excel(read(sized, "sales", "revenue")),
      "Розничная выручка раньше, ₸": excel(read(sized, "previousSales", "revenue")) });
  }
  return result;
}

function reportColumns(report: TurnoverReport): Column<TurnoverRow>[] {
  const columns = identityColumns(report.params.profile !== "summary");
  if (report.params.mode !== "money") columns.push(
    { label: "Начальный остаток", block: "Количество · в единице строки", value: r => excelTurnoverAmount(r.openingQty, r.exact?.openingQty), footer: t => excelTurnoverAmount(t.openingQty, t.exact?.openingQty) },
    { label: "Конечный остаток", block: "Количество · в единице строки", value: r => excelTurnoverAmount(r.closingQty, r.exact?.closingQty), footer: t => excelTurnoverAmount(t.closingQty, t.exact?.closingQty) },
    { label: "Средний остаток", block: "Количество · в единице строки", value: r => excelTurnoverAmount(r.averageQty, r.exact?.averageQty, 3), footer: t => excelTurnoverAmount(t.averageQty, t.exact?.averageQty, 3) },
    { label: "Нетто продажи за период", block: "Количество · в единице строки", value: r => excelTurnoverAmount(r.periodSales.quantity, r.periodSales.exact?.quantity), footer: t => excelTurnoverAmount(t.periodSales.quantity, t.periodSales.exact?.quantity) },
    { label: "Среднедневные продажи периода", block: "Количество · в единице строки", value: r => excelTurnoverAmount(r.periodSales.averageDailyQty, r.periodSales.exact?.averageDailyQty, 3), footer: t => excelTurnoverAmount(t.periodSales.averageDailyQty, t.periodSales.exact?.averageDailyQty, 3) },
    { label: "Оборачиваемость, раз", block: "Количество · в единице строки", value: r => r.turnoverQty, footer: t => t.turnoverQty, coefficient: true },
    { label: "Оборачиваемость, дни", block: "Количество · в единице строки", value: r => r.turnoverQtyDays, footer: t => t.turnoverQtyDays }
  );
  if (report.params.mode !== "quantity") columns.push(
    { label: "Стоимость начального остатка, ₸", block: "Себестоимость · ₸", value: r => excelTurnoverAmount(r.openingCost, r.exact?.openingCost), footer: t => excelTurnoverAmount(t.openingCost, t.exact?.openingCost), format: money },
    { label: "Стоимость конечного остатка, ₸", block: "Себестоимость · ₸", value: r => excelTurnoverAmount(r.closingCost, r.exact?.closingCost), footer: t => excelTurnoverAmount(t.closingCost, t.exact?.closingCost), format: money },
    { label: "Средняя стоимость запаса, ₸", block: "Себестоимость · ₸", value: r => excelTurnoverAmount(r.averageCost, r.exact?.averageCost, 2), footer: t => excelTurnoverAmount(t.averageCost, t.exact?.averageCost, 2), format: money },
    { label: "Нетто продажи по себестоимости, ₸", block: "Себестоимость · ₸", value: r => excelTurnoverAmount(r.periodSales.cost, r.periodSales.exact?.cost), footer: t => excelTurnoverAmount(t.periodSales.cost, t.periodSales.exact?.cost), format: money },
    { label: "Среднедневная себестоимость продаж периода, ₸", block: "Себестоимость · ₸", value: r => excelTurnoverAmount(r.periodSales.averageDailyCost, r.periodSales.exact?.averageDailyCost, 2), footer: t => excelTurnoverAmount(t.periodSales.averageDailyCost, t.periodSales.exact?.averageDailyCost, 2), format: money },
    { label: "Оборачиваемость по себестоимости, раз", block: "Себестоимость · ₸", value: r => r.turnoverCost, footer: t => t.turnoverCost, coefficient: true },
    { label: "Оборачиваемость по себестоимости, дни", block: "Себестоимость · ₸", value: r => r.turnoverCostDays, footer: t => t.turnoverCostDays },
    { label: "Розничная выручка, ₸ · не числитель оборачиваемости", block: "Выручка отдельно", value: r => excelTurnoverAmount(r.periodSales.revenue, r.periodSales.exact?.revenue), footer: t => excelTurnoverAmount(t.periodSales.revenue, t.periodSales.exact?.revenue), format: money }
  );
  if (report.params.mode !== "money") columns.push(
    { label: "Нетто количество периода сравнения", block: "Сравнение периодов", value: r => excelTurnoverAmount(r.comparisonSales.quantity, r.comparisonSales.exact?.quantity), footer: t => excelTurnoverAmount(t.comparisonSales.quantity, t.comparisonSales.exact?.quantity) },
    { label: "Изменение количества, % / статус", block: "Сравнение периодов", value: r => changeValue(r.quantityChange, Boolean(report.params.includeIncomplete)), footer: t => changeValue(t.quantityChange, Boolean(report.params.includeIncomplete)), format: percent }
  );
  if (report.params.mode !== "quantity") columns.push(
    { label: "Себестоимость продаж периода сравнения, ₸", block: "Сравнение периодов", value: r => excelTurnoverAmount(r.comparisonSales.cost, r.comparisonSales.exact?.cost), footer: t => excelTurnoverAmount(t.comparisonSales.cost, t.comparisonSales.exact?.cost), format: money },
    { label: "Изменение себестоимости продаж, % / статус", block: "Сравнение периодов", value: r => changeValue(r.costChange, Boolean(report.params.includeIncomplete)), footer: t => changeValue(t.costChange, Boolean(report.params.includeIncomplete)), format: percent }
  );
  columns.push(
    { label: `Дни запаса · спрос за ${report.params.horizon ?? 14} дней`, block: "Риски и решения", value: r => r.stockDays, footer: t => t.stockDays },
    { label: "Последняя продажа в магазине", block: "Риски и решения", value: r => r.lastSaleDate, optional: true, width: 22 },
    { label: "Дни без движения / история", block: "Риски и решения", value: r => r.noSalesHistory ? "Нет продаж за историю учёта" : r.daysWithoutMovement, width: 26 },
    { label: "Дни без наличия (наблюдаемые)", block: "Риски и решения", value: r => r.outOfStockDays },
    { label: "Излишек, единица строки", block: "Риски и решения", value: r => r.excessQty, footer: t => t.excessQty },
    { label: "Дефицит, единица строки", block: "Риски и решения", value: r => r.deficitQty, footer: t => t.deficitQty },
    { label: "Открытые заказы за вычетом поступлений", block: "Риски и решения", value: r => excelTurnoverAmount(r.openOrderQty, r.exact?.openOrderQty), footer: t => excelTurnoverAmount(t.openOrderQty, t.exact?.openOrderQty) },
    { label: "Ближайшая ожидаемая поставка", block: "Риски и решения", value: r => r.nextDeliveryDate, optional: true, width: 24 },
    { label: "Рекомендовано к заказу, единица строки", block: "Риски и решения", value: r => r.recommendedOrderQty, footer: t => t.recommendedOrderQty },
    { label: "Статусы", block: "Риски и решения", value: r => r.risks.map(risk => riskNames[risk]).join("; "), width: 28 },
    { label: "Рекомендации и причины", block: "Риски и решения", value: r => r.recommendations.map(rec => `${rec.action}: ${rec.reason}`).join("\n"), width: 65 },
    { label: "Наблюдаемые дни остатков", block: "Качество данных", value: r => r.observedDays },
    { label: "Ожидаемые дни остатков", block: "Качество данных", value: r => r.expectedDays },
    { label: "Покрытие себестоимости, %", block: "Качество данных", value: r => r.costCoveragePct === null ? null : r.costCoveragePct / 100, format: percent }
  );
  if (report.params.mode !== "quantity") columns.push(
    { label: "Стоимость без движения ≥30 дней, ₸", block: "Замороженные средства · накопительные группы", value: r => excelTurnoverAmount(r.stagnantCost.d30, r.stagnantCost.exact?.d30), footer: t => excelTurnoverAmount(t.stagnantCost.d30, t.stagnantCost.exact?.d30), format: money },
    { label: "Стоимость без движения ≥60 дней, ₸", block: "Замороженные средства · накопительные группы", value: r => excelTurnoverAmount(r.stagnantCost.d60, r.stagnantCost.exact?.d60), footer: t => excelTurnoverAmount(t.stagnantCost.d60, t.stagnantCost.exact?.d60), format: money },
    { label: "Стоимость без движения ≥90 дней, ₸", block: "Замороженные средства · накопительные группы", value: r => excelTurnoverAmount(r.stagnantCost.d90, r.stagnantCost.exact?.d90), footer: t => excelTurnoverAmount(t.stagnantCost.d90, t.stagnantCost.exact?.d90), format: money }
  );
  if (report.params.mode !== "quantity" && (totalsHaveCostEstimate(report, true) || report.rows.some(row => periodCostSource(row, true) !== null))) {
    columns.push({
      label: costSourceLabel, block: costSourceBlock, width: 48, optional: true,
      value: row => periodCostSource(row, true), footer: total => periodCostSource(total, true)
    });
  }
  return columns;
}

// Await each bounded worksheet's archive entry before producing the next part.
// ExcelJS commits rows without backpressure, so yielding alone is not a bound.
function table<T>(workbook: StreamingWorkbook, name: string, columns: Column<T>[], title: string, note: string, signal: AbortSignal, includeIncomplete = false) {
  let sheet: StreamingSheet;
  let part = 0;
  let rowCount = 4;
  let footerCount = 0;
  function open() {
    part++;
    rowCount = 4;
    footerCount = 0;
    sheet = workbook.addWorksheet(part === 1 ? name : `${name} ${part}`, {
      views: [{ state: "frozen", xSplit: 1, ySplit: 4 }],
      properties: { defaultRowHeight: 21 },
      pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    }) as StreamingSheet;
    sheet.columns = columns.map(column => ({ width: column.width ?? 21, style: { numFmt: column.format ?? decimal, font: { name: "Calibri", size: 11 } } }));
    for (const [number, text] of [[1, title], [2, note]] as const) {
      sheet.mergeCells(number, 1, number, columns.length);
      const row = sheet.getRow(number);
      row.getCell(1).value = text;
      row.getCell(1).alignment = { wrapText: true, vertical: "middle" };
      row.font = { name: "Calibri", size: number === 1 ? 14 : 10, bold: number === 1 };
      row.height = number === 1 ? 30 : 42;
      row.commit();
    }
    let groupStart = 1;
    while (groupStart <= columns.length) {
      let groupEnd = groupStart;
      while (groupEnd < columns.length && columns[groupEnd].block === columns[groupStart - 1].block) groupEnd++;
      if (groupEnd > groupStart) sheet.mergeCells(3, groupStart, 3, groupEnd);
      sheet.getRow(3).getCell(groupStart).value = columns[groupStart - 1].block;
      groupStart = groupEnd + 1;
    }
    sheet.getRow(4).values = columns.map(column => column.label);
    for (const number of [3, 4]) {
      const row = sheet.getRow(number);
      row.height = number === 3 ? 24 : 58;
      row.eachCell({ includeEmpty: true }, cell => {
        cell.font = { name: "Calibri", bold: true, size: 11, color: { argb: "FFFFFFFF" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: number === 3 ? "FF1D2939" : "FF2864D8" } };
        cell.alignment = { wrapText: true, vertical: "middle" };
      });
      row.commit();
    }
    sheet.pageSetup.printTitlesRow = "1:4";
  }
  async function finish() {
    signal.throwIfAborted();
    sheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: rowCount, column: columns.length } };
    columns.forEach((column, index) => {
      if (column.coefficient) formatTurnoverCoefficientRange(sheet, sheet.getColumn(index + 1).letter, 5, rowCount + footerCount);
    });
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
  open();
  return {
    add(record: T) {
      if (rowCount >= 10_004) return false;
      // A string cell is always text, including leading '=' and leading zeros.
      const row = sheet.addRow(columns.map(column => {
        if (column.footerOnly) return null;
        const value = column.value(record);
        return value === null || (typeof value === "number" && !Number.isFinite(value))
          ? includeIncomplete && !column.optional ? "n/a" : null
          : typeof value === "string" ? value.slice(0, 32_767) : value;
      }));
      columns.forEach((column, index) => {
        const cell = row.getCell(index + 1);
        if (column.coefficient) styleTurnoverCoefficient(cell, typeof cell.value === "number" ? cell.value : null);
      });
      row.commit();
      rowCount++;
      return true;
    },
    footer(total: TurnoverTotal, label = "ИТОГО") {
      const row = sheet.addRow(columns.map(column => {
        if (!column.footer) return null;
        const value = column.footer(total, label);
        return value === null || (typeof value === "number" && !Number.isFinite(value))
          ? includeIncomplete && !column.optional ? "n/a" : null
          : value;
      }));
      row.eachCell({ includeEmpty: true }, cell => {
        cell.font = { name: "Calibri", size: 11, bold: true };
        cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
      });
      columns.forEach((column, index) => {
        const cell = row.getCell(index + 1);
        if (column.coefficient) styleTurnoverCoefficient(cell, typeof cell.value === "number" ? cell.value : null);
      });
      row.commit();
      footerCount++;
    },
    summary(columns: readonly { label: string }[], values: Summary) {
      const row = sheet.addRow(columns.map(column => values[column.label] ?? null));
      row.eachCell({ includeEmpty: true }, cell => {
        cell.font = { name: "Calibri", size: 11, bold: true };
        cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
      });
      row.commit();
      footerCount++;
    },
    finish,
    async nextPart() { await finish(); open(); }
  };
}

function dailyColumns(report: TurnoverReport, daysHaveCostEstimate: boolean, includePeriodTotals = false): Column<TurnoverDailyRow>[] {
  const columns: Column<TurnoverDailyRow>[] = [
    { label: "Дата", block: "Ежедневно", value: r => r.date, footer: (_total, label) => label, width: 16 },
    { label: "Единица учёта 1С", block: "Ежедневно", value: r => r.unit, footer: t => t.unit },
    { label: "Вес даты в среднем", block: "Среднее хронологическое", value: r => r.weight }
  ];
  if (report.params.mode !== "money") columns.push({ label: "Остаток, единица строки", block: "Остаток", value: r => excelTurnoverAmount(r.quantity, r.exact?.quantity), footer: t => excelTurnoverAmount(t.closingQty, t.exact?.closingQty) });
  if (report.params.mode !== "quantity") columns.push({ label: "Стоимость остатка, ₸", block: "Остаток", value: r => excelTurnoverAmount(r.stockCost, r.exact?.stockCost), footer: t => excelTurnoverAmount(t.closingCost, t.exact?.closingCost), format: money });
  if (report.params.mode !== "money") columns.push({ label: "Нетто продажи, единица строки", block: "Продажи", value: r => excelTurnoverAmount(r.salesQty, r.exact?.salesQty), footer: t => excelTurnoverAmount(t.periodSales.quantity, t.periodSales.exact?.quantity) });
  if (report.params.mode !== "quantity") columns.push(
    { label: "Себестоимость продаж, ₸", block: "Продажи", value: r => excelTurnoverAmount(r.salesCost, r.exact?.salesCost), footer: t => excelTurnoverAmount(t.periodSales.cost, t.periodSales.exact?.cost), format: money },
    { label: "Розничная выручка отдельно, ₸", block: "Выручка", value: r => excelTurnoverAmount(r.revenue, r.exact?.revenue), footer: t => excelTurnoverAmount(t.periodSales.revenue, t.periodSales.exact?.revenue), format: money }
  );
  if (includePeriodTotals) {
    if (report.params.mode !== "money") columns.push(
      { label: "Начальный остаток периода", block: "Итоги периода · не сумма дней", value: () => null, footerOnly: true, footer: t => excelTurnoverAmount(t.openingQty, t.exact?.openingQty) },
      { label: "Средний остаток периода", block: "Итоги периода · не сумма дней", value: () => null, footerOnly: true, footer: t => excelTurnoverAmount(t.averageQty, t.exact?.averageQty, 3) }
    );
    if (report.params.mode !== "quantity") columns.push(
      { label: "Стоимость начального остатка периода, ₸", block: "Итоги периода · не сумма дней", value: () => null, footerOnly: true, footer: t => excelTurnoverAmount(t.openingCost, t.exact?.openingCost), format: money },
      { label: "Средняя стоимость запаса периода, ₸", block: "Итоги периода · не сумма дней", value: () => null, footerOnly: true, footer: t => excelTurnoverAmount(t.averageCost, t.exact?.averageCost, 2), format: money }
    );
  }
  if (report.params.mode !== "quantity" && (daysHaveCostEstimate || (includePeriodTotals && totalsHaveCostEstimate(report, false)))) {
    columns.push({
      label: costSourceLabel, block: costSourceBlock, width: 48, optional: true,
      value: dailyCostSource, footer: total => periodCostSource(total, false)
    });
  }
  return columns;
}

async function writeAnalyticalTurnoverWorkbook(report: TurnoverReport, output: Writable): Promise<void> {
  if (output.destroyed) throw new Error("Excel download was closed");
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: true }) as StreamingWorkbook;
  const archive = workbook.zip;
  const canceled = new AbortController();
  const onError = (error: Error) => canceled.abort(error);
  const onClose = () => { if (!output.writableFinished) canceled.abort(new Error("Excel download was closed")); };
  output.once("error", onError);
  output.once("close", onClose);
  archive.once("error", onError);
  const interrupted = once(canceled.signal, "abort");
  const checkpoint = async () => { await setImmediate(); canceled.signal.throwIfAborted(); };
  let written = 0;
  try {
    workbook.creator = "Naliv Аналитика";
    workbook.created = new Date(report.generatedAt);
    const includeIncomplete = Boolean(report.params.includeIncomplete);
    const note = `Период [${report.params.from}, ${report.params.to}); сравнение [${report.comparison.from}, ${report.comparison.to}). ${includeIncomplete
      ? "n/a — данных нет или расчёт невозможен; 0 — известный ноль."
      : `Включены строки с полным расчётом и остатки без продаж и закупок. Исключено строк без полного расчёта: ${report.excludedIncompleteRows ?? 0}. Пустые показатели не равны нулю.`} Стоимость по себестоимости, выручка отдельно.`;
    if (report.params.groupBy === "day") {
      const daysHaveCostEstimate = report.params.mode !== "quantity" && report.daily.some(dailyCostSource);
      const main = table(workbook, "Оборачиваемость", dailyColumns(report, daysHaveCostEstimate, true), "Оборачиваемость запасов · по дням", note + " В ИТОГО дневной остаток означает конечный запас; начальный и средний запас периода приведены отдельно.", canceled.signal, includeIncomplete);
      for (const row of report.daily) {
        if (!main.add(row)) { await main.nextPart(); main.add(row); }
        if (++written % 1024 === 0) await checkpoint();
      }
      for (const total of report.totals.byUnit) main.footer(total, `ИТОГО · ${total.unit ?? total.unitKey}`);
      main.footer(report.totals.overall);
      await main.finish();
    } else {
      const main = table(workbook, "Оборачиваемость", reportColumns(report), "Оборачиваемость товарных запасов", note, canceled.signal, includeIncomplete);
      for (const row of report.rows) {
        if (!main.add(row)) { await main.nextPart(); main.add(row); }
        if (++written % 1024 === 0) await checkpoint();
      }
      for (const total of report.totals.byUnit) main.footer(total, `ИТОГО · ${total.unit ?? total.unitKey}`);
      main.footer(report.totals.overall);
      await main.finish();
    }

    if (report.params.profile !== "summary") {
    type WindowRow = { row: TurnoverRow; window: TurnoverWindow };
    const windows: Column<WindowRow>[] = identityColumns(true).map(column => ({ ...column, value: r => column.value(r.row) }));
    windows.push(
      { label: "Длина окна, календарных дней", block: "Сопоставимые окна", value: r => r.window.days },
      { label: "Текущий интервал [с, по)", block: "Сопоставимые окна", value: r => `[${r.window.current.from}, ${r.window.current.to})`, width: 29 },
      { label: "Предыдущий интервал [с, по)", block: "Сопоставимые окна", value: r => `[${r.window.previous.from}, ${r.window.previous.to})`, width: 29 }
    );
    if (report.params.mode !== "money") windows.push(
      { label: "Нетто продажи сейчас", block: "Количество", value: r => excelTurnoverAmount(r.window.sales.quantity, r.window.sales.exact?.quantity) },
      { label: "Нетто продажи раньше", block: "Количество", value: r => excelTurnoverAmount(r.window.previousSales.quantity, r.window.previousSales.exact?.quantity) },
      { label: "Среднедневные продажи сейчас", block: "Количество", value: r => excelTurnoverAmount(r.window.sales.averageDailyQty, r.window.sales.exact?.averageDailyQty, 3) },
      { label: "Среднедневные продажи раньше", block: "Количество", value: r => excelTurnoverAmount(r.window.previousSales.averageDailyQty, r.window.previousSales.exact?.averageDailyQty, 3) },
      { label: "Изменение количества, % / статус", block: "Количество", value: r => changeValue(r.window.quantityChange, includeIncomplete), format: percent }
    );
    if (report.params.mode !== "quantity") windows.push(
      { label: "Себестоимость продаж сейчас, ₸", block: "Себестоимость", value: r => excelTurnoverAmount(r.window.sales.cost, r.window.sales.exact?.cost), format: money },
      { label: "Себестоимость продаж раньше, ₸", block: "Себестоимость", value: r => excelTurnoverAmount(r.window.previousSales.cost, r.window.previousSales.exact?.cost), format: money },
      { label: "Среднедневная себестоимость сейчас, ₸", block: "Себестоимость", value: r => excelTurnoverAmount(r.window.sales.averageDailyCost, r.window.sales.exact?.averageDailyCost, 2), format: money },
      { label: "Среднедневная себестоимость раньше, ₸", block: "Себестоимость", value: r => excelTurnoverAmount(r.window.previousSales.averageDailyCost, r.window.previousSales.exact?.averageDailyCost, 2), format: money },
      { label: "Изменение себестоимости, % / статус", block: "Себестоимость", value: r => changeValue(r.window.costChange, includeIncomplete), format: percent },
      { label: "Розничная выручка сейчас, ₸", block: "Выручка отдельно", value: r => excelTurnoverAmount(r.window.sales.revenue, r.window.sales.exact?.revenue), format: money },
      { label: "Розничная выручка раньше, ₸", block: "Выручка отдельно", value: r => excelTurnoverAmount(r.window.previousSales.revenue, r.window.previousSales.exact?.revenue), format: money }
    );
    if (report.params.mode !== "quantity" && report.rows.some(row => row.windows.some(windowCostSource))) {
      windows.push({ label: costSourceLabel, block: costSourceBlock, width: 48, optional: true, value: r => windowCostSource(r.window) });
    }
    const demand = table(workbook, "Продажи 7 14 30 дней", windows, "Динамика спроса · соседние равные интервалы", note, canceled.signal, includeIncomplete);
    for (const row of report.rows) for (const window of row.windows) {
      const value = { row, window };
      if (!demand.add(value)) { await demand.nextPart(); demand.add(value); }
      if (++written % 1024 === 0) await checkpoint();
    }
    for (const footer of windowTotals(report.rows, includeIncomplete)) demand.summary(windows, footer);
    await demand.finish();

    const skuAudit = report.rows.some(row => row.daily.length > 0);
    const auditHasCostEstimate = report.params.mode !== "quantity" && (skuAudit
      ? report.rows.some(row => row.daily.some(dailyCostSource))
      : report.daily.some(dailyCostSource));
    type DailyAudit = { row: TurnoverRow | null; day: TurnoverDailyRow };
    const audit: Column<DailyAudit>[] = [
      { label: "Магазин", block: "Товар", value: r => r.row?.storeName ?? "Вся отфильтрованная выборка", width: 32 },
      { label: "Склад", block: "Товар", value: r => r.row?.warehouseName ?? "По применённым фильтрам", width: 24 },
      { label: "Наименование", block: "Товар", value: r => r.row?.name ?? "Итого в одной единице учёта", width: 42 },
      { label: "SKU", block: "Товар", value: r => r.row?.sku ?? null, optional: true, width: 38 },
      ...dailyColumns(report, auditHasCostEstimate).map(column => ({ ...column, value: (r: DailyAudit) => column.value(r.day) }))
    ];
    const daily = table(workbook, "Ежедневные остатки", audit, "Ежедневные остатки · аудит среднего запаса", "Широкая выборка: итоги по единице учёта; для аудита SKU выберите конкретный товар. Вес краёв ½; среднее = взвешенная сумма / (N − 1). Один день — единственный остаток. Пропуск снимка не ноль. " + note, canceled.signal, includeIncomplete);
    if (skuAudit) {
      for (const row of report.rows) for (const day of row.daily) {
        const value = { row, day };
        if (!daily.add(value)) { await daily.nextPart(); daily.add(value); }
        if (++written % 1024 === 0) await checkpoint();
      }
    } else {
      for (const day of report.daily) {
        const value = { row: null, day };
        if (!daily.add(value)) { await daily.nextPart(); daily.add(value); }
        if (++written % 1024 === 0) await checkpoint();
      }
    }
    for (const total of report.totals.byUnit) daily.footer(total, `ИТОГО · ${total.unit ?? total.unitKey}`);
    daily.footer(report.totals.overall);
    await daily.finish();

    const transfers = table<TurnoverTransfer>(workbook, "Перемещения", TRANSFER_COLUMNS, "Рекомендации межфилиальных перемещений", "Проверить доступность и логистику перед исполнением. Перемещения не включены в продажи. " + note, canceled.signal, includeIncomplete);
    for (const row of report.transfers) {
      if (!transfers.add(row)) { await transfers.nextPart(); transfers.add(row); }
      if (++written % 1024 === 0) await checkpoint();
    }
    for (const footer of transferTotals(report.transfers)) transfers.summary(TRANSFER_COLUMNS, footer);
    await transfers.finish();
    }

    const parameters = table<[string, Value]>(workbook, "Параметры и методика", [
      { label: "Параметр", block: "Сохранённый запрос", value: r => r[0], width: 48 },
      { label: "Значение", block: "Сохранённый запрос", value: r => r[1], width: 110 }
    ], "Параметры, нормативы и ограничения расчёта", "Файл отражает сформированный отчёт, а не ещё не применённые изменения формы. Нормативы браузера включены в этот файл; первичные данные не изменяются. Большие таблицы продолжаются на листах с номером части.", canceled.signal, includeIncomplete);
    const optionName = (options: { key: string; name: string }[], key: string) => `${options.find(option => option.key === key)?.name ?? key} [${key}]`;
    const entries: [string, Value][] = [
      ["Период [с, по)", `[${report.params.from}, ${report.params.to})`],
      ["Сравнение [с, по)", `[${report.comparison.from}, ${report.comparison.to})`],
      ["Сформировано UTC", report.generatedAt],
      ["Профиль файла", report.params.profile === "summary"
        ? "Краткий: основной лист и параметры. Дополнительные листы не формировались."
        : "Полный: динамика 7/14/30, ежедневные остатки, перемещения и параметры."],
      ["Режим", report.params.mode ?? "both"], ["Детализация", report.params.groupBy ?? "sku"],
      ["Горизонт спроса, дней", report.params.horizon ?? 14], ["Риск", report.params.risk ?? "all"],
      ["Сортировка", report.params.sort ?? "turnover"],
      ["Магазины", report.params.store?.length ? report.params.store.map(key => optionName(report.options.stores, key)).join("; ") : "Вся сеть"],
      ["Охват магазинов", report.params.storeScope === "all"
        ? "Все физические подразделения, включая офисы и отделы"
        : "Розничная сеть: физические магазины с проведёнными розничными отчётами"],
      ["Исключать нулевые товары", report.params.excludeZero ? "Да" : "Нет"],
      ["Включать строки без полного расчёта", includeIncomplete ? "Да" : "Нет"],
      ["Исключено строк без полного расчёта", report.excludedIncompleteRows ?? 0],
      ["Склад", report.params.warehouse ? optionName(report.options.warehouses, report.params.warehouse) : "Все склады"],
      ["Категория", report.params.category?.length ? report.params.category.map(key => optionName(report.options.categories, key)).join("; ") : "Все категории"],
      ["Бренд", report.params.brand ? optionName(report.options.brands, report.params.brand) : "Все бренды"],
      ["SKU", report.params.sku ? optionName(report.options.skus, report.params.sku) : "Все товары"],
      ["Поиск", report.params.search ?? ""],
      ["Строк в таблице", report.summary.rowCount], ["Покрытие снимками, %", report.summary.stockCoveragePct],
      ["Покрытие стоимости, %", report.summary.costCoveragePct],
      ["Пропущенные даты снимков", report.coverage.missingStockDates.join(", ")],
      ["История остатков с", report.coverage.firstStockDate], ["История остатков по", report.coverage.lastStockDate],
      ["История продаж с", report.coverage.firstSalesDate], ["История продаж по", report.coverage.lastSalesDate],
      ["Сравнение с примерами", "Применено ТЗ: каждый крайний остаток учитывается ровно с весом ½. Ошибочные SUM исходных Excel, дублирующие крайние остатки, и смешение выручки с себестоимостью не воспроизводятся."],
      ["Единицы", "Количество разных единиц учёта не суммируется. Отсутствующая единица не считается штуками."],
      ["Группы 30/60/90 дней", "Накопительные: товар ≥90 дней входит также в ≥60 и ≥30; суммы нельзя складывать."]
    ];
    for (const [key, value] of Object.entries(report.norms.defaults)) entries.push([`Норматив по умолчанию / ${key}`, value]);
    for (const [category, norms] of Object.entries(report.norms.categories)) {
      for (const [key, value] of Object.entries(norms)) entries.push([`${optionName(report.options.categories, category)} / ${key}`, value ?? null]);
    }
    for (const warning of report.warnings) entries.push(["Ограничение данных", warning]);
    for (const method of report.methodology) entries.push(["Методика", method]);
    for (const entry of entries) {
      if (!parameters.add(entry)) { await parameters.nextPart(); parameters.add(entry); }
    }
    await parameters.finish();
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

export async function writeTurnoverWorkbook(report: TurnoverReport, output: Writable): Promise<void> {
  if (report.params.profile === "sample"
    || (report.params.profile === "summary" && report.params.groupBy === "sku" && report.params.sort === "name")) {
    await writeTurnoverSampleWorkbook(report, output);
    return;
  }
  await writeAnalyticalTurnoverWorkbook(completeTurnoverReport(report), output);
}
