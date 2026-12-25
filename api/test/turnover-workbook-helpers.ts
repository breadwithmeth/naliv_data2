import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { writeTurnoverWorkbook } from "../src/services/turnover-workbook.js";
import type { TurnoverReport, TurnoverRow, TurnoverSales } from "../src/services/turnover-types.js";

export const sales: TurnoverSales = { quantity: 12, cost: 120, revenue: 180, averageDailyQty: 6, averageDailyCost: 60 };
export const row: TurnoverRow = {
  key: "store:item", name: "=1+1", sku: "item", article: "001", barcodes: ["000123"],
  storeKey: "store", storeName: "Магазин", warehouseKey: "wh", warehouseName: "Склад",
  categoryKey: "beer", categoryName: "Пиво", brandKey: null, brandName: "Не указан", unit: "л",
  rootGroupKey: "beer", rootGroupName: "Пиво",
  openingQty: 10, closingQty: 20, averageQty: 15, openingCost: 100, closingCost: 200, averageCost: 150,
  periodSales: sales, comparisonSales: { ...sales, quantity: 0, cost: 0, revenue: 0 },
  quantityChange: { pct: null, status: "new" }, costChange: { pct: null, status: "new" },
  windows: [{ days: 7, current: { from: "2026-09-24", to: "2026-10-01" }, previous: { from: "2026-09-17", to: "2026-09-24" }, sales, previousSales: { ...sales, quantity: 0, cost: null }, quantityChange: { pct: null, status: "new" }, costChange: { pct: null, status: "missing" } }],
  turnoverQty: 0.8, turnoverQtyDays: 3.75, turnoverCost: 0.8, turnoverCostDays: 3.75,
  stockDays: 10, lastSaleDate: "2026-09-30", daysWithoutMovement: 0, noSalesHistory: false,
  observedDays: 3, expectedDays: 3, outOfStockDays: 0, costCoveragePct: 100,
  excessQty: 0, deficitQty: 0, recommendedOrderQty: 0, openOrderQty: 0, nextDeliveryDate: null, purchaseQty: 4, purchaseCost: 100,
  stagnantCost: { d30: 0, d60: 0, d90: 0 }, risks: [], recommendations: [],
  daily: [
    { date: "2026-09-28", unit: "л", quantity: 10, stockCost: 100, salesQty: 2, salesCost: 20, revenue: 30, weight: 0.5 },
    { date: "2026-09-29", unit: "л", quantity: 15, stockCost: 150, salesQty: 4, salesCost: 40, revenue: 60, weight: 1 },
    { date: "2026-09-30", unit: "л", quantity: 20, stockCost: 200, salesQty: 6, salesCost: 60, revenue: 90, weight: 0.5 }
  ]
};
export function fixture(mode: TurnoverReport["params"]["mode"]): TurnoverReport {
  return {
    params: { from: "2026-09-28", to: "2026-10-01", mode, store: ["store"], category: ["beer"], horizon: 14, groupBy: "sku", risk: "all", sort: "turnover" },
    comparison: { from: "2026-09-25", to: "2026-09-28", days: 3 },
    norms: { defaults: { minDays: 3, staleDays: 30, criticalStaleDays: 60, excessDays: 45, stopDays: 60, changePct: 20, targetDays: 30, highStockCost: null, leadTimeDays: null }, categories: { beer: { targetDays: 14 } } },
    rows: [{ ...row }], daily: row.daily, transfers: [],
    totals: { overall: {
      unit: "л", daily: row.daily, openingQty: 10, closingQty: 20, averageQty: 15,
      openingCost: 100, closingCost: 200, averageCost: 150,
      periodSales: sales, comparisonSales: { ...sales, quantity: 0, cost: 0, revenue: 0 },
      quantityChange: { pct: null, status: "new" }, costChange: { pct: null, status: "new" },
      turnoverQty: 0.8, turnoverQtyDays: 3.75, turnoverCost: 0.8, turnoverCostDays: 3.75,
      stockDays: 10, excessQty: 0, deficitQty: 0, recommendedOrderQty: 0, openOrderQty: 0,
      stagnantCost: { d30: 0, d60: 0, d90: 0 }
    }, byUnit: [], byStore: [] },
    summary: { rowCount: 1, totalRowCount: 1, stagnantCount: 0, skuCount: 1, stockCost: 200, noSalesCount: 0, overstockCount: 0, deficitCount: 0, frozen30Cost: 0, frozen60Cost: 0, frozen90Cost: 0, costCoveragePct: 100, stockCoveragePct: 100 },
    options: { stores: [{ key: "store", name: "Магазин" }], warehouses: [{ key: "wh", name: "Склад", storeKey: "store" }], categories: [{ key: "beer", name: "Пиво" }], brands: [], skus: [{ key: "item", name: "=1+1" }] },
    coverage: { firstStockDate: "2026-09-28", lastStockDate: "2026-09-30", firstSalesDate: "2026-06-01", lastSalesDate: "2026-09-30", missingStockDates: [], observedDays: 3, expectedDays: 3, requestedTo: null },
    methodology: ["Стоимость по себестоимости на дату; розничная выручка отдельно."], warnings: [], generatedAt: "2026-10-01T01:00:00Z"
  };
}
export async function workbookBytes(report: TurnoverReport, fixtureName?: string) {
  const stream = new PassThrough();
  const [, bytes] = await Promise.all([writeTurnoverWorkbook(report, stream), buffer(stream)]);
  if (fixtureName && process.env.TURNOVER_WORKBOOK_FIXTURE_DIR) {
    await mkdir(process.env.TURNOVER_WORKBOOK_FIXTURE_DIR, { recursive: true });
    await writeFile(join(process.env.TURNOVER_WORKBOOK_FIXTURE_DIR, fixtureName), bytes);
  }
  return bytes;
}

