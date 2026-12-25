import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import type { TurnoverRow } from "../src/services/turnover-types.js";
import {
  sales,
  row,
  fixture,
  load,
  sheetValues,
  namedRow,
  calculationQtyHeader,
  headerColumn,
  cached,
  filterEnd,
  storeSubtotal,
  visibleSubtotal,
  emptyAmount,
  stockCostHeader,
  calculationCostHeader,
  excessHeader,
  notCalculated,
  purchaseQtyHeader,
  purchaseCostHeader,
  profitabilityHeader,
  retailHeader,
  idleTableTitle,
  moneyFormat,
  standardSheet,
  productCell,
  totalsGrid,
  filterFixture
} from "./turnover-workbook-helpers.js";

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
    for (let col = 1; col <= (mode === "money" ? 15 : 18); col++) assert.equal(sheet.getColumn(col).hidden,
      mode === "money" ? col >= 5 && col <= 9 : col >= 10 && col <= 14);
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
  assert.deepEqual(dataRows.map(n => cached(sheet.getCell(`E${n}`))), Array.from({ length: 104 }, (_, i) => i + 1));
});

test("standard stock formulas retain signed endpoints and count only in-stock days", async () => {
  const report = fixture("both");
  report.params.profile = "sample";
  const daily = row.daily.map((day, index) => ({ ...day, quantity: [0, 20, -4][index]!, stockCost: [0, 200, -40][index]! }));
  report.rows = [{ ...row, daily, averageQty: 20, averageCost: 200,
    turnoverQty: 0.6, turnoverCost: 0.6, turnoverQtyDays: 5, turnoverCostDays: 5 }];
  const [sheet] = (await load(report, "turnover-end-availability-formulas.xlsx")).worksheets;
  const product = namedRow(sheet, row.name);
  assert.deepEqual([9, 13].map(col => product.getCell(col).value), [0, -4]);
  assert.deepEqual([10, 12, 14, 15, 18].map(col => product.getCell(col).result), [0, -2, 20, 20, 5]);
  assert.equal(product.getCell("Q").value, 3);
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
  assert.deepEqual([14, 15, 16, 4, 18].map(col => cached(product.getCell(col))), [0, 0, "n/a", 12, "n/a"]);
  assert.equal(cached(productCell(product, calculationCostHeader)), -15);
  assert.match(product.getCell(16).formula!, new RegExp(`D${product.number}>=0,O${product.number}>0`));
  assert.match(product.getCell(18).formula!, new RegExp(`ISNUMBER\\(P${product.number}\\),P${product.number}>0`));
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

test("standard products show purchase and a profitability formula that is blank without a positive purchase or a known retail amount", async () => {
  const report = fixture("quantity");
  Object.assign(report.params, { profile: "sample", sort: "name" });
  const exactCost = "9007199254740993.99";
  const item = (name: string, purchaseQty: number | null, purchaseCost: number | null, extra: Partial<TurnoverRow> = {}): TurnoverRow =>
    ({ ...row, key: name, name, purchaseQty, purchaseCost, ...extra });
  report.rows = [
    item("Прибыль", 4, 100), item("Убыток", 1.5, 200), item("Без закупа", 0, 0), item("Закуп неизвестен", null, null),
    item("Розница неизвестна", 2, 100, { periodSales: { ...sales, revenue: null } }),
    item("Частичные продажи", 2, 100, { periodSales: { ...sales, cost: null },
      daily: row.daily.map((day, i) => i === 0 ? day : { ...day, salesCost: null }) }),
    item("Точный закуп", 1, Number(exactCost), { exact: { purchaseCost: exactCost } })
  ];
  const sheet = standardSheet(await load(report));
  const cell = (name: string, header: string) => productCell(namedRow(sheet, name), header);
  const order = (sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1, 22);
  const unit = order.indexOf("Ед. учёта");
  assert.deepEqual(order.slice(unit + 1, unit + 6), [calculationQtyHeader, retailHeader, purchaseQtyHeader, purchaseCostHeader, profitabilityHeader],
    "everything the profitability needs stands together, right after the product");
  assert.deepEqual(order.slice(-3), [stockCostHeader, calculationCostHeader, excessHeader]);
  assert.match(JSON.stringify(sheet.getRow(1).getCell(headerColumn(sheet, profitabilityHeader)).note) ?? "",
    /\(Сумма продаж − Сумма закупа\) \/ Сумма закупа × 100\. Если закупа за период не было — пусто/u);

  const profit = cell("Прибыль", profitabilityHeader);
  assert.equal(profit.type, ExcelJS.ValueType.Formula);
  assert.match(profit.formula!, /^IF\(AND\(ISNUMBER\([A-Z]+\d+\),ISNUMBER\([A-Z]+\d+\),[A-Z]+\d+>0\),\([A-Z]+\d+-[A-Z]+\d+\)\/[A-Z]+\d+\*100,""\)$/u);
  assert.equal(profit.numFmt, profitFormat);
  assert.equal(cached(profit), 80);
  assert.equal(cell("Прибыль", retailHeader).value, 180);
  assert.equal(cell("Прибыль", retailHeader).numFmt, moneyFormat);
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
  assert.equal(cell("Розница неизвестна", retailHeader).value, null);
  assert.ok(!cached(cell("Розница неизвестна", profitabilityHeader)), "an unknown retail amount is not zero");
  assert.equal(cached(cell("Частичные продажи", profitabilityHeader)), 80, "an unknown sales cost does not matter for profitability");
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
  assert.equal(profits[0], 50);
  assert.equal(profits[1], emptyAmount, "a zero purchase total has no percentage");
  assert.equal(profits[2], 50);
  assert.equal(profits[3], 20);
  assert.equal(profits[4], 20);
  assert.equal(profits[5], 40, "(21000 − 15000) / 15000 × 100, not (50 + 20) / 2");
  const grand = totals.at(-1)!;
  assert.equal(grand.profit.type, ExcelJS.ValueType.Formula);
  assert.doesNotMatch(grand.profit.formula!, /AVERAGE/u);
  assert.match(grand.profit.formula!, /SUMIFS/u);
  const retail = headerColumn(sheet, retailHeader), purchaseQty = headerColumn(sheet, purchaseQtyHeader);
  assert.deepEqual(totals.map(total => cached(total.row.getCell(retail))), [15000, 0, 15000, 6000, 6000, 21000]);
  assert.deepEqual([...grand.units].map(([unit, line]) => [unit, cached(line.getCell(purchaseQty))]), [["кг", "4"], ["шт", "3"]],
    "purchase quantity is totalled per unit, never across units");
  assert.equal(grand.row.getCell(purchaseQty).value, null);
});

test("standard totals mark partial purchases and keep exact purchase sums", async () => {
  const edge = standardSheet(await load(filterFixture("summary", true)));
  const { totals } = totalsGrid(edge, ["кг", "шт"]);
  const grand = totals.at(-1)!, pavlodar = totals.at(-2)!;
  assert.equal(cached(grand.purchase), "Частично: 15\u00a0000,00\u00a0₸");
  assert.equal(cached(grand.profit), "Частично: 40,00%", "only products with both retail amount and purchase known are compared");
  assert.equal(cached(pavlodar.purchase), "Частично: 5\u00a0000,00\u00a0₸");
  assert.equal(cached(pavlodar.profit), "Частично: 20,00%");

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
