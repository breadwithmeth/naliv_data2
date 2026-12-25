import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { complete, item, fixture, load, table, diagnostics } from "./marketing-compensation-workbook-fixture.js";

const headings = ["Магазин", "Акция", "Период расчёта", "Штрихкод", "Товар", "Цена за единицу, ₸", "Процент",
  "Компенсация на единицу, ₸", "Нетто количество", "Компенсация, ₸", "Основание цены", "Статус"];

test("compensation XLSX is one filterable table: a row is a shop, an activity and a product", async () => {
  const workbook = await load(fixture());
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Компенсации", "Диагностика"]);
  const { sheet, labels, body, lines, overall, stores, activities, text } = table(workbook);
  assert.deepEqual(labels, headings);
  assert.deepEqual(lines.map(line => headings.map(label => line[label])), [
    ["Филиал А", "Маркетинг А", "01.09.2026–15.09.2026", "000123", "=1+1", 631, 0.2, 126.2, 2, 252.4, "Розничная цена до скидки", "Рассчитано"],
    ["Филиал А", "Маркетинг Б", "15.09.2026–30.09.2026", "000123", "=1+1", 800, 0.1, 80, 3, 240, "Розничная цена до скидки", "Рассчитано"],
    ["Филиал Б", "Маркетинг А", "01.09.2026–15.09.2026", "000123", "=1+1", 631, 0.2, 126.2, -1, -126.2, "Розничная цена до скидки", "Возврат"]
  ]);
  for (const row of body) for (const column of [4, 5]) assert.equal(row.getCell(column).type, ExcelJS.ValueType.String);
  assert.equal(sheet.autoFilter, "A1:N4", "hidden shop and activity numbers are sorted together with their rows");
  for (const column of [13, 14, 15]) assert.equal(sheet.getColumn(column).hidden, true);
  assert.deepEqual([sheet.views[0]?.state, sheet.views[0]?.ySplit], ["frozen", 1]);
  assert.equal((sheet.model as { merges?: string[] }).merges?.some(range => Number(/\d+/.exec(range)![0]) <= 4) ?? false, false, "no merged cells inside the table");
  assert.deepEqual(overall, ["ИТОГО", 3, 366.2, ""]);
  assert.deepEqual(stores, [["Филиал А", 2, 492.4, ""], ["Филиал Б", 1, -126.2, ""]]);
  assert.deepEqual(activities, [["Маркетинг А", 2, 126.2, ""], ["Маркетинг Б", 1, 240, ""]]);
  assert.match(text, /Период расчёта: 01\.09\.2026–30\.09\.2026/);
  assert.doesNotMatch(text + JSON.stringify(lines), /activity-a|branch-a|отличается от суммы строк/);
});

test("price basis and percentage follow the returned mode and every retail replacement is marked", async () => {
  const report = fixture();
  report.activities = [report.activities[0]];
  const [sale, returned] = report.activities[0].branches;
  sale.rows = [item({ price: 600, discountPct: 25, unitCompensation: 150, compensation: 300 })];
  returned.rows = [item({ price: 500, discountPct: 25, unitCompensation: 125, quantity: -1, compensation: -125, retailFallback: true })];
  sale.totals = complete(300);
  returned.totals = complete(-125);
  report.activities[0].totals = report.totals = complete(175);
  report.calculationMode = "purchase-title";
  const workbook = await load(report);
  const { lines, overall, text } = table(workbook);
  assert.deepEqual(lines.map(line => [line["Цена за единицу, ₸"], line["Процент"], line["Компенсация, ₸"], line["Основание цены"]]),
    [[600, 0.25, 300, "Цена поступления"], [500, 0.25, -125, "Розничная замена"]]);
  assert.equal(overall![2], 175);
  assert.match(text, /Цена поступления и процент из названия акции/);
  assert.match(text, /нет подтверждённой цены поступления.*розничная цена.*процент из правила/i);
  const contexts = diagnostics(workbook).filter(row => row.getCell(6).text === "row_context");
  assert.equal(contexts.length, 2);
  assert.match(contexts[0]!.getCell(7).text, /поступлен.*названия акции/i);
  assert.match(contexts[1]!.getCell(7).text, /Розничная замена/);
  assert.doesNotMatch(table(await load(fixture())).text, /нет подтверждённой цены поступления/i);
});

