import assert from "node:assert/strict";
import { test } from "node:test";
import { Writable } from "node:stream";
import ExcelJS from "exceljs";
import { writeTurnoverWorkbook } from "../src/services/turnover-workbook.js";
import type { TurnoverRow } from "../src/services/turnover-types.js";
import {
  sales,
  row,
  fixture,
  load,
  sheetValues,
  namedRow,
  headerColumn,
  cached,
  filterEnd,
  assertBodyFilter,
  storeSubtotal,
  visibleSubtotal,
  emptyAmount,
  stockCostHeader,
  calculationCostHeader,
  calculationQtyHeader,
  excessHeader,
  notCalculated,
  purchaseQtyHeader,
  purchaseCostHeader,
  profitabilityHeader,
  retailHeader,
  moneyFormat,
  standardSheet,
  productCell,
  assertExcess,
  totalsGrid,
  filterFixture,
  fractionalQuantity,
  fractionalCost,
  halfCent,
  fractionFixture,
  wideCosts,
  wideTotalsFixture
} from "./turnover-workbook-helpers.js";

test("standard XLSX keeps only products in the filter and one compact totals grid after them", async () => {
  const expected = [
    ["Астана", "Кофе", 150, 12000, 0, "0 из 1 (0%)", ["3,5", "null"]],
    ["Астана", "Чай", 150, 0, 25, "1 из 1 (100%)", ["null", "0"]],
    ["Астана", storeSubtotal, 300, 12000, 25, "1 из 2 (50%)", ["3,5", "0"]],
    ["Павлодар", "Чай", 150, 4000, 0, "0 из 1 (0%)", ["null", "2,75"]],
    ["Павлодар", storeSubtotal, 150, 4000, 0, "0 из 1 (0%)", ["null", "2,75"]],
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
  const minimumWidths = [26, 28, 44, 13, 16, 24, 16, 24, 20, 11, 11, 11, 11, 11, 24, 19, 19, 19, 19];
  minimumWidths.forEach((width, index) => assert.ok(sheet.getColumn(index + 1).width! >= width, `column ${index + 1} did not shrink`));
  assert.ok(sheet.columns.slice(lastPublic).every(column => column.hidden), "ID and helper columns stay hidden");
  const ids = body.filter(candidate => candidate.hasValues).map(candidate => candidate.getCell(lastPublic + 1).value);
  assert.ok(ids.every(id => id != null && id !== ""));
  assert.equal(new Set(ids).size, 3, "the same tea SKU has different sortable IDs in the two stores");

  const { totals } = totalsGrid(sheet, ["кг", "шт"]);
  assert.deepEqual(totals.map(({ store, label }) => [store, label]), expected.map(columns => columns.slice(0, 2)));
  assert.deepEqual(totals.map(total => total.row.number), [10, 12, 15, 18, 20, 23]);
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

test("standard totals show the turnover of each unit for a category, a shop and the whole report, never for money", async () => {
  const sheet = standardSheet(await load(filterFixture()));
  const { totals, grand } = totalsGrid(sheet, ["кг", "шт"]);
  const at = (line: ExcelJS.Row, label: string) => cached(line.getCell(headerColumn(sheet, label)));
  const ratios = (line: ExcelJS.Row) => ["28.09.", "28.09. / 2", "29.09.", "30.09. / 2", "30.09.", "Сумма остатков за период",
    "Средний товарный запас", "Коэффициент оборачиваемости", "Дней в периоде", "Дни оборота"].map(label => at(line, label));
  const [coffee, , astana, , pavlodar] = totals;
  assert.deepEqual(ratios(coffee!.units.get("кг")!), [10, 5, 15, 10, 20, 30, 15, 3.5 / 15, 3, 45 / 3.5]);
  assert.deepEqual(ratios(astana!.units.get("шт")!), [10, 5, 15, 10, 20, 30, 15, 0, 3, emptyAmount], "no sales: zero turnover, no days");
  assert.deepEqual([...pavlodar!.units.keys()], ["шт"], "a shop lists only its own units");
  // Two shops hold pieces: daily stock adds up first, the ratio follows from the sums.
  assert.deepEqual(ratios(grand.units.get("шт")!), [20, 10, 30, 20, 40, 60, 30, 2.75 / 30, 3, 90 / 2.75]);
  for (const { row: moneyRow } of totals) {
    for (const label of ["Коэффициент оборачиваемости", "Дни оборота", "Средний товарный запас"]) assert.equal(at(moneyRow, label), null);
  }

  const unknown = filterFixture();
  unknown.rows[2]!.daily = unknown.rows[2]!.daily.map((day, i) => i === 1 ? { ...day, quantity: null } : day);
  const partial = standardSheet(await load(unknown));
  const pieces = totalsGrid(partial, ["кг", "шт"]).grand.units.get("шт")!;
  const value = (label: string) => cached(pieces.getCell(headerColumn(partial, label)));
  assert.deepEqual([value("Средний товарный запас"), value("Коэффициент оборачиваемости"), value(calculationQtyHeader)],
    [notCalculated, emptyAmount, "2,75"], "an unknown day leaves the average unknown instead of counting as zero");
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
  assert.equal(grand.row.number, 17, "three scopes of two unit rows and one money row, without padding");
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
  assert.equal(product.getCell("O").type, ExcelJS.ValueType.Formula);
  assert.equal(product.getCell("O").result, 13.3333333333333);
  assert.match(product.getCell("P").formula!, new RegExp(`D${product.number}/O${product.number}`));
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
      ["Группа", "Номенклатура", "Ед. учёта", ...(money ? [] : [calculationQtyHeader, retailHeader, purchaseQtyHeader, purchaseCostHeader, profitabilityHeader]), "28.09.", "28.09. / 2", "29.09.", "30.09. / 2", "30.09.",
        money ? "Сумма остатков за период, ₸" : "Сумма остатков за период",
        money ? "Средний товарный запас, ₸" : "Средний товарный запас",
        "Коэффициент оборачиваемости", "Дней в периоде", ...(money ? [calculationCostHeader] : []), "Дни оборота",
        ...(money ? [] : [stockCostHeader, calculationCostHeader, excessHeader])]);
    const product = namedRow(main, row.name);
    const n = product.number;
    assert.equal(n, 2, "the product follows the original column headings directly");
    assert.equal(product.getCell("C").value, "л");
    assert.equal(product.getCell("B").value, "=1+1");
    assert.equal(product.getCell("B").type, ExcelJS.ValueType.String);
    const at = (label: string) => product.getCell(headerColumn(main, label));
    const [start, startHalf, endHalf, end] = money ? ["D", "E", "G", "H"] : ["I", "J", "L", "M"];
    assert.equal(product.getCell(start!).value, money ? 100 : 10);
    assert.deepEqual(product.getCell(startHalf!).value, { formula: `IF(ISNUMBER(${start}${n}),${start}${n}/2,"")`, result: money ? 50 : 5 });
    assert.deepEqual(product.getCell(endHalf!).value, { formula: `IF(ISNUMBER(${end}${n}),${end}${n}/2,"")`, result: money ? 100 : 10 });
    assert.equal(at(money ? "Сумма остатков за период, ₸" : "Сумма остатков за период").result, money ? 300 : 30);
    assert.equal(at(money ? "Средний товарный запас, ₸" : "Средний товарный запас").result, money ? 150 : 15);
    assert.equal(at("Коэффициент оборачиваемости").result, 0.8);
    assert.equal(at("Дней в периоде").value, 3);
    assert.equal(cached(at(money ? calculationCostHeader : calculationQtyHeader)), money ? 120 : 12);
    assert.equal(at("Дни оборота").result, 3.75);
    if (!money) {
      assert.deepEqual([retailHeader, purchaseQtyHeader, purchaseCostHeader, profitabilityHeader].map(label => cached(at(label))), [180, 4, 100, 80]);
      assert.equal(cached(at(stockCostHeader)), 150);
      assert.equal(cached(at(calculationCostHeader)), 120);
      const excess = at(excessHeader);
      assert.equal(excess.type, ExcelJS.ValueType.Number, "product excess is static, not an Excel formula");
      assertExcess(excess, 80);
      assert.equal(main.getRow(1).getCell(headerColumn(main, excessHeader)).note, "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0");
    }
    assert.equal(main.pageSetup.orientation, "landscape");
    assert.equal(main.pageSetup.paperSize, 9);
    assert.equal(main.views[0]?.state, "frozen");
    assert.equal(main.views[0]?.ySplit, 1);
    assert.equal(main.getColumn(start!).hidden, true);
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
