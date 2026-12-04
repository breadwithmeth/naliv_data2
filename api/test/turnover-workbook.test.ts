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
  excessQty: 0, deficitQty: 0, recommendedOrderQty: 0, openOrderQty: 0, nextDeliveryDate: null,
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
  let found: ExcelJS.Row | undefined;
  sheet.eachRow(row => { if (row.number > 1 && row.getCell(itemColumn).value === label) found = row; });
  assert.ok(found, `missing standard row: ${label}`);
  return found;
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

function assertBodyFilter(sheet: ExcelJS.Worksheet, lastPublicColumn: number, lastProductRow: number) {
  const id = sheet.getColumn(lastPublicColumn + 1);
  const item = headerColumn(sheet, "Номенклатура");
  const totalsCount = item === 3 ? 2 : 1;
  assert.equal(sheet.autoFilter, `A1:${id.letter}${lastProductRow + totalsCount}`,
    "AutoFilter includes inline subtotals and the sortable ID, but excludes the visible grand total and helper columns");
  assert.match(String(cached(sheet.getRow(lastProductRow + 1).getCell(item))), /^Итого по категории/);
  if (totalsCount === 2) assert.match(String(cached(sheet.getRow(lastProductRow + 2).getCell(item))), /^Итого по магазину/);
  assert.equal(id.hidden, true, "the stable product ID travels with sorted rows but stays hidden");
}

function rowContaining(sheet: ExcelJS.Worksheet, label: string): ExcelJS.Row {
  let match: ExcelJS.Row | undefined;
  sheet.eachRow(candidate => {
    if ((candidate.values as ExcelJS.CellValue[]).includes(label)) match = candidate;
  });
  assert.ok(match, `missing worksheet row: ${label}`);
  return match;
}

const categorySubtotal = "Итого по категории";
const storeSubtotal = "Итого по магазину";
const visibleSubtotal = "Итого по видимым товарам";
const wholeExportHeading = "Итого по всей выгрузке — без учёта фильтра";
const salesCostHeader = "Продажи за период по себестоимости, ₸";
const calculationCostHeader = "Себестоимость продаж, ₸";
const calculationQtyHeader = "Продажи за период";
const salesQtyHeader = "Кол-во";

function compactTotals(sheet: ExcelJS.Worksheet) {
  const item = headerColumn(sheet, "Номенклатура");
  const group = headerColumn(sheet, "Группа");
  const headers = sheet.getRow(1).values as ExcelJS.CellValue[];
  const quantity = headers.findIndex(value => value === salesQtyHeader || value === calculationQtyHeader);
  const cost = headers.findIndex(value => value === salesCostHeader || value === calculationCostHeader);
  const scopeNames = [categorySubtotal, storeSubtotal, visibleSubtotal];
  const end = filterEnd(sheet);
  const heading = namedRow(sheet, wholeExportHeading).number;
  const totals: { row: ExcelJS.Row; scope: string; label: string; store: ExcelJS.CellValue; group: ExcelJS.CellValue;
    quantity: ExcelJS.Cell; cost?: ExcelJS.Cell }[] = [];
  sheet.eachRow(row => {
    const label = cached(row.getCell(item));
    if (typeof label !== "string") return;
    const scope = scopeNames.find(name => label.startsWith(name));
    if (!scope) return;
    assert.equal(row.getCell(item).type, ExcelJS.ValueType.Formula, "the same cell contains the subtotal label and the filter-dependent ТБД");
    assert.equal(row.hidden, false);
    assert.equal(row.outlineLevel, 0);
    totals.push({ row, scope, label, store: item === 3 ? row.getCell(1).value : null, group: row.getCell(group).value,
      quantity: row.getCell(quantity > 0 ? quantity : item + 1), cost: cost > 0 ? row.getCell(cost) : undefined });
  });
  const grand = totals.at(-1);
  assert.equal(totals.filter(total => total.scope === visibleSubtotal).length, 1);
  assert.equal(grand?.row.number, end + 2, "a blank row separates the inline body from the single dynamic grand total");
  assert.ok(!sheet.findRow(end + 1)?.hasValues, "the separator has no extra table headings");
  assert.equal(heading, end + 3);
  assert.ok(heading < namedRow(sheet, "ИТОГО").number);
  assert.ok(totals.slice(0, -1).every(total => total.row.number <= end), "category and store totals are inline and filterable");
  assert.ok(!sheetValues(sheet).some(value => value === "Итоги по видимым строкам" || value === "Категория / итог" || value === "Продажи по единицам"),
    "the workbook has no separate summary grid");
  return { totals, grand: grand! };
}