test("a report total that differs from the listed rows is stated, not silently replaced", async () => {
  const report = fixture();
  report.totals = complete(777);
  const { overall, text } = table(await load(report));
  assert.equal(overall![2], 366.2, "the total under the table always equals its visible rows");
  assert.match(text, /Итог отчёта — 777,00 ₸ — отличается от суммы строк/);
});

test("unknown amounts stay text, real zeros stay numbers and totals are marked as partial", async () => {
  const report = fixture();
  report.includeIncomplete = true;
  const branch = report.activities[0].branches[0];
  branch.rows.push(item({
    itemKey: "missing", name: "Недостающие данные", barcode: null, price: null, discountPct: null,
    unitCompensation: null, quantity: null, compensation: null,
    issues: [{ code: "missing_sources", message: "Недостаточно исходных данных" }]
  }), item({ itemKey: "zero", name: "Нулевые данные", barcode: "000000", price: 0, discountPct: 0, unitCompensation: 0, quantity: 0, compensation: 0 }));
  branch.totals = { compensation: null, knownCompensation: 252.4, incompleteRows: 1 };
  report.activities[0].totals = { compensation: null, knownCompensation: 126.2, incompleteRows: 1 };
  report.totals = { compensation: null, knownCompensation: 366.2, incompleteRows: 1 };
  const { lines, overall, stores } = table(await load(report));
  const amounts = (name: string) => { const line = lines.find(line => line["Товар"] === name)!; return headings.slice(5, 10).map(label => line[label]); };
  assert.deepEqual(amounts("Недостающие данные"), Array(5).fill("Нет данных"));
  assert.equal(lines.find(line => line["Товар"] === "Недостающие данные")!["Статус"], "Нет расчёта");
  assert.deepEqual(amounts("Нулевые данные"), [0, 0, 0, 0, 0]);
  assert.deepEqual(overall, ["ИТОГО", 5, 366.2, "Рассчитанная часть, без суммы: 1"]);
  assert.deepEqual(stores, [["Филиал А", 4, 492.4, "Рассчитанная часть, без суммы: 1"], ["Филиал Б", 1, -126.2, ""]]);
});

test("compensation XLSX includes every diagnostic level with keys, dates and formula-safe messages", async () => {
  const report = fixture();
  report.activities[0].name = "=SUM(1,2)";
  report.issues.push({ code: "source_missing", message: "=HYPERLINK(\"https://example.test\")" });
  report.activities[0].issues.push({ code: "duplicate", message: "Activity issue" });
  const branch = report.activities[0].branches[0];
  branch.name = "=HYPERLINK(\"https://example.test\")";
  branch.issues.push({ code: "duplicate", message: "Branch issue" });
  branch.rows[0].issues.push({ code: "duplicate", message: "Row issue" }, { code: "missing_price", message: "Price issue" });
  const workbook = await load(report);
  const { body, stores, activities } = table(workbook);
  const hostile = body.find(row => row.getCell(1).text === branch.name)!;
  for (const column of [1, 2]) assert.equal(hostile.getCell(column).type, ExcelJS.ValueType.String);
  assert.equal(hostile.getCell(12).value, "Нужна проверка");
  assert.ok(stores.some(([label]) => label === branch.name) && activities.some(([label]) => label === "=SUM(1,2)"));
  const details = diagnostics(workbook).filter(row => ["source_missing", "duplicate", "missing_price"].includes(String(row.getCell(6).value)));
  assert.deepEqual(details.map(row => row.getCell(6).value).sort(), ["duplicate", "duplicate", "duplicate", "missing_price", "source_missing"]);
  assert.equal(new Set(details.map(row => row.getCell(1).value)).size, 4);
  const source = details.find(row => row.getCell(6).value === "source_missing")!;
  assert.equal(source.getCell(7).value, "=HYPERLINK(\"https://example.test\")");
  assert.equal(source.getCell(7).type, ExcelJS.ValueType.String);
  const rowIssue = details.find(row => row.getCell(7).value === "Row issue")!;
  assert.ok(rowIssue.getCell(2).text.includes("activity-a"));
  assert.ok(rowIssue.getCell(3).text.includes("branch-a"));
  assert.ok(rowIssue.getCell(4).text.includes("characteristic"));
  for (const date of ["01.09.2026", "15.09.2026"]) assert.ok(rowIssue.getCell(5).text.includes(date));
});