export async function load(report: TurnoverReport, fixtureName?: string) {
  const bytes = await workbookBytes(report, fixtureName);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  return workbook;
}

export function sheetValues(sheet: ExcelJS.Worksheet): ExcelJS.CellValue[] {
  const values: ExcelJS.CellValue[] = [];
  sheet.eachRow(row => row.eachCell(cell => values.push(cell.value)));
  return values;
}

export function namedRow(sheet: ExcelJS.Worksheet, label: string): ExcelJS.Row {
  const itemColumn = headerColumn(sheet, "Номенклатура");
  for (let n = 2, end = filterEnd(sheet); n <= end; n++) {
    const row = sheet.findRow(n);
    if (row?.getCell(itemColumn).value === label) return row;
  }
  assert.fail(`missing product row: ${label}`);
}

export function headerColumn(sheet: ExcelJS.Worksheet, label: string): number {
  const column = (sheet.getRow(1).values as ExcelJS.CellValue[]).indexOf(label);
  assert.ok(column > 0, `missing ${sheet.name} heading: ${label}`);
  return column;
}

export function cached(cell: ExcelJS.Cell) {
  return cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
}

export function filterEnd(sheet: ExcelJS.Worksheet): number {
  const range = sheet.autoFilter;
  const match = typeof range === "string" && /^A1:[A-Z]+(\d+)$/.exec(range);
  assert.ok(match, `missing standard AutoFilter: ${sheet.name}`);
  return Number(match[1]);
}

export function assertBodyFilter(sheet: ExcelJS.Worksheet, lastPublicColumn: number, lastProductRow: number) {
  const id = sheet.getColumn(lastPublicColumn + 1);
  assert.equal(sheet.autoFilter, `A1:${id.letter}${lastProductRow}`,
    "AutoFilter ends at the last product and includes the sortable ID, but no totals or helper columns");
  assert.equal(id.hidden, true, "the stable product ID travels with sorted rows but stays hidden");
}