function filterFixture(profile: "sample" | "summary" = "summary", edge = false): TurnoverReport {
  const report = fixture("quantity");
  Object.assign(report.params, { profile, sort: "name", includeIncomplete: true, store: [], category: [] });
  report.idleStockCertified = true;
  report.populationFiltered = true;
  report.excludedIncompleteRows = 2;
  const product = (key: string, name: string, storeKey: string, storeName: string, rootGroupKey: string,
    rootGroupName: string, unit: string, unitKey: string, quantity: number, cost: number | null): TurnoverRow => ({
    ...row, key: `${storeKey}:${key}`, sku: key, name, storeKey, storeName, rootGroupKey, rootGroupName,
    categoryKey: rootGroupKey, categoryName: rootGroupName, unit,
    periodSales: { ...sales, quantity, cost, revenue: 98765 },
    daily: row.daily.map((day, i) => ({
      ...day, unit, unitKey, salesQty: i === 0 ? quantity : 0, salesCost: cost === null ? null : i === 0 ? cost : 0
    }))
  });
  report.rows = [
    product("coffee", "Кофе", "a", "Астана", "coffee", "Кофе", "кг", "kg", 3.5, 12000),
    { ...product("tea", "Чай", "a", "Астана", "tea", "Чай", "шт", "unit:pieces", 0, 0),
      closingQty: 2.5, closingCost: 25, closingCostEstimated: true, idleStock: true },
    product("tea", "Чай", "b", "Павлодар", "tea", "Чай", "шт", "unit:pieces", 2.75, 4000)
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

const costEstimateText = /В т\. ч\. расчётная оценка/iu;

function hasCostEstimateText(value: ExcelJS.CellValue) {
  return typeof value === "string" && costEstimateText.test(value);
}

function withStockCostEstimate(report: TurnoverReport) {
  const daily = row.daily.map((day, index) => index === 0 ? { ...day, stockCostEstimated: true } : { ...day });
  report.rows = [
    { ...row, stockCostEstimated: true, daily },
    { ...row, key: "ordinary", name: "Обычная оценка", stockCostEstimated: false }
  ];
  report.daily = daily;
  const total = { ...report.totals.overall, stockCostEstimated: true, daily };
  report.totals.overall = total;
  report.totals.byUnit = [{ ...total, unitKey: "litre" }];
  report.totals.byStore = [{ storeKey: "store", total, byUnit: report.totals.byUnit }];
  return report;
}

test("standard financial exports identify estimated stock rows and dates without changing money formulas", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = withStockCostEstimate(fixture("money"));
    Object.assign(report.params, { profile, sort: "name" });
    report.rows.push(
      { ...row, key: "initial-only", name: "Только начальный остаток", openingCostEstimated: true },
      { ...row, key: "day-only", name: "Только дневной остаток", averageCost: null, turnoverCost: null, turnoverCostDays: null,
        daily: row.daily.map((day, index) => index === 0 ? { ...day, stockCost: null }
          : index === 1 ? { ...day, stockCostEstimated: true } : day) }
    );
    report.params.includeIncomplete = true;
    const workbook = await load(report);
    assert.equal(workbook.worksheets.length, 2);
    const [main, salesSheet] = workbook.worksheets;
    const shift = profile === "summary" ? 1 : 0;
    for (const label of [row.name, "ИТОГО"]) {
      const affected = namedRow(main, label);
      const provenance = (affected.values as ExcelJS.CellValue[]).find(hasCostEstimateText);
      assert.ok(provenance, label);
      assert.match(String(provenance), /сумма остатков.*средний запас/iu);
      assert.match(String(provenance), /2026-09-28/);
      assert.doesNotMatch(String(provenance), /2026-09-(29|30)/);
      assert.equal(affected.getCell(4 + shift).value, 100);
      assert.equal(affected.getCell(5 + shift).result, 50);
      assert.equal(affected.getCell(10 + shift).result, 150);
      assert.equal(affected.getCell(13 + shift).result, 120);
    }
    const ordinary = namedRow(main, "Обычная оценка");
    assert.ok(!(ordinary.values as ExcelJS.CellValue[]).some(hasCostEstimateText));
    assert.ok(!(namedRow(main, "Только начальный остаток").values as ExcelJS.CellValue[]).some(hasCostEstimateText));
    const dayOnly = (namedRow(main, "Только дневной остаток").values as ExcelJS.CellValue[]).find(hasCostEstimateText);
    assert.match(String(dayOnly), /2026-09-29/);
    assert.doesNotMatch(String(dayOnly), /сумма остатков|средний запас/iu);
    assert.ok(!sheetValues(salesSheet).some(hasCostEstimateText));
    assert.equal(namedRow(salesSheet, row.name).getCell(5 + shift).value, 120);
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

test("standard exports identify estimated sales on the sales sheet even when the calculation uses quantity", async () => {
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
    const workbook = await load(report);
    assert.equal(workbook.worksheets.length, 2);
    const [main, source] = workbook.worksheets;
    const shift = profile === "summary" ? 1 : 0;
    const product = namedRow(source, row.name);
    assert.equal(product.getCell(5 + shift).value, -12.34);
    assert.match(String(product.getCell(6 + shift).value), costEstimateText);
    const unknown = namedRow(source, "Неизвестная себестоимость");
    assert.equal(unknown.getCell(5 + shift).value, "n/a");
    assert.equal(unknown.getCell(6 + shift).value, null);
    assert.equal(namedRow(source, "Бухгалтерская себестоимость").getCell(6 + shift).value, null);
    const footer = namedRow(source, "ИТОГО");
    assert.equal(footer.getCell(5 + shift).value, 0);
    assert.match(String(footer.getCell(6 + shift).value), costEstimateText);
    const calc = namedRow(main, row.name);
    assert.equal(calc.getCell(13 + shift).result, mode === "money" ? -12.34 : 12);
    if (mode === "money") {
      assert.match(String(calc.getCell(13).formula), /'Продажи за период '!/);
      assert.match(String(calc.getCell(15).value), /расчётная оценка.*себестоимость продаж/iu);
    } else {
      assertBodyFilter(main, 14 + shift, namedRow(main, "Бухгалтерская себестоимость").number);
      assert.ok(!sheetValues(main).some(hasCostEstimateText));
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
  const [main, source] = (await load(report)).worksheets;
  const product = namedRow(main, row.name);
  assert.equal(product.getCell(4).value, opening);
  assert.equal(product.getCell(5).value, "500000000000000.0625");
  assert.equal(product.getCell(7).result, 150, "the safe closing boundary still uses its half-day formula");
  assert.equal(product.getCell(9).value, "500000000000350.0625");
  assert.equal(product.getCell(10).value, average);
  assert.equal(product.getCell(11).value, 5, "use the authoritative ratio instead of recalculating from a text operand");
  assert.equal(product.getCell(13).value, salesCost);
  assert.equal(namedRow(source, row.name).getCell(5).value, salesCost);
  assert.match(String(namedRow(source, "ИТОГО").getCell(6).value), costEstimateText);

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
    const bytes = await workbookBytes(report, `turnover-standard-outline-${dayCount}.xlsx`);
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
    const mainSheet = workbook.worksheets[0];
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
    const footer = namedRow(mainSheet, "ИТОГО");
    assert.equal(footer.getCell("B").value, "ИТОГО");
    assertBodyFilter(mainSheet, detailsEnd + 6, product.number);
  }
});

test("quantity turnover is independent of valuation and partial sales cost never becomes a complete money ratio", async () => {
  const report = fixture("both");
  Object.assign(report.params, { profile: "sample", sort: "name" });
  const amounts = { ...sales, quantity: 40, cost: 900 };
  const daily = row.daily.map((day, i) => ({ ...day, quantity: [10, 20, 30][i], stockCost: [100, 300, 500][i] }));
  const complete = { ...row, daily, averageQty: 20, averageCost: 300, turnoverQty: 2, turnoverCost: 3,
    turnoverQtyDays: 1.5, turnoverCostDays: 1, periodSales: amounts };
  const partial = { ...complete, key: "partial", name: "Без оценки", averageCost: null, turnoverCost: null, turnoverCostDays: null,
    daily: daily.map((day, i) => i === 1 ? { ...day, stockCost: null } : day) };
  const noCost = { ...partial, key: "no-cost", name: "Без себестоимости продаж",
    daily: partial.daily.map((day, i) => i === 0 ? day : { ...day, salesCost: null }),
    periodSales: { ...amounts, cost: null, revenue: 1234 } };
  report.rows = [complete, partial, noCost];
  report.totals.overall = {
    ...report.totals.overall, daily: partial.daily.map(day => ({ ...day, quantity: day.quantity! * 3 })),
    averageQty: 60, turnoverQty: 2, turnoverQtyDays: 1.5,
    averageCost: null, turnoverCost: null, turnoverCostDays: null,
    periodSales: { ...amounts, quantity: 120, cost: null }
  };
  const [main, source] = (await load(report, "turnover-standard-recalculate.xlsx")).worksheets;
  for (const product of report.rows) {
    const calc = namedRow(main, product.name);
    assert.deepEqual([9, 10, 11, 13, 14].map(col => calc.getCell(col).result), [40, 20, 2, 40, 1.5]);
    assert.equal(namedRow(source, product.name).getCell(4).value, 40);
  }
  assertBodyFilter(main, 14, namedRow(main, noCost.name).number);
  for (const product of [complete, partial]) assert.equal(namedRow(source, product.name).getCell(5).value, 900);
  const knownPart = namedRow(source, noCost.name).getCell(5);
  assert.equal(knownPart.value, 20, "keep the known sales costs, not zero or retail revenue");
  assert.match(knownPart.numFmt, /Частично/);
  const knownSales = namedRow(source, "ИТОГО").getCell(5);
  assert.equal(knownSales.value, 1820, "the known subtotal excludes unvalued sales and retail revenue");
  assert.match(knownSales.numFmt, /Частично/);
  assert.match(String(knownSales.note), /Неполная сумма/);
  assert.equal(namedRow(main, "ИТОГО").getCell(10).result, 60, "partial money does not disable the quantity formula");
  assert.equal(namedRow(main, "ИТОГО").getCell(13).result, 120);
  const body = main.getRows(2, filterEnd(main) - 1)!;
  for (const amount of [100, 300, 500, 900, 1234]) {
    assert.ok(body.every(candidate => !((candidate.values as ExcelJS.CellValue[])
      .slice(1, 15).includes(amount))), "stock and turnover body columns remain quantity-only");
  }

  Object.assign(report.params, { mode: "money", includeIncomplete: true });
  report.rows = [{ ...noCost, averageCost: 300, turnoverCost: 20 / 300, turnoverCostDays: 45,
    daily: daily.map((day, i) => i === 0 ? day : { ...day, salesCost: null }) }];
  const [money] = (await load(report)).worksheets;
  const incomplete = namedRow(money, noCost.name);
  assert.equal(incomplete.getCell(13).result ?? incomplete.getCell(13).value, 20);
  assert.match(incomplete.getCell(13).numFmt, /Частично/);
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
  const book = await load(report);
  const data = namedRow(book.worksheets[0], product.name);
  assert.equal(data.getCell(14).value, "Без движения");
  assert.equal(data.getCell(10).result, 15);
  assert.deepEqual([4, 5].map(col => namedRow(book.worksheets[1], product.name).getCell(col).value), [0, 0]);
});

test("standard XLSX places compact subtotals under each category and store and separates the filter and server totals", async () => {
  const expected = [
    ["Астана", "Кофе", categorySubtotal, 12000, /ТБД: 0 из 1/, /3[,.]5\s*кг/u],
    ["Астана", "Чай", categorySubtotal, 0, /ТБД: 1 из 1/, /0\s*шт/u],
    ["Астана", null, storeSubtotal, 12000, /ТБД: 1 из 2/, /3[,.]5\s*кг/u],
    ["Павлодар", "Чай", categorySubtotal, 4000, /ТБД: 0 из 1/, /2[,.]75\s*шт/u],
    ["Павлодар", null, storeSubtotal, 4000, /ТБД: 0 из 1/, /2[,.]75\s*шт/u],
    [null, null, visibleSubtotal, 16000, /ТБД: 1 из 3 \(33[,.]33\s*%\)/, /3[,.]5\s*кг/u]
  ] as const;
  const [main, source] = (await load(filterFixture(), "turnover-compact.xlsx")).worksheets;
  for (const sheet of [main, source]) {
    const productNames = ["Кофе", "Чай"];
    const item = headerColumn(sheet, "Номенклатура");
    const body = sheet.getRows(2, filterEnd(sheet) - 1)!;
    const products = body.filter(candidate => productNames.includes(String(candidate.getCell(item).value)));
    assert.deepEqual(products.map(candidate => candidate.getCell(item).value), ["Кофе", "Чай", "Чай"]);
    const lastPublic = sheet === main ? 15 : 6;
    assertBodyFilter(sheet, lastPublic, products.at(-1)!.number);
    const ids = products.map(candidate => candidate.getCell(lastPublic + 1).value);
    assert.ok(ids.every(id => id != null && id !== ""));
    assert.equal(new Set(ids).size, 3, "the shared tea SKU has a different sortable position ID in each store");
    assert.ok(body.every(candidate => !candidate.hidden && candidate.outlineLevel === 0));
    const { totals, grand } = compactTotals(sheet);
    assert.deepEqual(totals.map(({ store, group, scope }) => [store, group, scope]),
      expected.map(columns => columns.slice(0, 3)));
    assert.deepEqual(totals.filter(total => total.scope === categorySubtotal).map(total => total.row.number),
      products.map(product => product.number + 1));
    const firstStoreTotal = totals.find(total => total.scope === storeSubtotal)!.row.number;
    assert.ok(!sheet.findRow(firstStoreTotal + 1)?.hasValues, "between the stores is a genuinely blank row inside AutoFilter");
    const nextStore = sheet.getRow(firstStoreTotal + 2);
    assert.equal(nextStore.getCell(1).value, "Павлодар", "the second store heading follows the blank row");
    assert.equal(nextStore.getCell(item).value, null);
    for (const [i, total] of totals.entries()) {
      assert.equal(total.row.getCell(lastPublic + 1).value, null, "a subtotal must never act as a product");
      assert.match(total.label, expected[i][4]);
      assert.match(String(cached(total.quantity)), expected[i][5]);
      assert.doesNotMatch(String(cached(total.quantity)), /₸/u);
      if (sheet === source) {
        assert.equal(cached(total.cost!), expected[i][3]);
        assert.match(total.cost!.numFmt, /0\.00.*₸/u);
      }
    }
    assert.match(String(cached(grand.quantity)), /2[,.]75\s*шт/u);
    const staticIdle = rowContaining(sheet, "ТБД по всему отбору");
    assert.ok(staticIdle.number > namedRow(sheet, "ИТОГО").number);
    assert.match(String(staticIdle.getCell(item).value), /^1 из 3 \(33[,.]33\s*%\)$/);
    const note = String(staticIdle.getCell(item).note);
    assert.match(note, /2[,.]5 шт[\s\S]*25(?:[,.]00)? ₸[\s\S]*расчётная оценка[\s\S]*2 строк/u);
    assert.match(note, /Фильтры листа не меняют этот итог/);
  }
  assert.equal(namedRow(main, "ИТОГО").getCell(headerColumn(main, calculationQtyHeader)).value, "n/a");
  assert.equal(namedRow(source, "ИТОГО").getCell(headerColumn(source, salesCostHeader)).value, 17001);
});

test("standard XLSX distinguishes signed valued returns, partial amounts and uncertified idle stock", async () => {
  for (const profile of ["sample", "summary"] as const) {
    const report = filterFixture(profile, true);
    report.idleStockCertified = false;
    const [main, source] = (await load(report, `turnover-compact-${profile === "sample" ? "network" : "uncertified"}.xlsx`)).worksheets;
    for (const sheet of [main, source]) {
      const { grand, totals } = compactTotals(sheet);
      assert.equal(totals.filter(total => total.scope === storeSubtotal).length, profile === "sample" ? 0 : 2);
      assert.match(grand.label, / · ТБД не рассчитан$/u);
      const qty = String(cached(grand.quantity));
      assert.match(qty, /1[,.]75\s*шт/u);
      assert.match(qty, /3[,.]5\s*кг/u);
      assert.doesNotMatch(qty, /₸/u);
    }
    assert.match(String(cached(compactTotals(source).grand.cost!)), /^Частично:[\s\S]*15\s?987[,.]50\s*₸.*оценка/u);
    assert.equal(namedRow(source, "Возврат").getCell(headerColumn(source, salesQtyHeader)).value, -1.25);
    const cost = headerColumn(source, salesCostHeader);
    assert.equal(namedRow(source, "Возврат").getCell(cost).value, -12.5);
    assert.equal(namedRow(source, "ИТОГО").getCell(cost).value, 17001);
  }
});

test("standard XLSX filter totals preserve the cached exact sum of unsafe money and a signed return", async () => {
  const report = filterFixture("summary", true);
  report.params.mode = "money";
  const [coffee, tea] = report.rows;
  const exactCost = "9007199254740993.9999";
  const exactQty = "1.5343423500000001";
  coffee.periodSales = { ...coffee.periodSales, quantity: Number(exactQty), cost: Number(exactCost),
    exact: { quantity: exactQty, cost: exactCost } };
  tea.periodSales = { ...tea.periodSales, cost: -0.02 };
  report.rows = [coffee, tea, report.rows.at(-1)!];
  const [main, source] = (await load(report, "turnover-compact-exact.xlsx")).worksheets;
  for (const [sheet, heading] of [[main, calculationCostHeader], [source, salesCostHeader]] as const) {
    const { grand } = compactTotals(sheet);
    assert.equal(grand.cost?.col, headerColumn(sheet, heading));
    assert.match(String(cached(grand.cost!)), /^Частично:\s*9007199254740993[,.]98\s*₸$/u);
  }
  const cost = headerColumn(source, salesCostHeader);
  const coffeeSource = namedRow(source, "Кофе");
  assert.equal(coffeeSource.getCell(cost).value, exactCost);
  assert.equal(coffeeSource.getCell(headerColumn(source, salesQtyHeader)).value, exactQty);
  assert.match(String(cached(compactTotals(source).grand.quantity)), /1[,.]53\s*кг/u);
  assert.equal(namedRow(source, "Чай").getCell(cost).value, -0.02);
  assert.equal(namedRow(source, "ИТОГО").getCell(cost).value, 17001);
});

test("standard XLSX rounds display to hundredths without changing source, calculated or summed values", async () => {
  for (const mode of ["quantity", "money"] as const) {
    const [main, source] = (await load(fractionFixture(mode), `turnover-compact-fractions-${mode}.xlsx`)).worksheets;
    const salesQty = namedRow(source, "Кофе").getCell(headerColumn(source, salesQtyHeader));
    const salesCost = namedRow(source, "Кофе").getCell(headerColumn(source, salesCostHeader));
    const calc = namedRow(main, "Кофе").getCell(headerColumn(main, mode === "money" ? calculationCostHeader : calculationQtyHeader));
    assert.equal(salesQty.value, fractionalQuantity);
    assert.equal(salesCost.value, fractionalCost);
    assert.equal(calc.result, mode === "money" ? fractionalCost : fractionalQuantity);
    const store = headerColumn(main, "Магазин"), item = headerColumn(main, "Номенклатура");
    const secondProduct = main.getRows(2, filterEnd(main) - 1)!.find(candidate =>
      candidate.getCell(store).value === "Павлодар" && candidate.getCell(item).value === "Чай");
    assert.ok(secondProduct);
    assert.equal(secondProduct.getCell(headerColumn(main, "28.09.")).value, halfCent);
    assert.match(salesQty.numFmt, /0\.##(?!#)/u);
    assert.match(salesCost.numFmt, /0\.00.*₸/u);
    const { grand } = compactTotals(source);
    assert.equal(cached(grand.cost!), 16000.12678);
    assert.match(String(cached(grand.quantity)), /1[,.]53\s*кг.*2\s*шт/u);
  }
});

test("standard XLSX leaves an unverified idle ratio blank, not zero", async () => {
  const report = fixture("quantity");
  report.params.profile = "sample";
  report.idleStockCertified = false;
  const [main] = (await load(report)).worksheets;
  const total = rowContaining(main, "ТБД по всему отбору");
  assert.equal(total.getCell("K").value, null);
  assert.match(String(total.getCell("B").value), /ТБД не рассчитан/);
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

test("standard calculation sheets use authoritative totals rather than summing the displayed products", async () => {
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
    const workbook = await load(report, `turnover-standard-${profile}-${mode}.xlsx`);
    assert.equal(workbook.worksheets.length, 2);
    const [main, source] = workbook.worksheets;
    const footer = namedRow(main, "ИТОГО");
    const shift = profile === "summary" ? 1 : 0;
    const cell = (col: number) => footer.getCell(col + shift);
    assert.deepEqual([10, 11, 13, 14].map(col => cell(col).result), mode === "money" ? [400, 3.125, 1250, 0.96] : [40, 2.5, 100, 1.2]);
    assert.equal(cell(12).value, 3);
    assert.equal(namedRow(main, "=1+1").getCell(13 + shift).result, mode === "money" ? 120 : 12);
    const salesTotal = namedRow(source, "ИТОГО");
    assert.deepEqual([4, 5].map(col => salesTotal.getCell(col + shift).value), [100, 1250]);
    assert.equal(sheetValues(source).includes(1777), false, "retail revenue must not replace cost sales");
    if (mode !== "money") assert.ok(!sheetValues(main).includes(1250));
    assert.equal(sheetValues(main).includes(1777), false, "retail revenue must not replace cost sales");
  }
});

test("quantity and default standard totals preserve mixed units, signed returns, zero and missing cost", async () => {
  for (const profile of ["sample", "summary"] as const) for (const mode of ["quantity", "both"] as const) {
    const report = fixture(mode);
    Object.assign(report.params, { profile, sort: "name", includeIncomplete: true });
    const litreKey = "fd33bbe6-8cd3-11e8-840d-3085a9455e10";
    const litreLabel = `л [${litreKey}]`;
    report.rows[0].unit = litreLabel;
    const overall = report.totals.overall;
    report.totals.byUnit = [
      { ...overall, unit: litreLabel, unitKey: litreKey, periodSales: { ...sales, quantity: 0, cost: 0 },
        turnoverQty: 0, turnoverQtyDays: null, turnoverCost: 0, turnoverCostDays: null },
      { ...overall, unit: "шт", unitKey: "unit:pieces", periodSales: { ...sales, quantity: -3, cost: -30 },
        turnoverQty: null, turnoverQtyDays: null }
    ];
    report.totals.overall = {
      ...overall, unit: null, openingQty: null, closingQty: null, averageQty: null,
      periodSales: { ...sales, quantity: null, cost: 0, revenue: 0 },
      turnoverQty: null, turnoverQtyDays: null, turnoverCost: Infinity, turnoverCostDays: NaN,
      daily: row.daily.map(day => ({ ...day, quantity: null }))
    };
    if (profile === "summary") report.totals.byStore = [
      { storeKey: row.storeKey, total: report.totals.overall, byUnit: report.totals.byUnit }
    ];
    const workbook = await load(report);
    const [main, salesSheet] = workbook.worksheets;
    const shift = profile === "summary" ? 1 : 0;
    const labels = ["ИТОГО", "ИТОГО · л", "ИТОГО · шт"];
    for (const sheet of [main, salesSheet]) {
      assert.deepEqual(sheetValues(sheet).filter(value => typeof value === "string" && /^(ИТОГО$|ИТОГО ·|ИТОГО по магазину)/.test(value)), labels);
      assert.equal(namedRow(sheet, row.name).getCell(3 + shift).value, "л");
      assert.ok(!sheetValues(sheet).some(value => typeof value === "string" && value.includes(litreKey)));
    }
    const total = namedRow(main, "ИТОГО");
    for (const col of [4, 5, 6, 7, 8, 9, 10, 11, 13, 14]) {
      assert.equal(total.getCell(col + shift).value, null, "mixed quantities must not appear on the scope row");
    }
    assert.equal(total.getCell(12 + shift).value, 3);
    const salesTotal = namedRow(salesSheet, "ИТОГО");
    assert.equal(salesTotal.getCell(4 + shift).value, null);
    assert.equal(salesTotal.getCell(5 + shift).value, 0);
    for (const [unit, signedQty] of [["л", 0], ["шт", -3]] as const) {
      const byUnit = namedRow(main, `ИТОГО · ${unit}`);
      assert.equal(byUnit.getCell(13 + shift).result, signedQty);
      assert.equal(byUnit.getCell(9 + shift).result, 30);
      assert.equal(byUnit.getCell(12 + shift).value, 3);
      const salesUnit = namedRow(salesSheet, `ИТОГО · ${unit}`);
      assert.equal(salesUnit.getCell(4 + shift).value, signedQty);
      assert.equal(salesUnit.getCell(5 + shift).value, null);
    }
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

test("standard workbook preserves compact original headers, guarded half dates and linked sales", async () => {
  for (const mode of ["quantity", "money", "both", undefined] as const) {
    const report = fixture(mode);
    report.params.profile = "sample";
    const [main, source] = (await load(report)).worksheets;
    const money = mode === "money";
    assert.equal(main.name, money ? "рассчет оборачиваемости " : "рассчет оборачиваемости");
    assert.equal(source.name, "Продажи за период ");
    assert.deepEqual((main.getRow(1).values as ExcelJS.CellValue[]).slice(1, 15),
      ["Группа", "Номенклатура", "Ед. учёта", "28.09.", "28.09. / 2", "29.09.", "30.09. / 2", "30.09.",
        money ? "Сумма остатков за период, ₸" : "Сумма остатков за период",
        money ? "Средний товарный запас, ₸" : "Средний товарный запас",
        "Коэффициент оборачиваемости", "Дней в периоде", money ? "Себестоимость продаж, ₸" : "Продажи за период", "Дни оборота"]);
    const product = namedRow(main, row.name);
    const n = product.number;
    assert.equal(main.getRow(n - 1).getCell("A").value, "Пиво");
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
    assert.equal(product.getCell("M").result, money ? 120 : 12);
    assert.equal(product.getCell("N").result, 3.75);
    assert.match(product.getCell("M").formula!, /'Продажи за период '!/);
    assert.equal(main.pageSetup.orientation, "landscape");
    assert.equal(main.pageSetup.paperSize, 9);
    assert.equal(main.views[0]?.state, "frozen");
    assert.equal(main.views[0]?.ySplit, 1);
    assert.equal(main.getColumn(4).hidden, true);
    const footer = namedRow(main, "ИТОГО");
    assertBodyFilter(main, 14, n);
    const sold = namedRow(source, row.name);
    assert.equal(sold.getCell("D").value, 12);
    assert.equal(sold.getCell("E").value, 120);
    assert.equal(namedRow(source, "ИТОГО").number, footer.number);
    assertBodyFilter(source, 5, sold.number);
  }
});

test("sample exports keep product labels independent of shops and withhold mixed-unit quantity totals", async () => {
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
  const main = workbook.getWorksheet("рассчет оборачиваемости ")!;
  assert.ok(namedRow(main, row.name).number < namedRow(main, "Другой товар").number);
  const salesSheet = workbook.getWorksheet("Продажи за период ")!;
  const footer = namedRow(salesSheet, "ИТОГО");
  assert.equal(footer.getCell(4).value, null);
  assert.equal(footer.getCell(5).value, 240);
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

test("every workbook profile and mode ends its main table with server totals outside the filter", async () => {
  for (const profile of ["sample", "summary", "full"] as const) for (const mode of ["quantity", "money", "both"] as const) {
    const report = fixture(mode);
    report.params.profile = profile;
    const workbook = await load(report);
    const main = workbook.worksheets[0];
    const footer = profile === "sample" ? namedRow(main, "ИТОГО") : main.lastRow!;
    assert.equal(footer.getCell(profile === "sample" ? 2 : 7).value, "ИТОГО");
    if (profile === "sample") {
      assert.equal(footer.getCell(12).value, 3);
      assert.equal(footer.getCell(11).result, 0.8);
      assert.equal(footer.getCell(14).result, 3.75);
      assert.equal(footer.getCell(5).result, mode === "money" ? 50 : 5);
      assert.equal(namedRow(workbook.worksheets[1], "ИТОГО").getCell(2).value, "ИТОГО");
      assertBodyFilter(main, 14, namedRow(main, row.name).number);
      assert.ok(filterEnd(main) < footer.number);
    } else {
      assert.equal(main.autoFilter, `A4:${main.getColumn(main.columnCount).letter}${footer.number - 1}`);
    }
  }
});

test("sample footer recomputes coefficient 2.5 and never looks up a product named ИТОГО", async () => {
  const report = fixture("quantity");
  report.params.profile = "sample";
  report.rows = [
    { ...row, name: "ИТОГО", key: "one", sku: "one", averageQty: 10, periodSales: { ...sales, quantity: 10 }, turnoverQty: 1 },
    { ...row, name: "Other", key: "two", sku: "two", averageQty: 30, periodSales: { ...sales, quantity: 90 }, turnoverQty: 3 }
  ];
  report.totals.overall = { ...report.totals.overall, openingQty: 20, closingQty: 40, averageQty: 40,
    periodSales: { ...sales, quantity: 100 }, turnoverQty: 2.5, turnoverQtyDays: 1.2,
    daily: row.daily.map((d, index) => ({ ...d, quantity: [20, 50, 40][index] })) };
  const main = (await load(report)).getWorksheet("рассчет оборачиваемости")!;
  const product = main.getRows(2, filterEnd(main) - 1)!.find(candidate => candidate.getCell("B").value === "ИТОГО");
  assert.ok(product, "the real product ИТОГО remains inside the filter and separate from the footer");
  const footer = namedRow(main, "ИТОГО"), number = footer.number;
  assert.equal(footer.getCell("J").result, 40);
  assert.equal(footer.getCell("K").result, 2.5);
  assert.equal(footer.getCell("L").value, 3);
  assert.equal(footer.getCell("M").result, 100);
  assert.equal(footer.getCell("N").result, 1.2);
  assert.match(footer.getCell("M").formula!, new RegExp(`'Продажи за период '!D${number}\\b`));
  assert.match(product.getCell("M").formula!, /'Продажи за период '!/);
});

test("coefficient fills and conditional rules cover data and totals, not turnover days", async () => {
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
    const bytes = await workbookBytes(report, profile === "sample" ? "turnover-coefficient-colors.xlsx" : undefined);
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
    for (const [coefficient, days] of columns) {
      for (let i = 0; i < values.length; i++) {
        const cell = products[i].getCell(coefficient);
        assert.equal((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb, colors[i]);
        assert.equal((products[i].getCell(days).fill as ExcelJS.FillPattern)?.fgColor?.argb, undefined);
      }
      const footer = profile === "sample" ? namedRow(main, "ИТОГО") : main.lastRow!;
      assert.equal((footer.getCell(coefficient).fill as ExcelJS.FillPattern).fgColor?.argb, "FFFFEDD5");
      const letter = main.getColumn(coefficient).letter;
      if (profile === "sample") {
        assert.match(xml, new RegExp(`sqref="${letter}${first}:${letter}${products.at(-1)!.number}"`));
        for (const total of compactTotals(main).totals) {
          assert.equal(total.row.getCell(coefficient).value, null, "subtotal rows must not manufacture a coefficient");
        }
        assert.match(xml, new RegExp(`sqref="${letter}${footer.number}(?::${letter}${footer.number})?"`));
      } else {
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

test("standard store projection preserves incomplete opt-in and never restores unavailable population totals", async () => {
  const report = fixture("quantity");
  Object.assign(report.params, { profile: "summary", sort: "name" });
  report.rows.push({ ...row, key: "missing", name: "Не рассчитан", turnoverQtyDays: null });
  const workbook = await load(report);
  const main = workbook.getWorksheet("рассчет оборачиваемости")!;
  assert.equal(sheetValues(main).includes("Не рассчитан"), false);
  assert.equal(namedRow(main, "ИТОГО").getCell(14).value, null);
  assert.equal(namedRow(main, "ИТОГО").getCell(11).value, null);
  report.params.includeIncomplete = true;
  const complete = (await load(report)).getWorksheet("рассчет оборачиваемости")!;
  assert.equal(namedRow(complete, "Не рассчитан").getCell(15).result, "n/a");
  assert.equal(namedRow(complete, "ИТОГО").getCell(14).result, 12);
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
      assert.equal(namedRow(main, "ИТОГО").getCell(13).value, null, "stale population totals must be withheld");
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

test("already-filtered server totals survive writer projection and an all-filtered raw DTO never invents zero", async () => {
  for (const profile of ["sample", "summary", "full"] as const) {
    const report = fixture("both");
    report.params.profile = profile;
    report.excludedIncompleteRows = 4;
    report.totals.overall.periodSales = { ...sales, quantity: 99, cost: 990 };
    const book = await load(report);
    const main = profile === "sample" ? book.worksheets[0] : book.getWorksheet("Оборачиваемость")!;
    const salesColumn = profile === "sample" ? 13 : profile === "summary" ? 12 : 13;
    assert.equal(profile === "sample" ? namedRow(main, "ИТОГО").getCell(salesColumn).result : main.lastRow!.getCell(salesColumn).value, 99);
    report.rows = [{ ...row, turnoverQtyDays: null, turnoverCostDays: null }];
    const empty = await load(report);
    const emptyMain = profile === "sample" ? empty.worksheets[0] : empty.getWorksheet("Оборачиваемость")!;
    const emptyFooter = profile === "sample" ? namedRow(emptyMain, "ИТОГО") : emptyMain.lastRow!;
    assert.equal(emptyFooter.getCell(salesColumn).value, null);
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
    const salesColumn = profile === "sample" ? 13 : profile === "summary" ? 12 : 13;
    if (profile === "sample") {
      assert.equal(namedRow(main, "ИТОГО · л").getCell(salesColumn).result, 12);
      assert.equal(namedRow(main, "ИТОГО").getCell(salesColumn).value, null);
      const source = book.worksheets[1];
      assert.equal(namedRow(source, "ИТОГО").getCell(5).value, 120);
      assert.equal(namedRow(source, "ИТОГО · л").getCell(5).value, null);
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
  const [sheet, source] = (await load(report, "turnover-unavailable-formulas.xlsx")).worksheets;
  const unknown = namedRow(sheet, "Unavailable financial row");
  assert.equal(unknown.getCell(4).value, null);
  assert.equal(unknown.getCell(5).result ?? "", "", "a blank endpoint is not a numeric half-zero");
  assert.match(unknown.getCell(5).formula!, new RegExp(`ISNUMBER\\(D${unknown.number}\\)`));
  for (const col of [9, 10, 11, 13, 14]) assert.equal(unknown.getCell(col).result, "n/a");
  assert.equal(namedRow(source, "Unavailable financial row").getCell(5).value, "n/a");
  const footer = namedRow(sheet, "ИТОГО");
  const n = footer.number;
  assert.match(footer.getCell(11).formula!, new RegExp(`ISNUMBER\\(M${n}\\),ISNUMBER\\(J${n}\\),M${n}>=0,J${n}>0`));
  assert.match(footer.getCell(14).formula!, new RegExp(`ISNUMBER\\(K${n}\\),K${n}>0`));
  assert.equal(footer.getCell(11).result, 0.8);
  assert.equal(footer.getCell(14).result, 3.75);
});

test("standard sections share actual calculation and sales row positions without renaming homonymous products", async () => {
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
  const [main, salesSheet] = (await load(report, "turnover-standard-homonyms.xlsx")).worksheets;
  const dataRows: number[] = [];
  main.eachRow(r => { if (r.getCell(3).value === "=Один товар") dataRows.push(r.number); });
  assert.equal(dataRows.length, 3);
  assert.ok(dataRows.every(number => number <= filterEnd(main)));
  for (const [index, number] of dataRows.entries()) {
    const quantity = [11, 22, 33][index];
    assert.equal(main.getCell(`C${number}`).type, ExcelJS.ValueType.String);
    for (const sheet of [main, salesSheet]) {
      assert.deepEqual((sheet.getRow(number).values as ExcelJS.CellValue[]).slice(1, 5),
        ["Одинаковый магазин", "Пиво", "=Один товар", "л"]);
    }
    assert.equal(salesSheet.getCell(`E${number}`).value, quantity);
    assert.equal(salesSheet.getCell(`F${number}`).value, quantity * 10);
    assert.match(main.getCell(`N${number}`).formula!, /'Продажи за период '!/);
    assert.deepEqual([10, 12, 14, 15].map(col => main.getRow(number).getCell(col).result),
      [30, quantity / 15, quantity, 45 / quantity]);
  }
  for (const sheet of [main, salesSheet]) {
    const { totals } = compactTotals(sheet);
    const categories = totals.filter(total => total.scope === categorySubtotal);
    assert.deepEqual(categories.map(total => [total.group, cached(total.quantity)]),
      [["Пиво", "11 л"], ["Пиво", "22 л"], ["Пиво", "33 л"]],
      "same-named categories are scoped by their keys, not display text");
    const stores = totals.filter(total => total.scope === storeSubtotal);
    assert.deepEqual(stores.map(total => [total.store, cached(total.quantity)]),
      [["Одинаковый магазин", "33 л"], ["Одинаковый магазин", "33 л"]],
      "same-named stores stay distinct; filter totals reflect body rows, not server store totals");
    if (sheet === salesSheet) {
      assert.deepEqual(categories.map(total => cached(total.cost!)), [110, 220, 330]);
      assert.deepEqual(stores.map(total => cached(total.cost!)), [330, 330]);
    }
    assert.deepEqual(sheet.getRows(2, filterEnd(sheet) - 1)!
      .filter(candidate => candidate.getCell(3).value === null && candidate.getCell(1).value !== null)
      .map(candidate => [candidate.getCell(1).value, candidate.getCell(2).value, candidate.getCell(5).value]),
    [["Одинаковый магазин", null, null], ["Одинаковый магазин", "Пиво", null], ["Одинаковый магазин", "Пиво", null],
      ["Одинаковый магазин", null, null], ["Одинаковый магазин", "Пиво", null]]);
  }
  const footer = namedRow(main, "ИТОГО");
  assert.equal(footer.getCell("N").result, 12);
  assert.match(footer.getCell("N").formula!, new RegExp(`'Продажи за период '!E${footer.number}\\b`));
  assert.equal(namedRow(salesSheet, "ИТОГО").getCell("F").value, 120);
});

test("standard section identities keep real and unknown groups separate without store sections in network exports", async () => {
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
    for (const sheet of workbook.worksheets) {
      const body = sheet.getRows(1, filterEnd(sheet))!;
      const values = body.flatMap(row => row.values as ExcelJS.CellValue[]);
      const groupColumn = profile === "summary" ? 2 : 1;
      const groups: string[] = [], products: string[] = [];
      for (const r of sheet.getRows(2, filterEnd(sheet) - 1)!) {
        const group = r.getCell(groupColumn).value, product = r.getCell(groupColumn + 1).value;
        if (product === null && typeof group === "string") groups.push(group);
        else if (typeof product === "string" && !product.startsWith("Итого по ")) products.push(product);
      }
      assert.equal(groups.filter(value => value === "Без группы").length, 3);
      assert.ok(groups.includes("Группа без названия"));
      assert.equal(values.includes("Магазин"), profile === "summary");
      assert.equal(values.includes("Магазин не определён"), profile === "summary");
      assert.deepEqual(products, ["А", "Б", "В", "Я"]);
      const sums = compactTotals(sheet).totals;
      assert.equal(sums.filter(total => total.scope === categorySubtotal && total.group === "Без группы").length, 3);
      assert.equal(sums.filter(total => total.scope === storeSubtotal).length, profile === "sample" ? 0 : 2);
      assert.equal(values.includes("g1"), false);
    }
    const main = workbook.getWorksheet("рассчет оборачиваемости")!;
    const coefficient = namedRow(main, "В").getCell(profile === "summary" ? 12 : 11);
    assert.equal(coefficient.result, "n/a");
    assert.equal((coefficient.fill as ExcelJS.FillPattern)?.fgColor?.argb, undefined);
    report.rows = [];
    const empty = await load(report);
    for (const sheet of empty.worksheets) {
      assert.equal(sheetValues(sheet).includes("Без группы"), false);
      const { totals, grand } = compactTotals(sheet);
      assert.equal(totals.length, 1);
      assert.match(grand.label, / · Нет позиций$/u);
      assert.ok(!cached(grand.quantity));
    }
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

test("standard shops freeze context on both sheets and hide only the calculation's contiguous daily columns", async () => {
  for (const mode of ["quantity", "money", "both", undefined] as const) {
    const report = fixture(mode);
    Object.assign(report.params, { profile: "summary", groupBy: "sku", sort: "name" });
    const workbook = await load(report);
    assert.deepEqual(workbook.worksheets.map(sheet => sheet.name),
      [mode === "money" ? "рассчет оборачиваемости " : "рассчет оборачиваемости", "Продажи за период "]);
    const [main, salesSheet] = workbook.worksheets;
    for (const sheet of [main, salesSheet]) {
      assert.deepEqual((sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1, 5), ["Магазин", "Группа", "Номенклатура", "Ед. учёта"]);
      assert.deepEqual((namedRow(sheet, row.name).values as ExcelJS.CellValue[]).slice(1, 5), ["Магазин", "Пиво", row.name, "л"]);
      assert.equal(sheet.views[0]?.state, "frozen");
      assert.equal(sheet.views[0]?.xSplit, 3);
      assert.equal(sheet.views[0]?.ySplit, 1);
    }
    for (let col = 1; col <= 15; col++) assert.equal(main.getColumn(col).hidden, col >= 5 && col <= 9);
    assert.equal(salesSheet.getColumn(5).hidden, false);
    assert.deepEqual((salesSheet.getRow(1).values as ExcelJS.CellValue[]).slice(5, 7), ["Кол-во", "Продажи за период по себестоимости, ₸"]);
  }
});

test("standard sales sheets retain server group order rather than sorting product names independently", async () => {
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
  const [main, salesSheet] = (await load(report)).worksheets;
  const dataRows: number[] = [];
  const products = new Set(report.rows.map(product => product.name));
  main.eachRow(r => { if (products.has(String(r.getCell(3).value))) dataRows.push(r.number); });
  assert.equal(dataRows.length, 104);
  assert.deepEqual(dataRows.map(n => main.getCell(`C${n}`).value), report.rows.map(product => product.name));
  assert.deepEqual(dataRows.map(n => salesSheet.getCell(`C${n}`).value), report.rows.map(product => product.name));
  for (const n of dataRows) assert.match(main.getCell(`N${n}`).formula!, /'Продажи за период '!/);
  assert.deepEqual(dataRows.map(n => main.getCell(`N${n}`).result), Array.from({ length: 104 }, (_, i) => i + 1));
});

test("standard stock formulas retain signed endpoints and count only in-stock days", async () => {
  const report = fixture("both");
  report.params.profile = "sample";
  const daily = row.daily.map((day, index) => ({ ...day, quantity: [0, 20, -4][index]!, stockCost: [0, 200, -40][index]! }));
  report.rows = [{ ...row, daily, averageQty: 20, averageCost: 200,
    turnoverQty: 0.6, turnoverCost: 0.6, turnoverQtyDays: 5, turnoverCostDays: 5 }];
  const [sheet] = (await load(report, "turnover-availability-formulas.xlsx")).worksheets;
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
  const [main, source] = (await load(report)).worksheets;
  const product = namedRow(main, row.name);
  assert.deepEqual([9, 10, 11, 13, 14].map(col => product.getCell(col).result), [0, 0, "n/a", 12, "n/a"]);
  assert.equal(namedRow(source, row.name).getCell(5).value, -15);
  assert.match(product.getCell(11).formula!, new RegExp(`M${product.number}>=0,J${product.number}>0`));
  assert.match(product.getCell(14).formula!, new RegExp(`ISNUMBER\\(K${product.number}\\),K${product.number}>0`));
});
