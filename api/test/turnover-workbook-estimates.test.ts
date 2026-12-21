import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import {
  sales,
  row,
  fixture,
  workbookBytes,
  load,
  sheetValues,
  namedRow,
  headerColumn,
  cached,
  filterEnd,
  assertBodyFilter,
  stockCostHeader,
  calculationCostHeader,
  calculationQtyHeader,
  excessHeader,
  notCalculated,
  profitabilityHeader,
  standardSheet,
  productCell,
  assertExcess,
  assertPartialProductCost,
  totalsGrid,
  costEstimateText,
  hasCostEstimateText,
  withStockCostEstimate
} from "./turnover-workbook-helpers.js";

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
    assertBodyFilter(mainSheet, detailsEnd + 12, product.number);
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
  assertBodyFilter(main, 20, namedRow(main, noCost.name).number);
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
  assert.equal(cached(productCell(valuedProduct, profitabilityHeader)), 800);
  assert.ok(!cached(productCell(namedRow(main, noCost.name), profitabilityHeader)), "partial sales cost gives no row percentage");
  assert.equal(cached(grand.profit), "Частично: 800,00%", "the unvalued product is left out of both sides of the ratio");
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
