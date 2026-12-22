import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough, Writable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { setImmediate } from "node:timers/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { writeTurnoverWorkbook } from "../src/services/turnover-workbook.js";
import { turnoverCoefficientBand } from "../src/services/turnover-domain.js";
import JSZip from "jszip";
import type { TurnoverReport, TurnoverRow, TurnoverSales } from "../src/services/turnover-types.js";

const sales: TurnoverSales = { quantity: 12, cost: 120, revenue: 180, averageDailyQty: 6, averageDailyCost: 60 };
const row: TurnoverRow = {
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
function fixture(mode: TurnoverReport["params"]["mode"]): TurnoverReport {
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
async function workbookBytes(report: TurnoverReport, fixtureName?: string) {
  const stream = new PassThrough();
  const [, bytes] = await Promise.all([writeTurnoverWorkbook(report, stream), buffer(stream)]);
  if (fixtureName && process.env.TURNOVER_WORKBOOK_FIXTURE_DIR) {
    await mkdir(process.env.TURNOVER_WORKBOOK_FIXTURE_DIR, { recursive: true });
    await writeFile(join(process.env.TURNOVER_WORKBOOK_FIXTURE_DIR, fixtureName), bytes);
  }
  return bytes;
}

async function load(report: TurnoverReport, fixtureName?: string) {
  const bytes = await workbookBytes(report, fixtureName);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  return workbook;
}

function sheetValues(sheet: ExcelJS.Worksheet): ExcelJS.CellValue[] {
  const values: ExcelJS.CellValue[] = [];
  sheet.eachRow(row => row.eachCell(cell => values.push(cell.value)));
  return values;
}

function namedRow(sheet: ExcelJS.Worksheet, label: string): ExcelJS.Row {
  const itemColumn = headerColumn(sheet, "Номенклатура");
  for (let n = 2, end = filterEnd(sheet); n <= end; n++) {
    const row = sheet.findRow(n);
    if (row?.getCell(itemColumn).value === label) return row;
  }
  assert.fail(`missing product row: ${label}`);
}

function headerColumn(sheet: ExcelJS.Worksheet, label: string): number {
  const column = (sheet.getRow(1).values as ExcelJS.CellValue[]).indexOf(label);
  assert.ok(column > 0, `missing ${sheet.name} heading: ${label}`);
  return column;
}

function cached(cell: ExcelJS.Cell) {
  return cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
}

function filterEnd(sheet: ExcelJS.Worksheet): number {
  const range = sheet.autoFilter;
  const match = typeof range === "string" && /^A1:[A-Z]+(\d+)$/.exec(range);
  assert.ok(match, `missing standard AutoFilter: ${sheet.name}`);
  return Number(match[1]);
}

/** The «Итоги» grid title follows the products and their aligned «ИТОГО» rows. */
function gridTitle(sheet: ExcelJS.Worksheet): number {
  for (let n = filterEnd(sheet) + 1; n <= sheet.rowCount; n++) if (sheet.getRow(n).getCell(1).value === "Итоги") return n;
  assert.fail("missing totals grid");
}

function assertBodyFilter(sheet: ExcelJS.Worksheet, lastPublicColumn: number, lastProductRow: number) {
  const id = sheet.getColumn(lastPublicColumn + 1);
  assert.equal(sheet.autoFilter, `A1:${id.letter}${lastProductRow}`,
    "AutoFilter ends at the last product and includes the sortable ID, but no totals or helper columns");
  assert.equal(id.hidden, true, "the stable product ID travels with sorted rows but stays hidden");
}

const storeSubtotal = "Итого";
const visibleSubtotal = "Всего";
const emptyAmount = "—";
const stockCostHeader = "Средний запас, ₸";
const calculationCostHeader = "Себестоимость продаж, ₸";
const calculationQtyHeader = "Продажи за период";
const excessHeader = "Излишек запаса, ₸";
const notCalculated = "Не рассчитано";
const purchaseQtyHeader = "Закуп, шт";
const purchaseCostHeader = "Закуп, ₸";
const profitabilityHeader = "Рентабельность, %";
const idleTableTitle = "ТБД по периодам";
const moneyFormat = '#,##0.00" ₸"';

function standardSheet(workbook: ExcelJS.Workbook) {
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

function productCell(row: ExcelJS.Row, label: string) {
  return row.getCell(headerColumn(row.worksheet, label));
}

function assertExcess(cell: ExcelJS.Cell, expected: number | string) {
  assert.equal(cell.numFmt, moneyFormat);
  assert.equal(cached(cell), expected, `${cell.address}: excess stock`);
}

function assertPartialProductCost(cell: ExcelJS.Cell, value: number) {
  assert.equal(cached(cell), value, "keep the known sales costs, not zero or retail revenue");
  assert.match(cell.numFmt, /Частично:/u);
  assert.match(JSON.stringify(cell.note) ?? "", /Неполная сумма.*известн/iu);
}

function totalsGrid(sheet: ExcelJS.Worksheet, units: readonly string[] = ["л"]) {
  const idle = headerColumn(sheet, "Номенклатура");
  const category = headerColumn(sheet, "Группа");
  const split = category === 2;
  const money = !(sheet.getRow(1).values as ExcelJS.CellValue[]).includes(stockCostHeader);
  const start = headerColumn(sheet, money ? "Сумма остатков за период, ₸" : "Сумма остатков за период");
  const stock = headerColumn(sheet, money ? "Средний товарный запас, ₸" : stockCostHeader);
  const cost = headerColumn(sheet, calculationCostHeader);
  const excess = headerColumn(sheet, money ? "Коэффициент оборачиваемости" : excessHeader);
  const metricSlots = Array.from({ length: 6 }, (_, i) => start + i);
  const unitSlots = metricSlots.filter(col => col !== stock && col !== cost && col !== excess);
  const end = filterEnd(sheet);
  assert.ok(!sheet.findRow(end + 1)?.hasValues, "one physical blank row keeps the totals outside AutoFilter");
  const title = gridTitle(sheet);
  const header = sheet.getRow(title + 1);
  const unitColumns = units.map((unit, i) => {
    const column = unitSlots[i] ?? start + (money ? 6 : 13) + i - unitSlots.length;
    return [column, `Продано, ${unit}`] as const;
  });
  const purchase = money ? 0 : headerColumn(sheet, purchaseCostHeader);
  const profit = money ? 0 : headerColumn(sheet, profitabilityHeader);
  const layout: (readonly [number, string])[] = [[category, "Категория"], [idle, "ТБД"],
    ...unitColumns, [stock, stockCostHeader], [cost, calculationCostHeader], [excess, excessHeader],
    ...(money ? [] : [[purchase, purchaseCostHeader], [profit, profitabilityHeader]] as [number, string][])];
  if (split) layout.unshift([1, "Магазин"]);
  const headings: [number, ExcelJS.CellValue][] = [];
  header.eachCell((cell, column) => headings.push([column, cell.value]));
  assert.deepEqual(headings, layout.sort(([left], [right]) => left - right), "only the contracted grid headers");
  for (const [col] of layout) assert.equal(sheet.getColumn(col).hidden, false);
  let gridEnd = sheet.rowCount;
  for (let n = title + 2; n <= sheet.rowCount; n++) if (sheet.getRow(n).getCell(1).value === idleTableTitle) { gridEnd = n - 2; break; }
  const totals = (sheet.getRows(title + 2, gridEnd - title - 1) ?? []).filter(row => row.hasValues).map(row => {
    const label = row.getCell(category).value;
    assert.equal(typeof label, "string", "each total has its own readable label, not embedded in a formula");
    assert.equal(row.hidden, false);
    assert.equal(row.outlineLevel, 0);
    assert.equal(row.height, 15);
    for (const [col] of layout) {
      const cell = row.getCell(col);
      if (cell.value === null) continue;
      assert.equal(cell.font.name, "Calibri");
      assert.equal(cell.font.size, 11);
      assert.notEqual(cell.alignment.shrinkToFit, true);
      assert.notEqual(cell.alignment.wrapText, true);
    }
    assert.equal(row.getCell(idle).alignment.horizontal, "left");
    for (const col of [stock, cost, excess, ...(money ? [] : [purchase, profit]), ...unitColumns.map(([col]) => col)]) {
      assert.equal(row.getCell(col).alignment.horizontal, "right");
    }
    return { row, label, store: split ? row.getCell(1).value : null, idle: row.getCell(idle),
      quantities: unitColumns.map(([col]) => row.getCell(col)), stock: row.getCell(stock),
      cost: row.getCell(cost), excess: row.getCell(excess),
      purchase: row.getCell(purchase || 1), profit: row.getCell(profit || 1) };
  });
  const grand = totals.at(-1)!;
  assert.equal(totals.filter(total => total.label === visibleSubtotal).length, 1);
  assert.equal(grand.label, visibleSubtotal);
  assert.equal(grand.store, null);
  assert.equal(grand.row.number, gridEnd, "only one grand total; the period idle table follows after one blank row");
  assert.ok(!sheet.findRow(gridEnd + 1)?.hasValues, "one physical blank row separates the idle table");
  assert.equal(sheetValues(sheet).filter(value => value === "Итоги").length, 1);
  return { totals, grand };
}

function filterFixture(profile: "sample" | "summary" = "summary", edge = false): TurnoverReport {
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
    rootGroupName: string, unit: string, unitKey: string, quantity: number, cost: number | null,
    purchase: [number | null, number | null] = [null, null], idle: [boolean | null, boolean | null] = [null, null]): TurnoverRow => ({
    ...row, key: `${storeKey}:${key}`, sku: key, name, storeKey, storeName, rootGroupKey, rootGroupName,
    purchaseQty: purchase[0], purchaseCost: purchase[1], idlePrevMonth: idle[0], idlePrevQuarter: idle[1],
    categoryKey: rootGroupKey, categoryName: rootGroupName, unit,
    turnoverCost: cost !== null && cost >= 0 ? cost / 150 : null,
    periodSales: { ...sales, quantity, cost, revenue: cost },
    daily: row.daily.map((day, i) => ({
      ...day, unit, unitKey, salesQty: i === 0 ? quantity : 0, salesCost: cost === null ? null : i === 0 ? cost : 0
    }))
  });
  report.rows = [
    product("coffee", "Кофе", "a", "Астана", "coffee", "Кофе", "кг", "kg", 3.5, 12000, [4, 10000], [true, false]),
    { ...product("tea", "Чай", "a", "Астана", "tea", "Чай", "шт", "unit:pieces", 0, 0, [0, 0], [false, true]),
      closingQty: 2.5, closingCost: 25, closingCostEstimated: true, idleStock: true },
    product("tea", "Чай", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", 2.75, 4000, [3, 5000], [false, false])
  ];
  if (edge) {
    const returning = product("return", "Возврат", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", -1.25, -12.5);
    returning.periodSales.estimated = true;
    report.rows.push(returning, product("unknown", "Без стоимости", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", 0.25, null));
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

const fractionalQuantity = 1.53434235;
const fractionalCost = 12000.12678;
const halfCent = 100.005;

function fractionFixture(mode: "quantity" | "money"): TurnoverReport {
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

const wideQuantity = 123456789012.34;
const wideCosts = [500000000000000, 499999999999999] as const;

function wideTotalsFixture() {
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

const costEstimateText = /В т\. ч\. расчётная оценка/iu;

function hasCostEstimateText(value: ExcelJS.CellValue) {
  return typeof value === "string" && costEstimateText.test(value);
}

function withStockCostEstimate(report: TurnoverReport) {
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

test("standard financial exports keep estimated stock amounts without provenance markers", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = withStockCostEstimate(fixture("money"));
    Object.assign(report.params, { profile, sort: "name", includeIncomplete: true });
    report.rows.push(
      { ...row, key: "initial-only", name: "Только начальный остаток", openingCostEstimated: true },
      { ...row, key: "day-only", name: "Только дневной остаток", averageCost: null, turnoverCost: null, turnoverCostDays: null,
        daily: row.daily.map((day, index) => index === 0 ? { ...day, stockCost: null }
          : index === 1 ? { ...day, stockCostEstimated: true } : day) }
    );
    const sheet = standardSheet(await load(report));
    const affected = namedRow(sheet, row.name);
    assert.equal(productCell(affected, "28.09.").value, 100);
    assert.equal(productCell(affected, "28.09. / 2").result, 50);
    assert.equal(productCell(affected, "Средний товарный запас, ₸").result, 150);
    assert.equal(cached(productCell(affected, calculationCostHeader)), 120);
    assert.equal(cached(productCell(namedRow(sheet, "Обычный товар"), "Средний товарный запас, ₸")), 150);
    assert.equal(cached(productCell(namedRow(sheet, "Только начальный остаток"), "28.09.")), 100);
    assert.equal(cached(productCell(namedRow(sheet, "Только дневной остаток"), "29.09.")), 150);
  }
});

test("analytical tables distinguish stock-only estimates from sales", async () => {
  const report = withStockCostEstimate(fixture("both"));
  report.rows[0]!.openingCostEstimated = true;
  report.totals.overall = { ...report.totals.overall, stockCostEstimated: false, closingCostEstimated: true };
  const workbook = await load(report);
  const main = workbook.getWorksheet("Оборачиваемость")!;
  assert.equal(main.getCell("G5").value, row.name);
  assert.equal(main.getCell("T5").value, 120);
  const productSource = (main.getRow(5).values as ExcelJS.CellValue[]).find(hasCostEstimateText);
  assert.match(String(productSource), /начальный остаток.*средний запас/iu);
  assert.doesNotMatch(String(productSource), /конечный остаток/iu);
  const unitSource = (main.getRow(7).values as ExcelJS.CellValue[]).find(hasCostEstimateText);
  assert.match(String(unitSource), /средний запас/iu);
  assert.doesNotMatch(String(unitSource), /начальный остаток|конечный остаток/iu);
  const overallSource = (main.getRow(8).values as ExcelJS.CellValue[]).find(hasCostEstimateText);
  assert.match(String(overallSource), /конечный остаток/iu);
  assert.doesNotMatch(String(overallSource), /начальный остаток|средний запас/iu);
  assert.ok(!(main.getRow(6).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
  const audit = workbook.getWorksheet("Ежедневные остатки")!;
  assert.equal(audit.getCell("I5").value, 100);
  assert.equal(audit.getCell("K5").value, 20);
  assert.ok((audit.getRow(5).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
  for (const index of [6, 7, 8, 9, 10]) assert.ok(!(audit.getRow(index).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
  for (const sheet of workbook.worksheets) {
    if (sheet !== main && sheet !== audit) assert.ok(!sheetValues(sheet).some(hasCostEstimateText), sheet.name);
  }
});

test("analytical day exports preserve individual dates and authoritative estimated stock totals", async () => {
  const report = withStockCostEstimate(fixture("money"));
  report.totals.overall = { ...report.totals.overall, stockCostEstimated: false, openingCostEstimated: true };
  report.params.groupBy = "day";
  report.rows = report.rows.map(item => ({ ...item, daily: [] }));
  const workbook = await load(report);
  const main = workbook.getWorksheet("Оборачиваемость")!;
  assert.equal(main.getCell("A5").value, "2026-09-28");
  assert.equal(main.getCell("D5").value, 100);
  assert.equal(main.getCell("E5").value, 20);
  for (const index of [5, 8, 9]) assert.ok((main.getRow(index).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
  const overallSource = (main.getRow(9).values as ExcelJS.CellValue[]).find(hasCostEstimateText);
  assert.match(String(overallSource), /начальный остаток/iu);
  assert.doesNotMatch(String(overallSource), /средний запас|конечный остаток/iu);
  for (const index of [6, 7]) assert.ok(!(main.getRow(index).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
  const audit = workbook.getWorksheet("Ежедневные остатки")!;
  assert.ok((audit.getRow(5).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
  assert.ok(!(audit.getRow(6).values as ExcelJS.CellValue[]).some(hasCostEstimateText));
});

test("estimate provenance remains blank for unavailable monetary stock", async () => {
  const report = withStockCostEstimate(fixture("money"));
  Object.assign(report.params, { groupBy: "day", includeIncomplete: true });
  report.daily = report.daily.map((day, index) => index === 1
    ? { ...day, stockCost: null, stockCostEstimated: true }
    : day);
  Object.assign(report.totals.overall, { openingCostEstimated: true, closingCostEstimated: true,
    openingCost: null, closingCost: null, averageCost: null });
  const main = (await load(report)).getWorksheet("Оборачиваемость")!;
  assert.match(String(main.getCell("I5").value), costEstimateText);
  assert.equal(main.getCell("D6").value, "n/a");
  assert.equal(main.getCell("I6").value, null);
  assert.match(String(main.getCell("I8").value), costEstimateText, "authoritative unit total retains its source");
  assert.equal(main.getCell("I9").value, null, "unavailable overall stock is not sourced in the file");
});

test("stock estimates leave quantity exports and their dimensions unchanged", async () => {
  for (const [profile, mode] of [["sample", "both"], ["sample", "quantity"], ["full", "quantity"]] as const) {
    const [ordinary, affected] = await Promise.all([fixture(mode), withStockCostEstimate(fixture(mode))].map(report => {
      report.params.profile = profile;
      return load(report);
    }));
    assert.deepEqual(affected.worksheets.map(sheet => [sheet.name, sheet.columnCount]),
      ordinary.worksheets.map(sheet => [sheet.name, sheet.columnCount]));
    for (const sheet of affected.worksheets) {
      assert.ok(!sheetValues(sheet).some(hasCostEstimateText));
    }
  }
});

test("standard exports retain signed estimated sales but omit estimate markers from values, results and notes", async () => {
  for (const [profile, mode] of [["sample", "money"], ["sample", "quantity"], ["summary", "both"]] as const) {
    const report = fixture(mode);
    Object.assign(report.params, { profile, sort: "name", includeIncomplete: true });
    report.rows = [
      { ...row, periodSales: { ...sales, cost: -12.34, estimated: true } },
      { ...row, key: "unknown", name: "Неизвестная себестоимость", periodSales: { ...sales, cost: null, estimated: true },
        daily: row.daily.map(day => ({ ...day, salesCost: null })) },
      { ...row, key: "actual", name: "Бухгалтерская себестоимость" }
    ];
    const total = { ...report.totals.overall, periodSales: { ...sales, cost: 0, estimated: true as const } };
    report.totals.overall = total;
    report.totals.byStore = [{ storeKey: "store", total, byUnit: [] }];
    const sheet = standardSheet(await load(report));
    const product = namedRow(sheet, row.name);
    assert.equal(cached(productCell(product, calculationCostHeader)), -12.34);
    assert.equal(cached(productCell(namedRow(sheet, "Неизвестная себестоимость"), calculationCostHeader)), "n/a");
    assert.equal(cached(productCell(namedRow(sheet, "Бухгалтерская себестоимость"), calculationCostHeader)), 120);
    const { grand } = totalsGrid(sheet);
    assert.match(String(cached(grand.cost)), /^Частично:\s*107[,.]66\s*₸$/u);
    assertExcess(grand.excess, "Частично: 280,00\u00a0₸");
    if (mode !== "money") {
      assert.equal(cached(productCell(product, calculationQtyHeader)), 12);
      assertExcess(productCell(product, excessHeader), 200);
      assert.equal(productCell(namedRow(sheet, "Неизвестная себестоимость"), excessHeader).value, "n/a");
      assertBodyFilter(sheet, headerColumn(sheet, profitabilityHeader), namedRow(sheet, "Бухгалтерская себестоимость").number);
    }
  }
});

test("analytical exports distinguish estimated sales by period, window, day and authoritative totals", async () => {
  const report = fixture("both");
  Object.assign(report.params, { profile: "full", includeIncomplete: true });
  const estimated = { ...sales, cost: -12.34, estimated: true as const };
  report.rows = [{
    ...row, periodSales: estimated, comparisonSales: { ...sales, estimated: true },
    windows: row.windows.map(window => ({ ...window, previousSales: estimated })),
    daily: row.daily.map((day, index) => index === 0 ? { ...day, salesCostEstimated: true, salesCost: -4.25 } : day)
  }];
  report.daily = row.daily.map((day, index) => index === 1 ? { ...day, salesCostEstimated: true, salesCost: 0 }
    : index === 2 ? { ...day, salesCostEstimated: true, salesCost: null } : day);
  report.totals.byUnit = [{ ...report.totals.overall, unitKey: "litre", periodSales: estimated }];
  report.totals.overall = { ...report.totals.overall, periodSales: { ...estimated, cost: null } };
  const provenance = (sheet: ExcelJS.Worksheet, index: number) =>
    (sheet.getRow(index).values as ExcelJS.CellValue[]).find(hasCostEstimateText);

  const workbook = await load(report);
  const main = workbook.getWorksheet("Оборачиваемость")!;
  assert.equal(main.getCell("T5").value, -12.34);
  assert.match(String(provenance(main, 5)), /себестоимость продаж периода, себестоимость продаж периода сравнения/iu);
  assert.match(String(provenance(main, 6)), /себестоимость продаж периода/iu);
  assert.equal(provenance(main, 7), undefined, "an unknown total is not an estimate");
  const windows = workbook.getWorksheet("Продажи 7 14 30 дней")!;
  assert.match(String(provenance(windows, 5)), /себестоимость продаж предыдущего окна/iu);
  assert.doesNotMatch(String(provenance(windows, 5)), /текущего окна/iu);
  const audit = workbook.getWorksheet("Ежедневные остатки")!;
  assert.equal(audit.getCell("K5").value, -4.25);
  assert.match(String(provenance(audit, 5)), /себестоимость продаж/iu);
  assert.equal(provenance(audit, 6), undefined);

  report.params.groupBy = "day";
  const byDay = (await load(report)).getWorksheet("Оборачиваемость")!;
  assert.equal(byDay.getCell("G6").value, 0);
  assert.match(String(provenance(byDay, 6)), /себестоимость продаж/iu);
  assert.equal(byDay.getCell("G7").value, "n/a");
  assert.equal(provenance(byDay, 7), undefined);
  assert.match(String(provenance(byDay, 8)), /себестоимость продаж периода/iu);
  assert.equal(provenance(byDay, 9), undefined);
});

test("Excel keeps unsafe decimals as exact text without replacing unaffected formulas", async () => {
  const report = fixture("money");
  const opening = "1000000000000000.125";
  const average = "250000000000175.03125";
  const salesCost = "1250000000000875.15625";
  const updated = {
    ...row, openingCost: Number(opening), closingCost: 300, averageCost: Number(average),
    exact: { openingCost: opening, averageCost: average },
    turnoverCost: 5, turnoverCostDays: 0.6,
    periodSales: { ...sales, cost: Number(salesCost), exact: { cost: salesCost }, estimated: true as const },
    daily: [
      { ...row.daily[0]!, stockCost: Number(opening), exact: { stockCost: opening } },
      { ...row.daily[1]!, stockCost: 200, salesCost: 1234567890123456 },
      { ...row.daily[2]!, stockCost: 300 }
    ]
  };
  report.rows = [updated];
  report.daily = updated.daily;
  report.totals.overall = {
    ...report.totals.overall, openingCost: updated.openingCost, averageCost: updated.averageCost,
    exact: updated.exact, daily: updated.daily, periodSales: updated.periodSales,
    turnoverCost: updated.turnoverCost, turnoverCostDays: updated.turnoverCostDays
  };
  Object.assign(report.params, { profile: "sample", includeIncomplete: true });
  const main = standardSheet(await load(report));
  const product = namedRow(main, row.name);
  assert.equal(product.getCell(4).value, opening);
  assert.equal(product.getCell(5).value, "500000000000000.0625");
  assert.equal(product.getCell(7).result, 150, "the safe closing boundary still uses its half-day formula");
  assert.equal(product.getCell(9).value, "500000000000350.0625");
  assert.equal(product.getCell(10).value, average);
  assert.equal(product.getCell(11).value, 5, "use the authoritative ratio instead of recalculating from a text operand");
  assert.equal(product.getCell(13).value, salesCost);
  const { grand } = totalsGrid(main);
  assert.match(String(cached(grand.cost)), /^1250000000000875[,.]16\s*₸$/u);
  assert.equal(cached(grand.stock), notCalculated, "Excel cannot calculate this daily average to the cent");
  assertExcess(grand.excess, 0);

  report.params.mode = "quantity";
  const quantitySheet = standardSheet(await load(report));
  const quantityProduct = namedRow(quantitySheet, row.name);
  assert.equal(productCell(quantityProduct, stockCostHeader).value, average);
  assert.equal(productCell(quantityProduct, calculationCostHeader).value, salesCost);
  const quantityGrand = totalsGrid(quantitySheet).grand;
  assert.equal(cached(quantityGrand.stock), notCalculated);
  assertExcess(quantityGrand.excess, 0);
  report.params.mode = "money";

  report.params.profile = "full";
  const analytical = await load(report);
  const costs = analytical.getWorksheet("Оборачиваемость")!;
  assert.equal(costs.getCell("J5").value, opening);
  assert.equal(costs.getCell("L5").value, average);
  assert.equal(costs.getCell("M5").value, salesCost);
  assert.equal(costs.getCell("M6").value, salesCost);
  const audit = analytical.getWorksheet("Ежедневные остатки")!;
  assert.equal(audit.getCell("H5").value, opening);
  assert.equal(audit.getCell("I6").value, "1234567890123456");
});

test("standard outline hides one chronological quantity group at 2, 3 and 366 days with one collapse marker", async () => {
  for (const dayCount of [2, 3, 366]) {
    const report = fixture("both");
    const date = (offset: number) => new Date(Date.UTC(2024, 0, 1 + offset)).toISOString().slice(0, 10);
    Object.assign(report.params, { profile: "sample", sort: "name", from: date(0), to: date(dayCount) });
    const daily = Array.from({ length: dayCount }, (_, i) => ({
      ...row.daily[0], date: date(i), weight: i === 0 || i === dayCount - 1 ? 0.5 : 1, quantity: 10, stockCost: 200
    }));
    const metrics = { daily, openingQty: 10, closingQty: 10, averageQty: 10, openingCost: 200, closingCost: 200,
      averageCost: 200, turnoverQty: 1.2, turnoverCost: 0.6, turnoverQtyDays: dayCount / 1.2, turnoverCostDays: dayCount / 0.6 };
    report.rows = [{ ...row, ...metrics }];
    report.daily = daily;
    report.totals.overall = { ...report.totals.overall, ...metrics };
    const bytes = await workbookBytes(report, `turnover-end-outline-${dayCount}.xlsx`);
    const zip = await JSZip.loadAsync(bytes);
    const main = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    const detailsEnd = 3 + dayCount + 2;
    assert.match(main, /<outlinePr\b[^>]*summaryRight="1"/);
    assert.match(main, /<sheetFormatPr\b[^>]*outlineLevelCol="1"/);
    assert.match(main, /<pane\b[^>]*xSplit="2"[^>]*ySplit="1"[^>]*state="frozen"/);
    const columns = [...main.matchAll(/<col\b[^>]*\/>/g)].map(match => match[0]);
    const column = (i: number) => columns.find(col => col.includes(`min="${i}"`));
    const hidden = columns.filter(col => col.includes('hidden="1"') && Number(/min="(\d+)"/.exec(col)![1]) <= detailsEnd);
    assert.equal(hidden.length, 1);
    assert.match(hidden[0]!, new RegExp(`min="4" max="${detailsEnd}"[^>]*outlineLevel="1"`));
    assert.doesNotMatch(hidden[0]!, /collapsed=/);
    const collapsed = columns.filter(col => col.includes('collapsed="1"'));
    assert.deepEqual(collapsed, [column(detailsEnd + 1)]);
    assert.match(collapsed[0]!, new RegExp(`min="${detailsEnd + 1}" max="${detailsEnd + 1}"`));
    assert.doesNotMatch(collapsed[0]!, /hidden=|outlineLevel=/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const mainSheet = standardSheet(workbook);
    const product = namedRow(mainSheet, row.name);
    assert.equal(product.getCell(detailsEnd + 1).result, 10 * (dayCount - 1));
    assert.equal(product.getCell(detailsEnd + 2).result, 10);
    assert.equal(product.getCell(detailsEnd + 3).result, 1.2);
    assert.equal(product.getCell(detailsEnd + 4).value, dayCount);
    const range = `E${product.number}:${mainSheet.getColumn(detailsEnd - 1).letter}${product.number}`;
    assert.match(product.getCell(detailsEnd + 1).formula!, new RegExp(`COUNT\\(${range}\\)=${dayCount},SUMIF\\(${range},">0"\\)`));
    assert.match(product.getCell(detailsEnd + 2).formula!, new RegExp(`COUNTIF\\(${range},">0"\\)-IF\\(E`));
    for (const col of [detailsEnd + 1, detailsEnd + 2]) {
      const cell = product.getCell(col);
      const formula = cell.formula!;
      assert.ok(formula.length < 120, "recalculation must use the contiguous range, not one term per day");
      assert.doesNotMatch(formula, /SUMPRODUCT|MOD\(COLUMN/);
      assert.doesNotMatch(main, /<f t="array"/);
    }
    assertBodyFilter(mainSheet, detailsEnd + 13, product.number);
  }
});

test("quantity turnover is independent of valuation and partial sales cost never becomes a complete money ratio", async () => {
  const report = fixture("both");
  Object.assign(report.params, { profile: "sample", sort: "name" });
  const amounts = { ...sales, quantity: 40, cost: 900 };
  const daily = row.daily.map((day, i) => ({ ...day, quantity: [10, 20, 30][i], stockCost: [100, 300, 500][i] }));
  const complete = { ...row, daily, averageQty: 20, averageCost: 300, turnoverQty: 2, turnoverCost: 3,
    turnoverQtyDays: 1.5, turnoverCostDays: 1, closingCost: 1100, periodSales: amounts };
  const partial = { ...complete, key: "partial", name: "Без стоимости запаса", averageCost: null, turnoverCost: null, turnoverCostDays: null,
    closingCost: null, daily: daily.map((day, i) => i === 1 ? { ...day, stockCost: null } : day) };
  const noCost = { ...partial, key: "no-cost", name: "Без себестоимости продаж", closingCost: 1100,
    daily: partial.daily.map((day, i) => i === 0 ? { ...day, salesCostEstimated: true } : { ...day, salesCost: null }),
    periodSales: { ...amounts, cost: null, revenue: 1234 } };
  report.rows = [complete, partial, noCost];
  report.totals.overall = {
    ...report.totals.overall, daily: partial.daily.map(day => ({ ...day, quantity: day.quantity! * 3 })),
    averageQty: 60, turnoverQty: 2, turnoverQtyDays: 1.5,
    averageCost: null, turnoverCost: null, turnoverCostDays: null,
    periodSales: { ...amounts, quantity: 120, cost: null }
  };
  const main = standardSheet(await load(report, "turnover-end-recalculate.xlsx"));
  for (const product of report.rows) {
    const calc = namedRow(main, product.name);
    assert.deepEqual([9, 10, 11, 13, 14].map(col => cached(calc.getCell(col))), [40, 20, 2, 40, 1.5]);
  }
  assertBodyFilter(main, 21, namedRow(main, noCost.name).number);
  const valuedProduct = namedRow(main, complete.name);
  assert.equal(cached(productCell(valuedProduct, stockCostHeader)), 300);
  for (const product of [complete, partial]) assert.equal(cached(productCell(namedRow(main, product.name), calculationCostHeader)), 900);
  assertPartialProductCost(productCell(namedRow(main, noCost.name), calculationCostHeader), 20);
  assertExcess(productCell(valuedProduct, excessHeader), 200);
  for (const product of [partial, noCost]) assert.equal(productCell(namedRow(main, product.name), excessHeader).value, null);
  const { grand } = totalsGrid(main);
  assert.equal(cached(grand.cost), "Частично: 1\u00a0820,00\u00a0₸",
    "the known subtotal excludes unvalued sales and retail revenue");
  assert.equal(cached(grand.stock), "Частично: 600,00\u00a0₸",
    "known daily sums are 300, 300 and 1500; endpoints count half");
  assertExcess(grand.excess, "Частично: 200,00\u00a0₸");
  assert.equal(cached(grand.quantities[0]), "120");
  assert.equal(cached(productCell(valuedProduct, profitabilityHeader)), 80, "revenue 180 against purchase 100");
  assert.equal(cached(productCell(namedRow(main, noCost.name), profitabilityHeader)), 1134,
    "an unknown sales cost does not matter: profitability uses retail revenue");
  assert.ok(Math.abs(Number(cached(grand.profit)) - (1594 - 300) / 300 * 100) < 1e-9, "(Σ revenue − Σ purchase) / Σ purchase");
  const body = main.getRows(2, filterEnd(main) - 1)!;
  for (const amount of [100, 300, 500, 900, 1234]) {
    assert.ok(body.every(candidate => !((candidate.values as ExcelJS.CellValue[])
      .slice(1, 15).includes(amount))), "stock and turnover body columns remain quantity-only");
  }

  Object.assign(report.params, { mode: "money", includeIncomplete: true });
  report.rows = [{ ...noCost, averageCost: 300, turnoverCost: 20 / 300, turnoverCostDays: 45,
    daily: daily.map((day, i) => i === 0 ? day : { ...day, salesCost: null }) }];
  const money = standardSheet(await load(report));
  const incomplete = namedRow(money, noCost.name);
  assertPartialProductCost(productCell(incomplete, calculationCostHeader), 20);
  for (const col of [11, 14]) {
    const ratio = incomplete.getCell(col);
    assert.equal(ratio.result ?? ratio.value, "n/a", "partial sales cost cannot produce turnover ratios");
  }
});
test("standard workbook keeps confirmed idle stock without inventing turnover days or a missing valuation", async () => {
  const report = fixture("both");
  report.params.profile = "sample";
  const product = report.rows[0]!;
  Object.assign(product, { idleStock: true, averageCost: null, closingCost: null, turnoverQty: 0, turnoverCost: null,
    turnoverQtyDays: null, turnoverCostDays: null, periodSales: { quantity: 0, cost: 0, revenue: 0, averageDailyQty: 0, averageDailyCost: 0 } });
  product.daily = product.daily.map(day => ({ ...day, stockCost: null, salesQty: 0, salesCost: 0, revenue: 0 }));
  const sheet = standardSheet(await load(report));
  const data = namedRow(sheet, product.name);
  assert.equal(data.getCell(14).value, "Без движения");
  assert.equal(data.getCell(10).result, 15);
  assert.deepEqual([calculationQtyHeader, calculationCostHeader].map(label => cached(productCell(data, label))), [0, 0]);
  assert.equal(productCell(data, excessHeader).value, null, "idle stock without closing valuation has no excess");
  assertExcess(totalsGrid(sheet).grand.excess, notCalculated);

  report.rows = [{ ...product, averageCost: 150, closingCost: 200, turnoverCost: 0,
    daily: row.daily.map(day => ({ ...day, salesQty: 0, salesCost: 0 })) }];
  const priced = namedRow(standardSheet(await load(report)), product.name);
  assert.equal(priced.getCell(14).value, "Без движения", "quantity days retain their idle label");
  assertExcess(productCell(priced, excessHeader), 200);
});

test("standard XLSX keeps only products in the filter and one compact totals grid after them", async () => {
  const expected = [
    ["Астана", "Кофе", 150, 12000, 0, "0 из 1 (0%)", ["3,5", emptyAmount]],
    ["Астана", "Чай", 150, 0, 25, "1 из 1 (100%)", [emptyAmount, "0"]],
    ["Астана", storeSubtotal, 300, 12000, 25, "1 из 2 (50%)", ["3,5", "0"]],
    ["Павлодар", "Чай", 150, 4000, 0, "0 из 1 (0%)", [emptyAmount, "2,75"]],
    ["Павлодар", storeSubtotal, 150, 4000, 0, "0 из 1 (0%)", [emptyAmount, "2,75"]],
    [null, visibleSubtotal, 450, 16000, 25, "1 из 3 (33,33%)", ["3,5", "2,75"]]
  ] as const;
  const sheet = standardSheet(await load(filterFixture(), "turnover-end.xlsx"));
  const body = sheet.getRows(2, filterEnd(sheet) - 1)!;
  assert.deepEqual(body.map(candidate => candidate.getCell(3).value), ["Кофе", "Чай", null, "Чай"]);
  assert.deepEqual(body.map(candidate => candidate.getCell(1).value), ["Астана", "Астана", null, "Павлодар"]);
  assert.equal(body[2].hasValues, false, "the only separator is a genuinely blank row between shops");
  assert.ok(body.every(candidate => !candidate.hidden && candidate.outlineLevel === 0));

  const lastPublic = 22;
  assertBodyFilter(sheet, lastPublic, 5);
  const minimumWidths = [26, 28, 44, 13, 11, 11, 11, 11, 11, 24, 19, 19, 19, 19, 19];
  minimumWidths.forEach((width, index) => assert.ok(sheet.getColumn(index + 1).width! >= width, `column ${index + 1} did not shrink`));
  assert.ok(sheet.columns.slice(lastPublic).every(column => column.hidden), "ID and helper columns stay hidden");
  const ids = body.filter(candidate => candidate.hasValues).map(candidate => candidate.getCell(lastPublic + 1).value);
  assert.ok(ids.every(id => id != null && id !== ""));
  assert.equal(new Set(ids).size, 3, "the same tea SKU has different sortable IDs in the two stores");

  const { totals } = totalsGrid(sheet, ["кг", "шт"]);
  assert.deepEqual(totals.map(({ store, label }) => [store, label]), expected.map(columns => columns.slice(0, 2)));
  assert.deepEqual(totals.map(total => total.row.number), [13, 14, 15, 17, 18, 19]);
  assert.ok(!sheet.findRow(16)?.hasValues, "one blank line separates the two store totals groups");
  for (const [i, total] of totals.entries()) {
    const [, , stock, cost, excess, idle, quantities] = expected[i];
    assert.equal(total.row.getCell(lastPublic + 1).value, null, "a subtotal must never act as a product");
    assert.equal(total.idle.type, ExcelJS.ValueType.Formula);
    assert.equal(String(cached(total.idle)).replace(".", ","), idle);
    assert.deepEqual(total.quantities.map(cell => String(cached(cell)).replace(".", ",")), quantities);
    assert.equal(cached(total.stock), stock);
    assert.equal(cached(total.cost), cost);
    assert.equal(total.stock.numFmt, moneyFormat);
    assert.equal(total.cost.numFmt, moneyFormat);
    assertExcess(total.excess, excess);
  }
  assert.equal(sheetValues(sheet).includes(17001), false, "the grid sums displayed products, not a second server total");
});

test("standard XLSX averages daily scope stock independently of per-product excess", async () => {
  const report = filterFixture();
  const [coffee, , tea] = report.rows;
  tea.storeKey = coffee.storeKey;
  tea.storeName = coffee.storeName;
  coffee.averageCost = 120;
  tea.averageCost = 300;
  coffee.daily = coffee.daily.map((day, i) => ({ ...day, stockCost: i === 0 ? 120 : 0 }));
  tea.daily = tea.daily.map((day, i) => ({ ...day, stockCost: i === 1 ? 300 : 0 }));
  report.rows = [coffee, tea];
  const sheet = standardSheet(await load(report, "turnover-end-chronological.xlsx"));
  const { totals } = totalsGrid(sheet, ["кг", "шт"]);
  const combined = (120 * 0.5 + 300) / 1.5;
  assert.deepEqual(totals.map(({ label, stock, cost }) => [label, cached(stock), cached(cost)]), [
    ["Кофе", 120, 12000], ["Чай", 300, 4000], [storeSubtotal, combined, 16000], [visibleSubtotal, combined, 16000]
  ]);
  for (const total of totals) assertExcess(total.excess, 0);
});

test("standard XLSX distinguishes signed valued returns, partial amounts and uncertified idle stock", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = filterFixture(profile, true);
    report.idleStockCertified = false;
    const sheet = standardSheet(await load(report, `turnover-end-${profile === "sample" ? "network" : "uncertified"}.xlsx`));
    const { grand, totals } = totalsGrid(sheet, ["кг", "шт"]);
    assert.equal(totals.filter(total => total.label === storeSubtotal).length, profile === "sample" ? 0 : 2);
    assert.equal(cached(grand.idle), notCalculated);
    assert.deepEqual(grand.quantities.map(cell => cached(cell)), ["3,5", "1,75"]);
    assert.equal(cached(grand.stock), 750);
    assert.equal(cached(grand.cost), "Частично: 15\u00a0987,50\u00a0₸");
    assertExcess(grand.excess, "Частично: 225,00\u00a0₸");
    const returned = namedRow(sheet, "Возврат");
    assert.equal(cached(productCell(returned, calculationQtyHeader)), -1.25);
    assert.equal(cached(productCell(returned, calculationCostHeader)), -12.5);
    assertExcess(productCell(returned, excessHeader), 200);
  }
});

test("standard XLSX groups cached quantities without adding unit suffixes or displaying cost estimates", async () => {
  const report = filterFixture();
  const [coffee] = report.rows;
  const quantity = 52838.15, cost = 5278454.49;
  coffee.periodSales = { ...coffee.periodSales, quantity, cost, estimated: true };
  coffee.daily[0] = { ...coffee.daily[0], salesQty: quantity, salesCost: cost };
  report.rows = [coffee];
  const sheet = standardSheet(await load(report, "turnover-end-separators.xlsx"));
  const { grand } = totalsGrid(sheet, ["кг"]);
  assert.equal(cached(grand.cost), 5278454.49);
  assert.equal(cached(grand.quantities[0]), "52\u00a0838,15");
});

test("standard XLSX filter totals preserve the cached exact sum of unsafe money and a signed return", async () => {
  const report = filterFixture("summary", true);
  report.params.mode = "money";
  const [coffee, tea] = report.rows;
  const exactCost = "9007199254740993.9999";
  const exactQty = "1.5343423500000001";
  coffee.periodSales = { ...coffee.periodSales, quantity: Number(exactQty), cost: Number(exactCost),
    exact: { quantity: exactQty, cost: exactCost } };
  const openingCost = "1000000000000000.125";
  const averageCost = "250000000000125.03125";
  coffee.openingCost = Number(openingCost);
  coffee.averageCost = Number(averageCost);
  const closingCost = "19007199254740994.1249";
  coffee.closingCost = Number(closingCost);
  coffee.exact = { openingCost, averageCost, closingCost };
  coffee.daily[0] = { ...coffee.daily[0], stockCost: Number(openingCost), exact: { stockCost: openingCost } };
  tea.periodSales = { ...tea.periodSales, cost: -0.02 };
  report.rows = [coffee, tea, report.rows.at(-1)!];
  const sheet = standardSheet(await load(report, "turnover-end-exact.xlsx"));
  const { grand } = totalsGrid(sheet, ["кг", "шт"]);
  assert.match(String(cached(grand.cost)), /^Частично:\s*9007199254740993[,.]98\s*₸$/u);
  assert.equal(cached(grand.stock), notCalculated);
  assert.match(String(cached(grand.excess)), /^Частично:\s*10000000000000025[,.]13\s*₸$/u);
  assert.equal(productCell(namedRow(sheet, "Кофе"), calculationCostHeader).value, exactCost);
  assert.match(String(cached(grand.quantities[0])), /^1[,.]53$/u);
  assert.equal(cached(productCell(namedRow(sheet, "Чай"), calculationCostHeader)), -0.02);
  report.params.mode = "quantity";
  const quantity = standardSheet(await load(report));
  assert.equal(productCell(namedRow(quantity, "Кофе"), calculationQtyHeader).value, exactQty);
  const exactExcess = productCell(namedRow(quantity, "Кофе"), excessHeader);
  assert.equal(exactExcess.value, "10000000000000000.125");
  assert.equal(exactExcess.numFmt, moneyFormat);
});

test("standard XLSX rounds display to hundredths without changing source, calculated or summed values", async () => {
  for (const mode of ["quantity", "money"] as const) {
    const sheet = standardSheet(await load(fractionFixture(mode), `turnover-end-fractions-${mode}.xlsx`));
    const coffee = namedRow(sheet, "Кофе");
    if (mode === "quantity") {
      const salesQty = productCell(coffee, calculationQtyHeader);
      assert.equal(cached(salesQty), fractionalQuantity);
      assert.match(salesQty.numFmt, /0\.##(?!#)/u);
    }
    const salesCost = productCell(coffee, calculationCostHeader);
    assert.equal(cached(salesCost), fractionalCost);
    assert.match(salesCost.numFmt, /0\.00.*₸/u);
    const store = headerColumn(sheet, "Магазин"), item = headerColumn(sheet, "Номенклатура");
    const secondProduct = sheet.getRows(2, filterEnd(sheet) - 1)!.find(candidate =>
      candidate.getCell(store).value === "Павлодар" && candidate.getCell(item).value === "Чай");
    assert.ok(secondProduct);
    assert.equal(productCell(secondProduct, "28.09.").value, halfCent);
    const { grand } = totalsGrid(sheet, ["кг", "шт"]);
    assert.equal(cached(grand.cost), 16000.12678);
    const averageStock = 450.032945; // Daily sums: 300.13178, 450, 600; endpoints count half.
    assert.equal(cached(grand.stock), averageStock);
    assertExcess(grand.excess, 25);
    assert.deepEqual(grand.quantities.map(cell => cached(cell)), ["1,53", "2"]);
  }
});

test("standard totals reserve room for large values revealed after filtering even when cached totals cancel", async () => {
  const sheet = standardSheet(await load(wideTotalsFixture(), "turnover-end-wide.xlsx"));
  const { totals, grand } = totalsGrid(sheet, ["упаковок", "комплектов"]);
  assert.deepEqual(totals.map(total => total.label), ["Кофе", storeSubtotal, visibleSubtotal]);
  assert.equal(grand.row.number, 15, "the stationary grid does not need padding rows");
  assert.deepEqual(grand.quantities.map(cell => cached(cell)), ["0", "0"]);
  assert.equal(cached(grand.cost), 0);
  assert.equal(cached(grand.stock), 600);
  assertExcess(grand.excess, 400);
  assert.deepEqual(sheet.getRows(2, 4)!.map(product => cached(productCell(product, calculationCostHeader))),
    [wideCosts[0], -wideCosts[0], wideCosts[1], -wideCosts[1]]);
});

test("standard XLSX reports uncertified idle stock as unknown, not zero", async () => {
  const report = fixture("quantity");
  report.params.profile = "sample";
  report.idleStockCertified = false;
  const [main] = (await load(report)).worksheets;
  assert.equal(cached(totalsGrid(main).grand.idle), "Не рассчитано");
});

test("derived averages remain numeric at workbook precision without changing exact source amounts", async () => {
  const report = fixture("quantity");
  const average = "13.33333333333333333333333333333333333333333333333333333333333333";
  const item: TurnoverRow = { ...row, averageQty: Number(average), exact: { averageQty: average },
    daily: [0, 10, 20].map((quantity, i) => ({ ...row.daily[i]!, quantity })),
    turnoverQty: 0.9, turnoverQtyDays: 3 / 0.9 };
  report.rows = [item];
  report.params.profile = "sample";
  const [main] = (await load(report)).worksheets;
  const product = namedRow(main, item.name);
  assert.equal(product.getCell("J").type, ExcelJS.ValueType.Formula);
  assert.equal(product.getCell("J").result, 13.3333333333333);
  assert.match(product.getCell("K").formula!, new RegExp(`M${product.number}/J${product.number}`));
  report.params.profile = "full";
  const analytical = (await load(report)).getWorksheet("Оборачиваемость")!;
  const meanColumn = (analytical.getRow(4).values as ExcelJS.CellValue[]).indexOf("Средний остаток");
  assert.ok(meanColumn > 0);
  assert.equal(analytical.getRow(5).getCell(meanColumn).type, ExcelJS.ValueType.Number);
  assert.equal(analytical.getRow(5).getCell(meanColumn).value, 13.3333333333333);
});

test("the standard grid sums displayed products in either mode instead of server aggregates", async () => {
  for (const profile of ["sample", "summary"] as const) for (const mode of ["quantity", "money", "both"] as const) {
    const report = fixture(mode);
    Object.assign(report.params, { profile, sort: "name" });
    report.totals.overall = {
      ...report.totals.overall, openingQty: 20, closingQty: 40, averageQty: 40,
      openingCost: 200, closingCost: 500, averageCost: 400,
      periodSales: { ...sales, quantity: 100, cost: 1250, revenue: 1777 },
      turnoverQty: 2.5, turnoverQtyDays: 1.2, turnoverCost: 3.125, turnoverCostDays: 0.96,
      daily: row.daily.map((day, index) => ({
        ...day, quantity: [20, 50, 40][index], stockCost: [200, 450, 500][index]
      }))
    };
    report.summary.rowCount = 999;
    const workbook = await load(report);
    const sheet = standardSheet(workbook);
    assert.equal(cached(productCell(namedRow(sheet, "=1+1"), mode === "money" ? calculationCostHeader : calculationQtyHeader)),
      mode === "money" ? 120 : 12);
    const { grand } = totalsGrid(sheet);
    assert.equal(cached(grand.quantities[0]), "12");
    assert.equal(cached(grand.stock), 150);
    assert.equal(cached(grand.cost), 120);
    assertExcess(grand.excess, 80);
    for (const excluded of [1250, 1777]) {
      assert.ok(!sheetValues(sheet).includes(excluded), "neither a server aggregate nor retail revenue replaces displayed cost");
    }
  }
});

test("standard totals keep displayed mixed units separate and preserve signed and known zero amounts", async () => {
  for (const profile of ["sample", "summary"] as const) for (const mode of ["quantity", "both"] as const) {
    const report = fixture(mode);
    Object.assign(report.params, { profile, sort: "name", includeIncomplete: true });
    const litreKey = "fd33bbe6-8cd3-11e8-840d-3085a9455e10";
    const litreLabel = `л [${litreKey}]`;
    report.rows = [
      { ...row, unit: litreLabel, periodSales: { ...sales, quantity: 0, cost: 0 } },
      { ...row, key: "return", sku: "returned", name: "Возврат", unit: "шт",
        periodSales: { ...sales, quantity: -3, cost: -30 } }
    ];
    const workbook = await load(report);
    const sheet = standardSheet(workbook);
    const { grand } = totalsGrid(sheet, ["л", "шт"]);
    assert.equal(productCell(namedRow(sheet, row.name), "Ед. учёта").value, "л");
    assert.ok(!sheetValues(sheet).some(value => typeof value === "string" && value.includes(litreKey)));
    assert.deepEqual(grand.quantities.map(cell => cached(cell)), ["0", "-3"]);
    assert.equal(cached(grand.cost), -30);
    assertExcess(grand.excess, 400);

    report.rows.push({ ...row, key: "unknown", name: "Неизвестное количество", unit: "шт",
      periodSales: { ...sales, quantity: null } });
    const partial = totalsGrid(standardSheet(await load(report)), ["л", "шт"]).grand;
    assert.deepEqual(partial.quantities.map(cell => cached(cell)), ["0", "Частично: -3"]);
  }
});

test("output errors still reject standard and analytical downloads", async () => {
  for (const profile of ["sample", "summary", "full"] as const) {
    const report = fixture("both");
    Object.assign(report.params, { profile, sort: "name" });
    const output = new Writable({
      write(_chunk, _encoding, callback) { callback(new Error("Excel download failed")); }
    });
    await assert.rejects(writeTurnoverWorkbook(report, output), /Excel download failed/);
    assert.equal(output.destroyed, true);
  }
});

test("turnover XLSX preserves numeric cost basis, leading-zero identity and safe text cells", async () => {
  const workbook = await load(fixture("both"));
  const sheet = workbook.getWorksheet("Оборачиваемость")!;
  assert.equal(sheet.getCell("G5").type, ExcelJS.ValueType.String);
  assert.equal(sheet.getCell("G5").value, "=1+1");
  assert.equal(sheet.getCell("F5").value, "001");
  assert.equal(sheet.getCell("H5").value, "000123");
  assert.equal(sheet.getCell("L5").value, 15);
  assert.equal(sheet.getCell("T5").value, 120);
  assert.equal(sheet.getCell("X5").value, 180);
  assert.equal(sheet.getCell("V5").value, 0.8);
  assert.equal(sheet.getCell("W5").value, 3.75);
  assert.ok(sheet.autoFilter);
  const daily = workbook.getWorksheet("Ежедневные остатки")!;
  assert.equal(daily.getCell("G5").value, 0.5);
  assert.equal(daily.getCell("H5").value, 10);
  assert.equal(daily.getCell("I5").value, 100);
});

test("summary workbook contains only the main table and parameters without barcodes or cost columns", async () => {
  const report = fixture("quantity");
  report.params.profile = "summary";
  report.rows[0].barcodes = ["000123"];
  report.rows[0].daily = [];
  report.daily = [];
  const workbook = await load(report);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["Оборачиваемость", "Параметры и методика"]);
  const main = workbook.getWorksheet("Оборачиваемость")!;
  const headers = main.getRow(4).values as unknown[];
  assert.equal(headers.includes("Штрихкоды"), false);
  const opening = headers.indexOf("Начальный остаток");
  assert.ok(opening > 0);
  assert.equal(main.getRow(5).getCell(opening).value, 10);
  const parameters = workbook.getWorksheet("Параметры и методика")!;
  const values: unknown[] = [];
  parameters.eachRow((row) => row.eachCell((cell) => values.push(cell.value)));
  assert.ok(values.some((value) => typeof value === "string" && value.startsWith("Краткий: основной лист")));
});

test("standard workbook preserves compact headers, guarded half dates and static excess stock", async () => {
  for (const mode of ["quantity", "money", "both", undefined] as const) {
    const report = fixture(mode);
    report.params.profile = "sample";
    const main = standardSheet(await load(report));
    const money = mode === "money";
    const lastPublic = money ? 14 : 21;
    assert.deepEqual((main.getRow(1).values as ExcelJS.CellValue[]).slice(1, lastPublic + 1),
      ["Группа", "Номенклатура", "Ед. учёта", "28.09.", "28.09. / 2", "29.09.", "30.09. / 2", "30.09.",
        money ? "Сумма остатков за период, ₸" : "Сумма остатков за период",
        money ? "Средний товарный запас, ₸" : "Средний товарный запас",
        "Коэффициент оборачиваемости", "Дней в периоде", money ? calculationCostHeader : calculationQtyHeader, "Дни оборота",
        ...(money ? [] : [stockCostHeader, calculationCostHeader, excessHeader, "Розничная выручка, ₸", purchaseQtyHeader, purchaseCostHeader, profitabilityHeader])]);
    const product = namedRow(main, row.name);
    const n = product.number;
    assert.equal(n, 2, "the product follows the original column headings directly");
    assert.equal(product.getCell("C").value, "л");
    assert.equal(product.getCell("B").value, "=1+1");
    assert.equal(product.getCell("B").type, ExcelJS.ValueType.String);
    assert.equal(product.getCell("D").value, money ? 100 : 10);
    assert.deepEqual(product.getCell("E").value, { formula: `IF(ISNUMBER(D${n}),D${n}/2,"")`, result: money ? 50 : 5 });
    assert.deepEqual(product.getCell("G").value, { formula: `IF(ISNUMBER(H${n}),H${n}/2,"")`, result: money ? 100 : 10 });
    assert.equal(product.getCell("I").result, money ? 300 : 30);
    assert.equal(product.getCell("J").result, money ? 150 : 15);
    assert.equal(product.getCell("K").result, 0.8);
    assert.equal(product.getCell("L").value, 3);
    assert.equal(cached(product.getCell("M")), money ? 120 : 12);
    assert.equal(product.getCell("N").result, 3.75);
    if (!money) {
      assert.equal(cached(product.getCell("O")), 150);
      assert.equal(cached(product.getCell("P")), 120);
      const excess = product.getCell("Q");
      assert.equal(excess.type, ExcelJS.ValueType.Number, "product excess is static, not an Excel formula");
      assertExcess(excess, 80);
      assert.equal(main.getCell("Q1").note, "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0");
    }
    assert.equal(main.pageSetup.orientation, "landscape");
    assert.equal(main.pageSetup.paperSize, 9);
    assert.equal(main.views[0]?.state, "frozen");
    assert.equal(main.views[0]?.ySplit, 1);
    assert.equal(main.getColumn(4).hidden, true);
    assertBodyFilter(main, lastPublic, n);
  }
});

test("sample exports keep product labels independent of shops and summarize quantities by unit", async () => {
  const report = fixture("money");
  report.params.profile = "sample";
  report.params.includeIncomplete = true;
  report.params.store = [];
  report.rows.push({
    ...row, key: "other:item", sku: "other", name: "Другой товар", storeKey: "second", storeName: "Второй магазин",
    unit: "шт", daily: row.daily.map((day) => ({ ...day, unit: "шт" }))
  });
  const unitTotal = report.totals.overall;
  report.totals.byUnit = [{ ...unitTotal, unitKey: "litre" }, { ...unitTotal, unit: "шт", unitKey: "piece" }];
  report.totals.overall = { ...unitTotal, unit: null, openingQty: null, closingQty: null, averageQty: null,
    turnoverQty: null, turnoverQtyDays: null, stockDays: null, excessQty: null, deficitQty: null,
    recommendedOrderQty: null, openOrderQty: null, openingCost: 200, closingCost: 400, averageCost: 300,
    periodSales: { quantity: null, cost: 240, revenue: 360, averageDailyQty: null, averageDailyCost: 120 },
    daily: row.daily.map(d => ({ ...d, quantity: null, stockCost: d.stockCost! * 2 })) };
  const workbook = await load(report);
  const main = standardSheet(workbook);
  assert.ok(namedRow(main, row.name).number < namedRow(main, "Другой товар").number);
  const { grand } = totalsGrid(main, ["л", "шт"]);
  assert.deepEqual(grand.quantities.map(cell => cached(cell)), ["12", "12"]);
  assert.equal(cached(grand.cost), 240);
});

test("money-only export preserves unknown costs and the exact applied filter and category norms", async () => {
  const report = fixture("money");
  report.params.includeIncomplete = true;
  report.rows[0].averageCost = null;
  report.totals.overall.averageCost = null;
  report.totals.overall.turnoverCost = null;
  report.totals.overall.turnoverCostDays = null;
  const workbook = await load(report);
  const main = workbook.getWorksheet("Оборачиваемость")!;
  assert.equal(main.getCell("L5").value, "n/a");
  assert.equal(main.getCell("M5").value, 120);
  assert.equal(main.getCell("Q5").value, 180);
  const parameters = workbook.getWorksheet("Параметры и методика")!;
  const values: unknown[] = [];
  parameters.eachRow((r) => r.eachCell((cell) => values.push(cell.value)));
  assert.ok(values.includes("Магазин [store]"));
  assert.ok(values.includes("Пиво [beer]"));
  const categoryNorms: unknown[] = [];
  parameters.eachRow((r) => {
    const key = r.getCell(1).value;
    if (typeof key === "string" && key.includes("[beer]") && key.endsWith("/ targetDays")) categoryNorms.push(r.getCell(2).value);
  });
  assert.deepEqual(categoryNorms, [14]);
  for (const sheet of workbook.worksheets) sheet.eachRow((r) => r.eachCell((cell) => {
    assert.notEqual(cell.type, ExcelJS.ValueType.Error);
  }));
});

test("analytical workbook records every selected category and treats an empty selection as all categories", async () => {
  for (const [category, expected] of [
    [["beer", "cider"], "Пиво [beer]; Сидр [cider]"],
    [[], "Все категории"]
  ] as [string[], string][]) {
    const report = fixture("money");
    report.params.category = category;
    report.options.categories.push({ key: "cider", name: "Сидр" });
    const workbook = await load(report);
    const parameters = workbook.getWorksheet("Параметры и методика")!;
    const values: unknown[] = [];
    parameters.eachRow((row) => {
      if (row.getCell(1).value === "Категория") values.push(row.getCell(2).value);
    });
    assert.deepEqual(values, [expected]);
  }
});

test("broad report export retains aggregate daily history when individual audits load on demand", async () => {
  const report = fixture("both");
  report.rows[0].daily = [];
  const workbook = await load(report);
  const daily = workbook.getWorksheet("Ежедневные остатки")!;
  assert.equal(daily.getCell("D5").value, null, "an optional missing SKU is blank, not unavailable financial data");
  assert.equal(daily.getCell("G5").value, 0.5);
  assert.equal(daily.getCell("H5").value, 10);
  assert.equal(daily.getCell("I5").value, 100);
  assert.equal(daily.getCell("H7").value, 20);
});

test("turnover coefficients classify raw boundaries without colouring missing or nonfinite values", () => {
  for (const [value, expected] of [[-1, null], [0, "red"], [0.999, "red"], [1, "red"], [1.999, "red"], [2, "orange"], [2.999, "orange"], [3, "green"], [3.01, "green"], [null, null], [NaN, null], [Infinity, null]] as const) {
    assert.equal(turnoverCoefficientBand(value), expected);
  }
});

test("every analytical workbook mode ends its main table with server totals outside the filter", async () => {
  for (const profile of ["summary", "full"] as const) for (const mode of ["quantity", "money", "both"] as const) {
    const report = fixture(mode);
    report.params.profile = profile;
    const workbook = await load(report);
    const main = workbook.worksheets[0];
    const footer = main.lastRow!;
    assert.equal(footer.getCell(7).value, "ИТОГО");
    assert.equal(main.autoFilter, `A4:${main.getColumn(main.columnCount).letter}${footer.number - 1}`);
  }
});

test("the standard filter and totals include a real product named ИТОГО", async () => {
  const report = fixture("quantity");
  report.params.profile = "sample";
  report.rows = [
    { ...row, name: "ИТОГО", key: "one", sku: "one", averageQty: 10, periodSales: { ...sales, quantity: 10 }, turnoverQty: 1 },
    { ...row, name: "Other", key: "two", sku: "two", averageQty: 30, periodSales: { ...sales, quantity: 90 }, turnoverQty: 3 }
  ];
  const main = standardSheet(await load(report));
  const product = namedRow(main, "ИТОГО");
  assert.equal(cached(productCell(product, calculationQtyHeader)), 10);
  assert.equal(cached(totalsGrid(main).grand.quantities[0]), "100");
});

test("coefficient bands cover ordinary coefficients without coloring turnover days or excess stock", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = fixture("both");
    report.params.profile = profile;
    report.params.includeIncomplete = true;
    const values = [-1, 0, 0.999, 1, 1.999, 2, 2.999, 3, 3.01, null, NaN, Infinity];
    report.rows = values.map((value, i) => ({
      ...row, key: `row${i}`, sku: `sku${i}`, name: `Item ${i}`, turnoverQty: value, turnoverCost: value,
      ...(i >= 5 ? { rootGroupKey: "other", rootGroupName: "Чай" } : {}),
      periodSales: { ...sales, quantity: value === null ? null : value * 15, cost: value === null ? null : value * 150 }
    }));
    report.totals.overall.turnoverQty = 2.5;
    report.totals.overall.turnoverCost = 2.5;
    report.totals.overall.periodSales = { ...sales, quantity: 37.5, cost: 375 };
    const bytes = await workbookBytes(report, profile === "sample" ? "turnover-end-coefficient-colors.xlsx" : undefined);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const main = workbook.worksheets[0];
    const columns = profile === "sample" ? [[11, 14]] : [[14, 15], [21, 22]];
    const products = profile === "sample" ? values.map((_, i) => namedRow(main, `Item ${i}`)) : values.map((_, i) => main.getRow(5 + i));
    const first = products[0].number;
    const colors = [undefined, "FFFEE2E2", "FFFEE2E2", "FFFEE2E2", "FFFEE2E2", "FFFFEDD5", "FFFFEDD5", "FFDCFCE7", "FFDCFCE7"];
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file(`xl/worksheets/sheet${main.id}.xml`)!.async("string");
    if (profile === "sample") assert.match(String(main.getCell("K1").note), /Плохо .* Средне .* Хорошо/);
    if (profile === "sample") {
      const excessColumn = headerColumn(main, excessHeader);
      const excessLetter = main.getColumn(excessColumn).letter;
      const excessCells = [...products.map(product => product.getCell(excessColumn)), ...totalsGrid(main).totals.map(total => total.excess)];
      for (const cell of excessCells) assert.equal((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb, undefined);
      assert.doesNotMatch(xml, new RegExp(`sqref="[^"]*\\b${excessLetter}\\d+`), "no conditional formatting on excess");
    }
    for (const [coefficient, days] of columns) {
      for (let i = 0; i < values.length; i++) {
        const cell = products[i].getCell(coefficient);
        assert.equal((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb, colors[i]);
        assert.equal((products[i].getCell(days).fill as ExcelJS.FillPattern)?.fgColor?.argb, undefined);
      }
      const letter = main.getColumn(coefficient).letter;
      if (profile === "sample") {
        assert.match(xml, new RegExp(`sqref="${letter}${first}:${letter}${products.at(-1)!.number}"`));
        for (const total of totalsGrid(main).totals) {
          assert.equal(total.row.getCell(coefficient).value, null, "subtotal rows must not manufacture a coefficient");
        }
      } else {
        const footer = main.lastRow!;
        assert.equal((footer.getCell(coefficient).fill as ExcelJS.FillPattern).fgColor?.argb, "FFFFEDD5");
        assert.match(xml, new RegExp(`sqref="${letter}${first}:${letter}${footer.number}"`));
      }
    }
    assert.match(xml, /AND\(ISNUMBER\(([A-Z]+\d+)\),\1&gt;=0,\1&lt;2\)/);
    assert.match(xml, /AND\(ISNUMBER\(([A-Z]+\d+)\),\1&gt;=2,\1&lt;3\)/);
    assert.match(xml, /AND\(ISNUMBER\(([A-Z]+\d+)\),\1&gt;=3\)/);
    assert.match(xml, /IFERROR\(OR\(NOT\(ISNUMBER\(([A-Z]+\d+)\)\),\1&lt;0\),TRUE\)/);
    const styles = await zip.file("xl/styles.xml")!.async("string");
    const differentialStyles = styles.match(/<dxfs\b[^>]*>(.*?)<\/dxfs>/)?.[1] ?? "";
    for (const color of ["FFFEE2E2", "FFFFEDD5", "FFDCFCE7", "FFFFFFFF"]) {
      assert.match(differentialStyles, new RegExp(`<bgColor rgb="${color}"`));
    }
  }
});

test("analytical day footer exposes distinct opening closing average and sales in every mode", async () => {
  for (const mode of ["quantity", "money", "both"] as const) {
    const report = fixture(mode);
    report.params.groupBy = "day";
    const main = (await load(report)).getWorksheet("Оборачиваемость")!;
    const footer = main.lastRow!;
    assert.equal(footer.getCell(1).value, "ИТОГО");
    assert.equal(footer.getCell(2).value, "л");
    assert.equal(footer.getCell(3).value, null);
    const headers = main.getRow(4);
    const column = (label: string) => {
      let found = 0;
      headers.eachCell((cell, index) => { if (cell.value === label) found = index; });
      assert.ok(found > 0, `missing period metric: ${label}`);
      return found;
    };
    for (const [label, expected] of [
      ...(mode !== "money" ? [["Остаток, единица строки", 20], ["Начальный остаток периода", 10], ["Средний остаток периода", 15], ["Нетто продажи, единица строки", 12]] as const : []),
      ...(mode !== "quantity" ? [["Стоимость остатка, ₸", 200], ["Стоимость начального остатка периода, ₸", 100], ["Средняя стоимость запаса периода, ₸", 150], ["Себестоимость продаж, ₸", 120]] as const : [])
    ]) {
      const index = column(label);
      assert.equal(footer.getCell(index).value, expected);
      if (label.includes("периода")) assert.equal(main.getRow(5).getCell(index).value, null);
    }
  }
});

test("analytical splitting keeps one footer on the last part including an exactly full part", async () => {
  for (const count of [10000, 10001]) {
    const report = fixture("quantity");
    report.params.profile = "summary";
    report.rows = Array<TurnoverRow>(count).fill(row);
    const workbook = await load(report);
    const mains = workbook.worksheets.filter(s => s.name.startsWith("Оборачиваемость"));
    assert.equal(mains.length, count === 10000 ? 1 : 2);
    let footers = 0;
    for (const main of mains) main.eachRow(r => { if (r.getCell(7).value === "ИТОГО") footers++; });
    assert.equal(footers, 1);
    assert.equal(mains.at(-1)!.lastRow!.getCell(7).value, "ИТОГО");
  }
});

test("a stalled Excel download stops consuming the full assortment and disconnect cancels it", async () => {
  const report = fixture("quantity");
  let consumed = 0;
  report.rows = Array.from({ length: 30_000 }, (_, index) => ({
    ...row, key: String(index), windows: [], daily: [],
    get name() { consumed++; return `SKU ${index}`; }
  }));
  let started!: () => void;
  const firstChunk = new Promise<void>(resolve => { started = resolve; });
  let release: (() => void) | undefined;
  const stalled = new Writable({
    highWaterMark: 1,
    write(_chunk, _encoding, callback) { release = callback; started(); }
  });
  const generation = writeTurnoverWorkbook(report, stalled);
  // The rejection is observed immediately as well as asserted after disconnect.
  generation.catch(() => undefined);
  try {
    await firstChunk;
    for (let turn = 0; turn < 200; turn++) await setImmediate();
    assert.ok(consumed < report.rows.length, `Consumed all ${consumed} rows while the client was stalled`);
  } finally {
    stalled.destroy();
    release?.();
    await assert.rejects(generation, /closed|abort/i);
  }
});

test("standard network and store downloads stop reading products on backpressure and reject a disconnect", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = fixture("both");
    Object.assign(report.params, { profile, sort: "name" });
    let consumed = 0;
    report.rows = Array.from({ length: 30_000 }, (_, index) => ({
      ...row, key: String(index), windows: [],
      get name() { consumed++; return `SKU ${index}`; }
    }));
    let started!: () => void;
    const firstChunk = new Promise<void>(resolve => { started = resolve; });
    let release: (() => void) | undefined;
    const stalled = new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, callback) { release = callback; started(); }
    });
    const generation = writeTurnoverWorkbook(report, stalled);
    generation.catch(() => undefined);
    try {
      await firstChunk;
      for (let turn = 0; turn < 200; turn++) await setImmediate();
      assert.ok(consumed < report.rows.length, `${profile} consumed ${consumed} products while output was stalled`);
    } finally {
      stalled.destroy();
      release?.();
      await assert.rejects(generation, /closed|abort/i);
    }
  }
});

test("standard store totals include only exported products and honor incomplete opt-in", async () => {
  const report = fixture("quantity");
  Object.assign(report.params, { profile: "summary", sort: "name" });
  report.rows.push({ ...row, key: "missing", name: "Без коэффициента", turnoverQtyDays: null });
  const workbook = await load(report);
  const main = standardSheet(workbook);
  assert.equal(sheetValues(main).includes("Без коэффициента"), false);
  assert.equal(cached(totalsGrid(main).grand.quantities[0]), "12");
  report.params.includeIncomplete = true;
  const complete = standardSheet(await load(report));
  assert.equal(namedRow(complete, "Без коэффициента").getCell(15).result, "n/a");
  assert.equal(cached(totalsGrid(complete).grand.quantities[0]), "24");
});

test("every default workbook profile filters raw incomplete DTO rows and withholds stale population totals without optional identity rejection", async () => {
  for (const profile of ["sample", "summary", "full"] as const) for (const mode of ["quantity", "money", "both"] as const) {
    const report = fixture(mode);
    report.params.profile = profile;
    report.rows = [
      { ...row, name: "Complete without optional identity", sku: null, article: null, barcodes: [], nextDeliveryDate: null,
        daily: row.daily.map(day => ({ ...day, salesQty: day.salesQty === 2 ? -2 : day.salesQty })) },
      { ...row, key: "incomplete", name: "Hidden incomplete source", openingQty: null, openingCost: null },
      { ...row, key: "nonfinite", name: "Hidden nonfinite source", turnoverQty: Infinity, turnoverCostDays: NaN }
    ];
    report.warnings = ["Original source warning retained"];
    const workbook = await load(report);
    for (const sheet of workbook.worksheets) {
      const values = sheetValues(sheet);
      assert.equal(values.includes("Hidden incomplete source"), false);
      assert.equal(values.includes("Hidden nonfinite source"), false);
      assert.equal(values.includes("n/a"), false, `${profile}/${mode}/${sheet.name} must not leak unavailable cells`);
    }
    const main = profile === "sample" ? workbook.worksheets[0] : workbook.getWorksheet("Оборачиваемость")!;
    if (profile === "sample") {
      assert.equal(cached(totalsGrid(main).grand.quantities[0]), "12", "only the exported product contributes");
    } else {
      const values = sheetValues(workbook.getWorksheet("Параметры и методика")!);
      assert.ok(values.includes("Original source warning retained"));
      assert.ok(values.includes(2), "excluded population count remains in the analytical parameters");
    }
    assert.ok(sheetValues(main).includes("Complete without optional identity"));
    if (profile !== "sample") {
      const headers = main.getRow(4).values as unknown[];
      for (const label of ["SKU (ключ 1С)", "Артикул"]) assert.equal(main.getRow(5).getCell(headers.indexOf(label)).value, null);
      const delivery = headers.indexOf("Ближайшая ожидаемая поставка");
      assert.equal(main.getRow(5).getCell(delivery).value, null);
    }
    report.params.includeIncomplete = true;
    const original = await load(report);
    const originalMain = profile === "sample" ? original.worksheets[0] : original.getWorksheet("Оборачиваемость")!;
    assert.ok(sheetValues(originalMain).includes("Hidden incomplete source"));
    assert.ok(sheetValues(originalMain).includes("Hidden nonfinite source"));
  }
});

test("analytical projected totals keep server values while standard totals use only products, without inventing zero", async () => {
  for (const profile of ["sample", "summary", "full"] as const) {
    const report = fixture("both");
    report.params.profile = profile;
    report.excludedIncompleteRows = 4;
    report.totals.overall.periodSales = { ...sales, quantity: 99, cost: 990 };
    const book = await load(report);
    const main = profile === "sample" ? book.worksheets[0] : book.getWorksheet("Оборачиваемость")!;
    const salesColumn = profile === "summary" ? 12 : 13;
    if (profile === "sample") assert.equal(cached(totalsGrid(main).grand.quantities[0]), "12");
    else assert.equal(main.lastRow!.getCell(salesColumn).value, 99);
    report.rows = [{ ...row, turnoverQtyDays: null, turnoverCostDays: null }];
    const empty = await load(report);
    const emptyMain = profile === "sample" ? empty.worksheets[0] : empty.getWorksheet("Оборачиваемость")!;
    if (profile === "sample") {
      const { grand } = totalsGrid(emptyMain, []);
      assert.equal(cached(grand.idle), "Нет позиций");
      assert.deepEqual([grand.stock, grand.cost, grand.excess].map(cell => cached(cell)), [emptyAmount, emptyAmount, emptyAmount]);
    }
    else assert.equal(emptyMain.lastRow!.getCell(salesColumn).value, null);
    for (const sheet of empty.worksheets) assert.equal(sheetValues(sheet).includes("n/a"), false);
  }
});

test("default aggregate incompatibility leaves unavailable numeric cells blank rather than a zero or marker", async () => {
  for (const profile of ["sample", "summary", "full"] as const) {
    const report = fixture("quantity");
    report.params.profile = profile;
    report.totals.byUnit = [{ ...report.totals.overall, unit: "л", unitKey: "litre" }];
    report.totals.overall = { ...report.totals.overall, unit: null, openingQty: null, closingQty: null,
      averageQty: null, turnoverQty: null, turnoverQtyDays: null,
      periodSales: { ...sales, quantity: null, averageDailyQty: null }, daily: [] };
    const book = await load(report);
    for (const sheet of book.worksheets) assert.equal(sheetValues(sheet).includes("n/a"), false);
    const main = profile === "sample" ? book.worksheets[0] : book.getWorksheet("Оборачиваемость")!;
    const salesColumn = profile === "summary" ? 12 : 13;
    if (profile === "sample") {
      const { grand } = totalsGrid(standardSheet(book));
      assert.equal(cached(grand.quantities[0]), "12");
      assert.equal(cached(grand.cost), 120);
    } else {
      assert.equal(main.lastRow!.getCell(salesColumn).value, null);
      assert.equal(main.getRow(main.lastRow!.number - 1).getCell(salesColumn).value, 12);
    }
  }
});

test("opt-in sample formulas retain original unavailable guards and cached financial results", async () => {
  const report = fixture("both");
  report.params.profile = "sample";
  report.params.includeIncomplete = true;
  report.rows.push({ ...row, key: "unknown", name: "Unavailable financial row", averageQty: null, averageCost: null,
    periodSales: { quantity: null, cost: null, revenue: null, averageDailyQty: null, averageDailyCost: null },
    turnoverQty: null, turnoverQtyDays: null, turnoverCost: null, turnoverCostDays: null,
    daily: row.daily.map(day => ({ ...day, quantity: null, stockCost: null, salesQty: null, salesCost: null })) });
  const sheet = standardSheet(await load(report, "turnover-end-unavailable-formulas.xlsx"));
  const unknown = namedRow(sheet, "Unavailable financial row");
  assert.equal(unknown.getCell(4).value, null);
  assert.equal(unknown.getCell(5).result ?? "", "", "a blank endpoint is not a numeric half-zero");
  assert.match(unknown.getCell(5).formula!, new RegExp(`ISNUMBER\\(D${unknown.number}\\)`));
  for (const col of [9, 10, 11, 13, 14]) assert.equal(cached(unknown.getCell(col)), "n/a");
  assert.equal(cached(productCell(unknown, calculationCostHeader)), "n/a");
  const ordinary = namedRow(sheet, row.name);
  const n = ordinary.number;
  assert.match(ordinary.getCell(11).formula!, new RegExp(`ISNUMBER\\(M${n}\\),ISNUMBER\\(J${n}\\),M${n}>=0,J${n}>0`));
  assert.match(ordinary.getCell(14).formula!, new RegExp(`ISNUMBER\\(K${n}\\),K${n}>0`));
  assert.equal(ordinary.getCell(11).result, 0.8);
  assert.equal(ordinary.getCell(14).result, 3.75);
});

test("standard products keep quantity and cost on the same row without renaming homonyms", async () => {
  const report = fixture("both");
  Object.assign(report.params, { profile: "summary", sort: "name" });
  report.rows = [
    { ...row, key: "s1:a", storeKey: "s1", storeName: "Одинаковый магазин", name: "=Один товар",
      rootGroupKey: "g1", rootGroupName: "Пиво", periodSales: { ...sales, quantity: 11, cost: 110 },
      turnoverQty: 11 / 15, turnoverCost: 110 / 150, turnoverQtyDays: 45 / 11, turnoverCostDays: 450 / 110 },
    { ...row, key: "s1:b", storeKey: "s1", storeName: "Одинаковый магазин", name: "=Один товар",
      rootGroupKey: "g2", rootGroupName: "Пиво", periodSales: { ...sales, quantity: 22, cost: 220 },
      turnoverQty: 22 / 15, turnoverCost: 220 / 150, turnoverQtyDays: 45 / 22, turnoverCostDays: 450 / 220 },
    { ...row, key: "s2:a", storeKey: "s2", storeName: "Одинаковый магазин", name: "=Один товар",
      rootGroupKey: "g1", rootGroupName: "Пиво", periodSales: { ...sales, quantity: 33, cost: 330 },
      turnoverQty: 33 / 15, turnoverCost: 330 / 150, turnoverQtyDays: 45 / 33, turnoverCostDays: 450 / 330 }
  ];
  report.totals.byStore = [
    { storeKey: "s2", byUnit: [], total: { ...report.totals.overall, periodSales: { ...sales, quantity: 44, cost: 440 },
      turnoverQty: 44 / 15, turnoverCost: 440 / 150, turnoverQtyDays: 45 / 44, turnoverCostDays: 450 / 440 } },
    { storeKey: "s1", byUnit: [], total: { ...report.totals.overall, periodSales: { ...sales, quantity: 33, cost: 330 },
      turnoverQty: 33 / 15, turnoverCost: 330 / 150, turnoverQtyDays: 45 / 33, turnoverCostDays: 450 / 330 } }
  ];
  const sheet = standardSheet(await load(report, "turnover-end-homonyms.xlsx"));
  const dataRows: number[] = [];
  sheet.eachRow(r => { if (r.getCell(3).value === "=Один товар") dataRows.push(r.number); });
  assert.equal(dataRows.length, 3);
  assert.ok(dataRows.every(number => number <= filterEnd(sheet)));
  for (const [index, number] of dataRows.entries()) {
    const quantity = [11, 22, 33][index], product = sheet.getRow(number);
    assert.equal(product.getCell(3).type, ExcelJS.ValueType.String);
    assert.deepEqual((product.values as ExcelJS.CellValue[]).slice(1, 5),
      ["Одинаковый магазин", "Пиво", "=Один товар", "л"]);
    assert.equal(cached(productCell(product, calculationCostHeader)), quantity * 10);
    assert.deepEqual([10, 12, 14, 15].map(col => cached(product.getCell(col))),
      [30, quantity / 15, quantity, 45 / quantity]);
  }
  const { totals, grand } = totalsGrid(sheet);
  const categories = totals.filter(total => total.label === "Пиво");
  assert.deepEqual(categories.map(total => cached(total.quantities[0])), ["11", "22", "33"],
    "same-named categories are scoped by their keys, not display text");
  const stores = totals.filter(total => total.label === storeSubtotal);
  assert.deepEqual(stores.map(total => [total.store, cached(total.quantities[0])]),
    [["Одинаковый магазин", "33"], ["Одинаковый магазин", "33"]],
    "same-named stores stay distinct and contribute only displayed products");
  assert.deepEqual(categories.map(total => cached(total.cost)), [110, 220, 330]);
  assert.deepEqual(stores.map(total => cached(total.cost)), [330, 330]);
  assert.deepEqual(sheet.getRows(2, filterEnd(sheet) - 1)!.map(candidate => candidate.getCell(3).value),
    ["=Один товар", "=Один товар", null, "=Один товар"]);
  assert.equal(cached(grand.cost), 660);
});

test("standard grid keeps keyed and unknown groups separate without store scopes in network exports", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = fixture("quantity");
    Object.assign(report.params, { profile, sort: "name", includeIncomplete: true });
    report.rows = [
      { ...row, key: "a", name: "А", rootGroupKey: "g1", rootGroupName: "Без группы" },
      { ...row, key: "b", name: "Б", rootGroupKey: "g2", rootGroupName: "Без группы" },
      { ...row, key: "c", name: "В", rootGroupKey: null, rootGroupName: "Без группы", turnoverQty: null },
      { ...row, key: "d", name: "Я", storeKey: null, storeName: "", rootGroupKey: "g1", rootGroupName: "" }
    ];
    const workbook = await load(report);
    const sheet = standardSheet(workbook);
    const body = sheet.getRows(1, filterEnd(sheet))!;
    const values = body.flatMap(row => row.values as ExcelJS.CellValue[]);
    const groupColumn = profile === "summary" ? 2 : 1;
    const products = body.slice(1).filter(candidate => candidate.hasValues).map(candidate => candidate.getCell(groupColumn + 1).value);
    const groups = body.slice(1).filter(candidate => candidate.hasValues).map(candidate => candidate.getCell(groupColumn).value);
    assert.equal(groups.filter(value => value === "Без группы").length, 3);
    assert.ok(groups.includes("Группа без названия"));
    assert.equal(values.includes("Магазин"), profile === "summary");
    assert.equal(values.includes("Магазин не определён"), profile === "summary");
    assert.deepEqual(products, ["А", "Б", "В", "Я"]);
    const sums = totalsGrid(sheet).totals;
    assert.equal(sums.filter(total => total.label === "Без группы").length, 3);
    assert.equal(sums.filter(total => total.label === storeSubtotal).length, profile === "sample" ? 0 : 2);
    assert.equal(values.includes("g1"), false);
    const coefficient = namedRow(sheet, "В").getCell(profile === "summary" ? 12 : 11);
    assert.equal(coefficient.result, "n/a");
    assert.equal((coefficient.fill as ExcelJS.FillPattern)?.fgColor?.argb, undefined);
    report.rows = [];
    const empty = standardSheet(await load(report));
    assert.equal(sheetValues(empty).includes("Без группы"), false);
    const { totals, grand } = totalsGrid(empty, []);
    assert.equal(totals.length, 1);
    assert.equal(cached(grand.idle), "Нет позиций");
    assert.deepEqual([grand.stock, grand.cost, grand.excess].map(cell => cached(cell)), [emptyAmount, emptyAmount, emptyAmount]);
  }
});

test("analytical requests retain original analytical sheets without added presentation worksheets", async () => {
  for (const overrides of [
    { profile: "full" as const, sort: "name" as const },
    { profile: "summary" as const, sort: "turnover" as const },
    { profile: "summary" as const, sort: "name" as const, groupBy: "store" as const }
  ]) {
    const report = fixture("quantity");
    Object.assign(report.params, overrides);
    const workbook = await load(report);
    const main = workbook.worksheets[0];
    assert.equal(main.name, "Оборачиваемость");
    assert.equal(workbook.getWorksheet("Продажи за период"), undefined);
    assert.equal(workbook.getWorksheet("Продажи за период "), undefined);
    assert.ok(workbook.getWorksheet("Параметры и методика"));
    assert.equal(main.getCell("G5").value, row.name);
    assert.equal(main.getColumn(5).hidden, false);
  }
});

test("standard shops freeze context and hide only the contiguous daily columns in the public body", async () => {
  for (const mode of ["quantity", "money", "both", undefined] as const) {
    const report = fixture(mode);
    Object.assign(report.params, { profile: "summary", groupBy: "sku", sort: "name" });
    const sheet = standardSheet(await load(report));
    assert.deepEqual((sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1, 5), ["Магазин", "Группа", "Номенклатура", "Ед. учёта"]);
    assert.deepEqual((namedRow(sheet, row.name).values as ExcelJS.CellValue[]).slice(1, 5), ["Магазин", "Пиво", row.name, "л"]);
    assert.equal(sheet.views[0]?.state, "frozen");
    assert.equal(sheet.views[0]?.xSplit, 3);
    assert.equal(sheet.views[0]?.ySplit, 1);
    for (let col = 1; col <= (mode === "money" ? 15 : 18); col++) assert.equal(sheet.getColumn(col).hidden, col >= 5 && col <= 9);
  }
});

test("standard sheet retains server group order rather than sorting product names independently", async () => {
  const report = fixture("quantity");
  Object.assign(report.params, { profile: "summary", sort: "name" });
  report.rows = [
    ...Array.from({ length: 101 }, (_, i) => ({ ...row, key: `item-${i}`, name: `Яблоко ${i}`,
      storeKey: "a", storeName: "А", rootGroupKey: "g1", rootGroupName: "Пиво", periodSales: { ...sales, quantity: i + 1 } })),
    { ...row, key: "two", name: "Абрикос", storeKey: "a", storeName: "А", rootGroupKey: "g2", rootGroupName: "Пиво",
      periodSales: { ...sales, quantity: 102 } },
    { ...row, key: "three", name: "Бакалея", storeKey: "a", storeName: "А", rootGroupKey: null,
      periodSales: { ...sales, quantity: 103 } },
    { ...row, key: "four", name: "Ананас", storeKey: "ya", storeName: "Я", rootGroupKey: "g1", rootGroupName: "Пиво",
      periodSales: { ...sales, quantity: 104 } }
  ];
  const sheet = standardSheet(await load(report));
  const dataRows: number[] = [];
  const products = new Set(report.rows.map(product => product.name));
  sheet.eachRow(r => { if (products.has(String(r.getCell(3).value))) dataRows.push(r.number); });
  assert.equal(dataRows.length, 104);
  assert.deepEqual(dataRows.map(n => sheet.getCell(`C${n}`).value), report.rows.map(product => product.name));
  assert.deepEqual(dataRows.map(n => cached(sheet.getCell(`N${n}`))), Array.from({ length: 104 }, (_, i) => i + 1));
});

test("standard stock formulas retain signed endpoints and count only in-stock days", async () => {
  const report = fixture("both");
  report.params.profile = "sample";
  const daily = row.daily.map((day, index) => ({ ...day, quantity: [0, 20, -4][index]!, stockCost: [0, 200, -40][index]! }));
  report.rows = [{ ...row, daily, averageQty: 20, averageCost: 200,
    turnoverQty: 0.6, turnoverCost: 0.6, turnoverQtyDays: 5, turnoverCostDays: 5 }];
  const [sheet] = (await load(report, "turnover-end-availability-formulas.xlsx")).worksheets;
  const product = namedRow(sheet, row.name);
  assert.deepEqual([4, 8].map(col => product.getCell(col).value), [0, -4]);
  assert.deepEqual([5, 7, 9, 10, 14].map(col => product.getCell(col).result), [0, -2, 20, 20, 5]);
  assert.equal(product.getCell("L").value, 3);
});

test("known zero stock and signed costs stay numeric while unavailable ratios remain recalculable", async () => {
  const report = fixture("both");
  Object.assign(report.params, { profile: "sample", includeIncomplete: true });
  report.rows = [{
    ...row, averageQty: 0, turnoverQty: null, turnoverQtyDays: null, turnoverCost: null, turnoverCostDays: null,
    periodSales: { ...sales, cost: -15 }, daily: row.daily.map(day => ({ ...day, quantity: 0, salesCost: -5 }))
  }];
  const main = standardSheet(await load(report));
  const product = namedRow(main, row.name);
  assert.deepEqual([9, 10, 11, 13, 14].map(col => cached(product.getCell(col))), [0, 0, "n/a", 12, "n/a"]);
  assert.equal(cached(productCell(product, calculationCostHeader)), -15);
  assert.match(product.getCell(11).formula!, new RegExp(`M${product.number}>=0,J${product.number}>0`));
  assert.match(product.getCell(14).formula!, new RegExp(`ISNUMBER\\(K${product.number}\\),K${product.number}>0`));
});

const profitFormat = '0.00"%"';

function idleTable(sheet: ExcelJS.Worksheet) {
  let title = 0;
  for (let n = 1; n <= sheet.rowCount; n++) if (sheet.getRow(n).getCell(1).value === idleTableTitle) title = n;
  assert.ok(title > 0, "the period idle table has its title");
  assert.ok(!sheet.findRow(title - 1)?.hasValues, "one blank row separates the idle table from the totals grid");
  const lines = Array.from({ length: sheet.rowCount - title }, (_, i) => sheet.getRow(title + 1 + i));
  for (const line of lines) {
    assert.equal(line.height, line === lines[0] ? 30 : 15);
    line.eachCell(cell => {
      assert.equal(cell.type === ExcelJS.ValueType.Formula, false, `${cell.address}: the idle table is a static result`);
      assert.equal(cell.alignment.horizontal, "left");
    });
  }
  const text = (line: ExcelJS.Row) => { const values: ExcelJS.CellValue[] = []; line.eachCell(cell => values.push(cell.value)); return values; };
  return { title, header: text(lines[0]), rows: lines.slice(1).map(text) };
}

test("standard products show purchase and a profitability formula that is blank without a positive purchase or complete sales", async () => {
  const report = fixture("quantity");
  Object.assign(report.params, { profile: "sample", sort: "name" });
  const exactCost = "9007199254740993.99";
  const item = (name: string, purchaseQty: number | null, purchaseCost: number | null, extra: Partial<TurnoverRow> = {}): TurnoverRow =>
    ({ ...row, key: name, name, purchaseQty, purchaseCost, ...extra });
  report.rows = [
    item("Прибыль", 4, 100), item("Убыток", 1.5, 200), item("Без закупа", 0, 0), item("Закуп неизвестен", null, null),
    item("Частичные продажи", 2, 100, { periodSales: { ...sales, cost: null, revenue: null },
      daily: row.daily.map((day, i) => i === 0 ? day : { ...day, salesCost: null }) }),
    item("Точный закуп", 1, Number(exactCost), { exact: { purchaseCost: exactCost } })
  ];
  const sheet = standardSheet(await load(report));
  const cell = (name: string, header: string) => productCell(namedRow(sheet, name), header);
  const order = (sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1, 22);
  assert.deepEqual(order.slice(-7), [stockCostHeader, calculationCostHeader, excessHeader, "Розничная выручка, ₸", purchaseQtyHeader, purchaseCostHeader, profitabilityHeader]);
  assert.match(JSON.stringify(sheet.getRow(1).getCell(headerColumn(sheet, profitabilityHeader)).note) ?? "",
    /\(Розничная выручка − Закуп\) \/ Закуп × 100\. Если закупа за период не было — пусто/u);

  const profit = cell("Прибыль", profitabilityHeader);
  assert.equal(profit.type, ExcelJS.ValueType.Formula);
  assert.match(profit.formula!, /^IF\(AND\(ISNUMBER\([A-Z]+\d+\),ISNUMBER\([A-Z]+\d+\),[A-Z]+\d+>0\),\([A-Z]+\d+-[A-Z]+\d+\)\/[A-Z]+\d+\*100,""\)$/u);
  assert.equal(profit.numFmt, profitFormat);
  assert.equal(cached(profit), 80);
  assert.equal(cell("Прибыль", purchaseQtyHeader).value, 4);
  assert.match(cell("Прибыль", purchaseQtyHeader).numFmt, /^#,##0/u);
  assert.equal(cell("Прибыль", purchaseCostHeader).value, 100);
  assert.equal(cell("Прибыль", purchaseCostHeader).numFmt, moneyFormat);
  assert.equal(cached(cell("Убыток", profitabilityHeader)), -10, "a loss is a valid negative percentage");
  assert.equal(cell("Убыток", purchaseQtyHeader).value, 1.5);
  assert.ok(!cached(cell("Без закупа", profitabilityHeader)), "a zero purchase leaves the percentage blank");
  assert.equal(cell("Без закупа", purchaseQtyHeader).value, 0, "a known zero purchase is shown as zero");
  assert.equal(cell("Закуп неизвестен", purchaseCostHeader).value, null, "an unknown purchase is blank, not zero");
  assert.ok(!cached(cell("Закуп неизвестен", profitabilityHeader)));
  const partial = cell("Частичные продажи", profitabilityHeader);
  assert.ok(!cached(partial), "unknown revenue never produces a percentage");
  assert.equal(cell("Точный закуп", purchaseCostHeader).value, exactCost, "digits Excel cannot store stay exact text");
  assert.ok(!cached(cell("Точный закуп", profitabilityHeader)));
});

test("standard totals add purchase cost and one profitability over the visible products, not an average of percentages", async () => {
  const sheet = standardSheet(await load(filterFixture()));
  const { totals } = totalsGrid(sheet, ["кг", "шт"]);
  assert.deepEqual(totals.map(total => [total.label, cached(total.purchase), total.purchase.numFmt, total.profit.numFmt]),
    [["Кофе", 10000], ["Чай", 0], [storeSubtotal, 10000], ["Чай", 5000], [storeSubtotal, 5000], [visibleSubtotal, 15000]]
      .map(([label, purchase]) => [label, purchase, moneyFormat, profitFormat]));
  const profits = totals.map(total => cached(total.profit));
  assert.equal(profits[0], 20);
  assert.equal(profits[1], emptyAmount, "a zero purchase total has no percentage");
  assert.equal(profits[2], 20);
  assert.equal(profits[3], -20);
  assert.equal(profits[4], -20);
  assert.ok(Math.abs(Number(profits[5]) - 100 / 15) < 1e-9, "(16000 − 15000) / 15000 × 100, not (20 − 20) / 2");
  const grand = totals.at(-1)!;
  assert.equal(grand.profit.type, ExcelJS.ValueType.Formula);
  assert.doesNotMatch(grand.profit.formula!, /AVERAGE/u);
  assert.match(grand.profit.formula!, /SUMIFS/u);
  assert.equal(sheetValues(sheet).includes(purchaseQtyHeader), true);
  const header = sheet.getRow(gridTitle(sheet) + 1);
  assert.equal(header.getCell(headerColumn(sheet, purchaseCostHeader)).value, purchaseCostHeader);
  assert.equal(header.getCell(headerColumn(sheet, profitabilityHeader)).value, profitabilityHeader);
  const headings: ExcelJS.CellValue[] = [];
  header.eachCell(cell => headings.push(cell.value));
  assert.equal(headings.includes(purchaseQtyHeader), false, "purchase quantity is not summed across units");
});

test("standard totals mark partial purchases and keep exact purchase sums", async () => {
  const edge = standardSheet(await load(filterFixture("summary", true)));
  const { totals } = totalsGrid(edge, ["кг", "шт"]);
  const grand = totals.at(-1)!, pavlodar = totals.at(-2)!;
  assert.equal(cached(grand.purchase), "Частично: 15\u00a0000,00\u00a0₸");
  assert.equal(cached(grand.profit), "Частично: 6,67%", "only products with both revenue and purchase known are compared");
  assert.equal(cached(pavlodar.purchase), "Частично: 5\u00a0000,00\u00a0₸");
  assert.equal(cached(pavlodar.profit), "Частично: -20,00%");

  const unknown = filterFixture();
  for (const product of unknown.rows) Object.assign(product, { purchaseQty: null, purchaseCost: null });
  const none = totalsGrid(standardSheet(await load(unknown)), ["кг", "шт"]).grand;
  assert.equal(cached(none.purchase), notCalculated);
  assert.equal(cached(none.profit), notCalculated);

  const exact = filterFixture();
  const exactCost = "9007199254740993.99";
  Object.assign(exact.rows[0], { purchaseCost: Number(exactCost), exact: { purchaseCost: exactCost } });
  const sum = totalsGrid(standardSheet(await load(exact)), ["кг", "шт"]).grand;
  assert.match(String(cached(sum.purchase)), /^9007199254745993[,.]99\s*₸$/u);
});

test("the period idle table is a separate static result per shop and overall", async () => {
  const report = filterFixture();
  const sheet = standardSheet(await load(report));
  const table = idleTable(sheet);
  assert.deepEqual(table.header, ["Магазин", "Прошлый месяц (01.08.2026–31.08.2026)", "Прошлый квартал (01.04.2026–30.06.2026)"]);
  assert.deepEqual(table.rows, [
    ["Астана", "1 из 2 (50%)", "1 из 2 (50%)"], ["Павлодар", "0 из 1 (0%)", "0 из 1 (0%)"], [visibleSubtotal, "1 из 3 (33,33%)", "1 из 3 (33,33%)"]
  ]);
  assert.equal(totalsGrid(sheet, ["кг", "шт"]).grand.row.number, table.title - 2, "one blank row between the totals grid and the table");

  report.idleWindows!.month.certified = false;
  const uncertified = idleTable(standardSheet(await load(report)));
  assert.deepEqual(uncertified.rows.map(line => line[1]), ["Не рассчитан", "Не рассчитан", "Не рассчитан"]);
  assert.deepEqual(uncertified.rows.map(line => line[2]), ["1 из 2 (50%)", "0 из 1 (0%)", "1 из 3 (33,33%)"]);

  const partial = idleTable(standardSheet(await load(filterFixture("summary", true))));
  assert.deepEqual(partial.rows.map(line => [line[1], line[2]]), [
    ["1 из 2 (50%)", "1 из 2 (50%)"], ["Не рассчитан", "Не рассчитан"], ["Не рассчитан", "Не рассчитан"]
  ], "one position without a proven flag makes its scope and the overall total unproven");

  const bare = fixture("quantity");
  Object.assign(bare.params, { profile: "sample" });
  const missing = idleTable(standardSheet(await load(bare)));
  assert.deepEqual(missing.header, ["Прошлый месяц (01.08.2026–31.08.2026)", "Прошлый квартал (01.04.2026–30.06.2026)"]);
  assert.deepEqual(missing.rows, [["Не рассчитан", "Не рассчитан"]], "a report without prior windows stays unproven; no shop column outside split mode");
});

test("money-basis workbooks keep product columns unchanged but still end with the period idle table", async () => {
  const report = filterFixture();
  report.params.mode = "money";
  const sheet = standardSheet(await load(report));
  const labels = sheetValues(sheet);
  assert.equal(labels.includes(purchaseCostHeader), false);
  assert.equal(labels.includes(profitabilityHeader), false);
  assert.deepEqual(idleTable(sheet).rows.at(-1), [visibleSubtotal, "1 из 3 (33,33%)", "1 из 3 (33,33%)"]);
});

test("every numeric product column has an ИТОГО under it: quantities per unit, money once, ratios from the totals", async () => {
  const sheet = standardSheet(await load(filterFixture()));
  const item = headerColumn(sheet, "Номенклатура");
  const totalRow = (label: string) => {
    for (let n = filterEnd(sheet) + 1; n <= sheet.rowCount; n++) {
      if (sheet.getRow(n).getCell(item).value === label) return sheet.getRow(n);
    }
    assert.fail(`missing ${label}`);
  };
  const products = sheet.getRows(2, filterEnd(sheet) - 1)!.filter(candidate => candidate.hasValues);
  const sum = (header: string, unit?: string) => products
    .filter(candidate => unit === undefined || candidate.getCell(headerColumn(sheet, "Ед. учёта")).value === unit)
    .reduce((total, candidate) => total + Number(cached(candidate.getCell(headerColumn(sheet, header)))), 0);
  const pieces = totalRow("ИТОГО, шт"), money = totalRow("ИТОГО, ₸");
  const at = (target: ExcelJS.Row, header: string) => target.getCell(headerColumn(sheet, header));
  for (const header of [calculationQtyHeader, purchaseQtyHeader]) {
    assert.equal(cached(at(pieces, header)), sum(header, "шт"), header);
  }
  for (const header of [calculationCostHeader, excessHeader, "Розничная выручка, ₸", purchaseCostHeader]) {
    assert.equal(cached(at(money, header)), sum(header), header);
    assert.match(at(money, header).formula!, /SUMIFS/u, "follows the product filter");
  }
  const sales = Number(cached(at(pieces, calculationQtyHeader))), average = Number(cached(at(pieces, "Средний товарный запас")));
  assert.equal(cached(at(pieces, "Коэффициент оборачиваемости")), sales / average, "recalculated from totals, not summed");
  assert.ok(Math.abs(Number(cached(at(money, profitabilityHeader))) - 100 / 15) < 1e-9);
});

test("the analytical workbook totals the window and daily sheets too", async () => {
  const report = fixture("both");
  const workbook = await load(report);
  for (const name of ["Продажи 7 14 30 дней", "Ежедневные остатки"]) {
    const sheet = workbook.getWorksheet(name)!;
    assert.ok(sheetValues(sheet).some(value => typeof value === "string" && value.startsWith("ИТОГО")), name);
  }
});
