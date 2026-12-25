import assert from "node:assert/strict";
import { test } from "node:test";
import { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import ExcelJS from "exceljs";
import { writeTurnoverWorkbook } from "../src/services/turnover-workbook.js";
import { turnoverCoefficientBand } from "../src/services/turnover-domain.js";
import JSZip from "jszip";
import type { TurnoverRow } from "../src/services/turnover-types.js";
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
  storeSubtotal,
  emptyAmount,
  calculationCostHeader,
  calculationQtyHeader,
  excessHeader,
  standardSheet,
  productCell,
  totalsGrid
} from "./turnover-workbook-helpers.js";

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
    const columns = profile === "sample" ? [[16, 18]] : [[14, 15], [21, 22]];
    const products = profile === "sample" ? values.map((_, i) => namedRow(main, `Item ${i}`)) : values.map((_, i) => main.getRow(5 + i));
    const first = products[0].number;
    const colors = [undefined, "FFFEE2E2", "FFFEE2E2", "FFFEE2E2", "FFFEE2E2", "FFFFEDD5", "FFFFEDD5", "FFDCFCE7", "FFDCFCE7"];
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file(`xl/worksheets/sheet${main.id}.xml`)!.async("string");
    if (profile === "sample") assert.match(String(main.getCell("P1").note), /Плохо .* Средне .* Хорошо/);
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
  assert.equal(namedRow(complete, "Без коэффициента").getCell(19).result, "n/a");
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
  assert.equal(unknown.getCell(9).value, null);
  assert.equal(unknown.getCell(10).result ?? "", "", "a blank endpoint is not a numeric half-zero");
  assert.match(unknown.getCell(10).formula!, new RegExp(`ISNUMBER\\(I${unknown.number}\\)`));
  for (const col of [14, 15, 16, 4, 18]) assert.equal(cached(unknown.getCell(col)), "n/a");
  assert.equal(cached(productCell(unknown, calculationCostHeader)), "n/a");
  const ordinary = namedRow(sheet, row.name);
  const n = ordinary.number;
  assert.match(ordinary.getCell(16).formula!, new RegExp(`ISNUMBER\\(D${n}\\),ISNUMBER\\(O${n}\\),D${n}>=0,O${n}>0`));
  assert.match(ordinary.getCell(18).formula!, new RegExp(`ISNUMBER\\(P${n}\\),P${n}>0`));
  assert.equal(ordinary.getCell(16).result, 0.8);
  assert.equal(ordinary.getCell(18).result, 3.75);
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
    assert.deepEqual([15, 17, 5, 19].map(col => cached(product.getCell(col))),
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
    const coefficient = namedRow(sheet, "В").getCell(profile === "summary" ? 17 : 16);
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