export const storeSubtotal = "Итого";
export const visibleSubtotal = "Всего";
export const emptyAmount = "—";
export const stockCostHeader = "Средний запас, ₸";
export const calculationCostHeader = "Себестоимость продаж, ₸";
export const calculationQtyHeader = "Продажи за период";
export const excessHeader = "Излишек запаса, ₸";
export const notCalculated = "Не рассчитано";
export const purchaseQtyHeader = "Закуп, шт";
export const purchaseCostHeader = "Закуп, ₸";
export const profitabilityHeader = "Рентабельность, %";
export const retailHeader = "Розничная стоимость, ₸";
export const idleTableTitle = "ТБД по периодам";
export const moneyFormat = '#,##0.00" ₸"';

export function standardSheet(workbook: ExcelJS.Workbook) {
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Оборачиваемость"]);
  const [sheet] = workbook.worksheets;
  sheet.eachRow({ includeEmpty: true }, row => row.eachCell({ includeEmpty: true }, cell => {
    for (const entry of [cell.value, cell.result, cell.note]) {
      assert.doesNotMatch(JSON.stringify(entry) ?? "", /Источник стоимости|оценк[аиуеой]|Коэффициент оборачиваемости по себестоимости/iu,
        `${cell.address}: standard export does not expose valuation provenance`);
    }
    if (cell.formula) assert.doesNotMatch(cell.formula, /!/, `${cell.address}: no cross-sheet formulas`);
  }));
  return sheet;
}

export function productCell(row: ExcelJS.Row, label: string) {
  return row.getCell(headerColumn(row.worksheet, label));
}

export function assertExcess(cell: ExcelJS.Cell, expected: number | string) {
  assert.equal(cell.numFmt, moneyFormat);
  assert.equal(cached(cell), expected, `${cell.address}: excess stock`);
}

export function assertPartialProductCost(cell: ExcelJS.Cell, value: number) {
  assert.equal(cached(cell), value, "keep the known sales costs, not zero or retail revenue");
  assert.match(cell.numFmt, /Частично:/u);
  assert.match(JSON.stringify(cell.note) ?? "", /Неполная сумма.*известн/iu);
}