test("equal store names and an unknown store keep separate totals", async () => {
  const report = fixture();
  report.activities[0].branches[1].name = "Филиал А";
  report.activities[0].branches.push({
    ...report.activities[0].branches[0], key: null, name: "Филиал А", rows: [item({ compensation: 0.1 })], totals: complete(0.1)
  });
  const { stores } = table(await load(report));
  assert.deepEqual(stores.map(([label, , sum]) => [label, sum]), [["Филиал А", 0.1], ["Филиал А", 492.4], ["Филиал А", -126.2]]);
});

test("proven inactive blocks are left out while a sale with a full return stays", async () => {
  const report = fixture();
  const [sale] = report.activities[0].branches;
  report.activities[0].branches.push({ ...sale, key: "inactive", name: "Нет движений", hasSales: false, hasReturns: false, rows: [], totals: complete(0) });
  Object.assign(sale.rows[0], { quantity: 0, compensation: 0 });
  Object.assign(sale, { hasReturns: true, totals: complete(0) });
  report.totals = complete(113.8);
  const workbook = await load(report);
  const { lines } = table(workbook);
  assert.ok(!lines.some(line => line["Магазин"] === "Нет движений"));
  assert.deepEqual([lines[0]!["Нетто количество"], lines[0]!["Компенсация, ₸"], lines[0]!["Статус"]], [0, 0, "Рассчитано"]);
  assert.ok(diagnostics(workbook).find(row => row.getCell(6).text === "no_movements")!.getCell(3).text.includes("inactive"));
});

test("sales without a percentage have their own table and never enter the compensation", async () => {
  const report = fixture();
  const [, gift] = report.activities;
  gift.salesOnly = true;
  gift.branches[0].rows = [item({ quantity: 3, price: null, discountPct: null, unitCompensation: null, compensation: null,
    sales: { sold: 5, returned: 2, netAmount: 900 } }), item({ name: "Без суммы", quantity: 1, compensation: null, sales: { sold: 1, returned: 0, netAmount: null } })];
  gift.totals = gift.branches[0].totals = complete(0);
  report.totals = complete(126.2);
  const workbook = await load(report);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Компенсации", "Продажи без процента", "Диагностика"]);
  assert.deepEqual(table(workbook).overall, ["ИТОГО", 2, 126.2, ""]);
  const sales = table(workbook, "Продажи без процента");
  assert.deepEqual(sales.lines.map(line => [line["Магазин"], line["Акция"], line["Продано"], line["Возвраты"], line["Нетто количество"], line["Сумма продаж нетто, ₸"]]),
    [["Филиал А", "Маркетинг Б", 5, 2, 3, 900], ["Филиал А", "Маркетинг Б", 1, 0, 1, "Нет данных"]]);
  assert.deepEqual(sales.overall, ["ИТОГО", 2, 900, "Рассчитанная часть, без суммы: 1"]);
  assert.match(sales.text, /Суммы не входят в компенсацию/);
});

test("an empty report explains itself and states the requested and calculated dates", async () => {
  const report = fixture();
  report.activities = [];
  report.totals = complete(0);
  const empty = table(await load(report));
  assert.deepEqual([empty.lines.length, empty.overall], [0, undefined]);
  assert.match(empty.text, /За выбранный период продаж и возвратов не было/);
  report.coverage = { ...report.coverage, status: "partial", requestedFrom: "2026-08-01", requestedToExclusive: "2026-11-01", from: report.from, toExclusive: report.to };
  const workbook = await load(report);
  const { text } = table(workbook);
  for (const note of [text, workbook.getWorksheet("Диагностика")!.getCell("A2").text]) {
    assert.match(note, /Запрошенный период.*01\.08\.2026–31\.10\.2026/);
    assert.match(note, /Период расчёта.*01\.09\.2026–30\.09\.2026.*Дни вне расчётного периода не включены в суммы/);
  }
  assert.match(text, /За расчётный период продаж и возвратов не было/);
});