/** Totals by scope: one row per unit, closed by the money row («₸»). A unit the scope has not got maps to an empty cell. */
export function totalsGrid(sheet: ExcelJS.Worksheet, units: readonly string[] = ["л"]) {
  const idle = headerColumn(sheet, "Номенклатура");
  const category = headerColumn(sheet, "Группа"), unit = headerColumn(sheet, "Ед. учёта");
  const split = category === 2;
  const money = !(sheet.getRow(1).values as ExcelJS.CellValue[]).includes(stockCostHeader);
  const stock = headerColumn(sheet, money ? "Средний товарный запас, ₸" : stockCostHeader);
  const cost = headerColumn(sheet, calculationCostHeader);
  const excess = headerColumn(sheet, money ? "Коэффициент оборачиваемости" : excessHeader);
  const quantity = headerColumn(sheet, money ? "Дней в периоде" : calculationQtyHeader);
  const end = filterEnd(sheet);
  assert.ok(!sheet.findRow(end + 1)?.hasValues, "one physical blank row keeps the grid outside AutoFilter");
  assert.equal(sheet.getRow(end + 2).getCell(1).value, "Итоги");
  const headings = (row: ExcelJS.Row) => {
    const values: [number, ExcelJS.CellValue][] = [];
    row.eachCell((cell, column) => values.push([column, cell.value]));
    return values;
  };
  const expected: [number, ExcelJS.CellValue][] = money
    ? [...(split ? [[1, "Магазин"]] as [number, string][] : []), [category, "Категория"], [idle, "ТБД"], [unit, "Ед. учёта"],
      [stock, stockCostHeader], [excess, excessHeader], [quantity, "Продано"], [cost, calculationCostHeader]]
    : headings(sheet.getRow(1)).map(([column, label]) => [column, column === category ? "Категория" : column === idle ? "ТБД" : label]);
  assert.deepEqual(headings(sheet.getRow(end + 3)), expected, "totals stand under the same columns as the products");
  const purchase = money ? 0 : headerColumn(sheet, purchaseCostHeader);
  const profit = money ? 0 : headerColumn(sheet, profitabilityHeader);
  let gridEnd = sheet.rowCount;
  for (let n = end + 4; n <= sheet.rowCount; n++) if (sheet.getRow(n).getCell(1).value === idleTableTitle) { gridEnd = n - 2; break; }
  const totals = [];
  let unitRows = new Map<string, ExcelJS.Row>();
  for (const row of (sheet.getRows(end + 4, gridEnd - end - 3) ?? []).filter(row => row.hasValues)) {
    const label = row.getCell(category).value;
    assert.equal(typeof label, "string", "each total has its own readable label, not embedded in a formula");
    assert.equal(row.hidden, false);
    assert.equal(row.outlineLevel, 0);
    assert.equal(row.height, 15);
    row.eachCell((cell, column) => {
      if (sheet.getColumn(column).hidden && !cell.font) return;
      assert.equal(cell.font.name, "Calibri");
      assert.equal(cell.font.size, 11);
      assert.notEqual(cell.alignment.shrinkToFit, true);
      assert.notEqual(cell.alignment.wrapText, true);
      assert.equal(cell.alignment.horizontal, column <= unit ? "left" : "right");
    });
    const name = String(row.getCell(unit).value);
    if (name !== "₸") {
      for (const column of [idle, stock, cost, excess, purchase, profit]) if (column) assert.equal(row.getCell(column).value, null, "unit rows hold no money");
      unitRows.set(name, row);
      continue;
    }
    const known = unitRows;
    unitRows = new Map();
    totals.push({ row, label, store: split ? row.getCell(1).value : null, idle: row.getCell(idle), units: known,
      quantities: units.map(key => (known.get(key) ?? row).getCell(quantity)), stock: row.getCell(stock),
      cost: row.getCell(cost), excess: row.getCell(excess),
      purchase: row.getCell(purchase || 1), profit: row.getCell(profit || 1) });
  }
  assert.equal(unitRows.size, 0, "every scope ends with its money row");
  const grand = totals.at(-1)!;
  assert.equal(totals.filter(total => total.label === visibleSubtotal).length, 1);
  assert.equal(grand.label, visibleSubtotal);
  assert.equal(grand.store, null);
  assert.deepEqual([...grand.units.keys()], units);
  assert.equal(grand.row.number, gridEnd, "only one grand total; the period idle table follows after one blank row");
  assert.ok(!sheet.findRow(gridEnd + 1)?.hasValues, "one physical blank row separates the idle table");
  assert.equal(sheetValues(sheet).filter(value => value === "Итоги").length, 1);
  return { totals, grand };
}

export function filterFixture(profile: "sample" | "summary" = "summary", edge = false): TurnoverReport {
  const report = fixture("quantity");
  Object.assign(report.params, { profile, sort: "name", includeIncomplete: true, store: [], category: [] });
  report.idleStockCertified = true;
  report.idleWindows = {
    month: { from: "2026-08-01", to: "2026-09-01", certified: true },
    quarter: { from: "2026-04-01", to: "2026-07-01", certified: true }
  };
  report.populationFiltered = true;
  report.excludedIncompleteRows = 2;
  const product = (key: string, name: string, storeKey: string, storeName: string, rootGroupKey: string,
    rootGroupName: string, unit: string, unitKey: string, quantity: number, cost: number | null, revenue: number,
    purchase: [number | null, number | null] = [null, null], idle: [boolean | null, boolean | null] = [null, null]): TurnoverRow => ({
    ...row, key: `${storeKey}:${key}`, sku: key, name, storeKey, storeName, rootGroupKey, rootGroupName,
    purchaseQty: purchase[0], purchaseCost: purchase[1], idlePrevMonth: idle[0], idlePrevQuarter: idle[1],
    categoryKey: rootGroupKey, categoryName: rootGroupName, unit,
    turnoverCost: cost !== null && cost >= 0 ? cost / 150 : null,
    periodSales: { ...sales, quantity, cost, revenue },
    daily: row.daily.map((day, i) => ({
      ...day, unit, unitKey, salesQty: i === 0 ? quantity : 0, salesCost: cost === null ? null : i === 0 ? cost : 0
    }))
  });
  report.rows = [
    product("coffee", "Кофе", "a", "Астана", "coffee", "Кофе", "кг", "kg", 3.5, 12000, 15000, [4, 10000], [true, false]),
    { ...product("tea", "Чай", "a", "Астана", "tea", "Чай", "шт", "unit:pieces", 0, 0, 0, [0, 0], [false, true]),
      closingQty: 2.5, closingCost: 25, closingCostEstimated: true, idleStock: true },
    product("tea", "Чай", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", 2.75, 4000, 6000, [3, 5000], [false, false])
  ];
  if (edge) {
    const returning = product("return", "Возврат", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", -1.25, -12.5, -20);
    returning.periodSales.estimated = true;
    report.rows.push(returning, product("unknown", "Без стоимости", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", 0.25, null, 500));
  }
  const totals = report.totals.overall;
  report.totals.overall = { ...totals, unit: null, openingQty: null, closingQty: null, averageQty: null, turnoverQty: null,
    turnoverQtyDays: null, daily: [], periodSales: { ...sales, quantity: null, cost: 17001 } };
  report.totals.byStore = [
    { storeKey: "a", byUnit: [], total: { ...totals, periodSales: { ...sales, cost: 13001 } } },
    { storeKey: "b", byUnit: [], total: { ...totals, periodSales: { ...sales, cost: 5001 } } }
  ];
  return report;
}

export const fractionalQuantity = 1.53434235;
export const fractionalCost = 12000.12678;
export const halfCent = 100.005;

export function fractionFixture(mode: "quantity" | "money"): TurnoverReport {
  const report = filterFixture();
  const [coffee, , tea] = report.rows;
  coffee.openingQty = fractionalQuantity;
  coffee.openingCost = 100.12678;
  coffee.periodSales = { ...coffee.periodSales, quantity: fractionalQuantity, cost: fractionalCost };
  coffee.daily[0] = { ...coffee.daily[0], quantity: fractionalQuantity, stockCost: 100.12678,
    salesQty: fractionalQuantity, salesCost: fractionalCost };
  tea.periodSales = { ...tea.periodSales, quantity: 2 };
  tea.openingQty = halfCent;
  tea.openingCost = halfCent;
  tea.daily[0] = { ...tea.daily[0], quantity: halfCent, stockCost: halfCent, salesQty: 2 };
  report.params.mode = mode;
  return report;
}

export const wideQuantity = 123456789012.34;
export const wideCosts = [500000000000000, 499999999999999] as const;

export function wideTotalsFixture() {
  const report = filterFixture();
  const base = report.rows[0];
  report.rows = (["упаковок", "комплектов"] as const).flatMap((unit, i) => [1, -1].map(sign => {
    const id = `${i}:${sign}`, quantity = sign * wideQuantity, cost = sign * wideCosts[i];
    return {
      ...base, key: id, sku: id, name: sign === 1 ? "Продажа" : "Возврат", unit,
      periodSales: { ...sales, quantity, cost },
      daily: base.daily.map((day, d) => ({
        ...day, unit, unitKey: `wide-${i}`, salesQty: d === 0 ? quantity : 0, salesCost: d === 0 ? cost : 0
      }))
    };
  }));
  return report;
}

export const costEstimateText = /В т\. ч\. расчётная оценка/iu;

export function hasCostEstimateText(value: ExcelJS.CellValue) {
  return typeof value === "string" && costEstimateText.test(value);
}

export function withStockCostEstimate(report: TurnoverReport) {
  const daily = row.daily.map((day, index) => index === 0 ? { ...day, stockCostEstimated: true } : { ...day });
  report.rows = [
    { ...row, stockCostEstimated: true, daily },
    { ...row, key: "ordinary", name: "Обычный товар", stockCostEstimated: false }
  ];
  report.daily = daily;
  const total = { ...report.totals.overall, stockCostEstimated: true, daily };
  report.totals.overall = total;
  report.totals.byUnit = [{ ...total, unitKey: "litre" }];
  report.totals.byStore = [{ storeKey: "store", total, byUnit: report.totals.byUnit }];
  return report;
}
