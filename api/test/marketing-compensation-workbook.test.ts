import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { complete, item, fixture, load, rows, values, unavailable, noteText } from "./marketing-compensation-workbook-fixture.js";

test("compensation XLSX starts with a compact store-first summary and preserves price-group details", async () => {
  const workbook = await load(fixture());
  assert.deepEqual(workbook.worksheets.map(s => s.name), ["Компенсации", "Детализация", "Корректировки", "Диагностика"]);
  const summary = workbook.getWorksheet("Компенсации")!;
  const detail = workbook.getWorksheet("Детализация")!;
  const corrections = workbook.getWorksheet("Корректировки")!;
  assert.deepEqual(values(summary.getRow(3)), [
    "Магазин", "Акция", "Период расчёта", "Статус", "Компенсация, ₸", "Рассчитанная часть, ₸", "Подробности"
  ]);
  const blocks = rows(summary).filter(row => ["Маркетинг А", "Маркетинг Б"].includes(row.getCell(2).text));
  assert.deepEqual(blocks.map(values), [
    ["Филиал А", "Маркетинг А", "01.09.2026–15.09.2026", "Рассчитано", 252.4, null, "Детализация"],
    ["Филиал А", "Маркетинг Б", "15.09.2026–30.09.2026", "Рассчитано", 240, null, "Детализация"],
    ["Филиал Б", "Маркетинг А", "01.09.2026–15.09.2026", "Возвраты / корректировки", -126.2, null, "Корректировки"]
  ]);
  assert.ok(!rows(summary).some(row => row.getCell(2).value === "=1+1"));
  const visibleSummary = rows(summary).flatMap(values).join(" ");
  assert.doesNotMatch(visibleSummary, /activity-a|branch-a|№ 001|\[2026-|n\/a/);
  assert.match(summary.getRow(2).getCell(1).text, /01\.09\.2026–30\.09\.2026/);
  const items = rows(detail).filter(row => row.getCell(2).value === "=1+1");
  const returned = rows(corrections).filter(row => row.getCell(2).value === "=1+1");
  assert.equal(detail.columnCount, 7);
  assert.equal(items.length, 2);
  assert.equal(returned.length, 1);
  assert.deepEqual(values(items[0]), ["000123", "=1+1", 631, 0.2, 126.2, 2, 252.4]);
  assert.deepEqual(values(items[1]), ["000123", "=1+1", 800, 0.1, 80, 3, 240]);
  assert.deepEqual(values(returned[0]), ["000123", "=1+1", 631, 0.2, 126.2, -1, -126.2]);
  assert.equal(items[0].getCell(1).type, ExcelJS.ValueType.String);
  assert.equal(items[0].getCell(2).type, ExcelJS.ValueType.String);
  assert.ok(noteText(items[0].getCell(2)).includes("characteristic"));
  assert.ok(noteText(items[1].getCell(3)).includes("Цена до скидки из строки продажи/возврата 1С"));
  const headings = rows(detail).map(row => row.getCell(1).text);
  assert.ok(headings.indexOf("Филиал А") < headings.indexOf("Маркетинг А"));
  assert.ok(headings.indexOf("Маркетинг А") < headings.indexOf("Маркетинг Б"));
  assert.ok(!headings.includes("Филиал Б"));
  assert.equal(rows(summary).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!.getCell(5).value, 366.2);
});

test("detail and correction sheets label both sources from the returned mode, without changing totals", async () => {
  const report = fixture();
  report.activities = [report.activities[0]];
  const [sale, returned] = report.activities[0].branches;
  sale.rows = [item({ price: 600, discountPct: 25, unitCompensation: 150, compensation: 300 })];
  returned.rows = [item({ price: 500, discountPct: 25, unitCompensation: 125, quantity: -1, compensation: -125 })];
  sale.totals = complete(300);
  returned.totals = complete(-125);
  report.activities[0].totals = report.totals = complete(175);
  report.calculationMode = "purchase-title";
  const purchased = await load(report);
  for (const sheet of purchased.worksheets) {
    assert.match(sheet.getCell("A2").text, /Цена поступления и процент из названия акции/);
    assert.match(sheet.getCell("A2").text, /нет подтверждённой цены поступления.*розничная цена.*процент из правила/i);
  }
  for (const [name, expected] of [
    ["Детализация", [600, 0.25, 150, 2, 300]],
    ["Корректировки", [500, 0.25, 125, -1, -125]]
  ] as const) {
    const sheet = purchased.getWorksheet(name)!;
    assert.deepEqual(values(sheet.getRow(3)).slice(2, 4), ["Цена поступления, ₸", "Процент из названия акции, %"]);
    const line = rows(sheet).find(row => row.getCell(2).text === "=1+1")!;
    assert.deepEqual(values(line).slice(2), expected);
    assert.match(noteText(line.getCell(3)), /последнего проведённого поступления/);
    assert.match(noteText(line.getCell(4)), /из названия акции/);
  }
  const purchasedDiagnostics = purchased.getWorksheet("Диагностика")!;
  const rowContexts = rows(purchasedDiagnostics).filter(row => row.getCell(6).text === "row_context");
  assert.equal(rowContexts.length, 2);
  for (const row of rowContexts) {
    assert.match(row.getCell(7).text, /поступлен.*названия акции/i);
    assert.doesNotMatch(row.getCell(7).text, /цена до скидки/i);
  }
  assert.equal(rows(purchased.getWorksheet("Компенсации")!).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!.getCell(5).value, 175);

  const legacy = await load(fixture());
  assert.match(legacy.getWorksheet("Компенсации")!.getCell("A2").text, /Прежний расчёт: розничная цена и процент из правила/);
  assert.doesNotMatch(legacy.getWorksheet("Компенсации")!.getCell("A2").text, /нет подтверждённой цены поступления/i);
  const legacyDetail = legacy.getWorksheet("Детализация")!;
  assert.deepEqual(values(legacyDetail.getRow(3)).slice(2, 4), ["Розничная цена до скидки, ₸", "Процент из правила скидки, %"]);
  const line = rows(legacyDetail).find(row => row.getCell(2).text === "=1+1")!;
  assert.match(noteText(line.getCell(3)), /из строки продажи\/возврата/);
  assert.match(noteText(line.getCell(4)), /префикс названия правила/i);
});

test("compensation XLSX counts sales 200 and return-only -80 once and uses report totals verbatim", async () => {
  const report = fixture();
  report.activities = [report.activities[0]];
  const [sale, returned] = report.activities[0].branches;
  sale.rows = [item({ name: "Продажа", compensation: 200 })];
  returned.rows = [item({ name: "Возврат", quantity: -1, compensation: -80 })];
  sale.totals = complete(200);
  returned.totals = complete(-80);
  report.activities[0].totals = complete(120);
  report.totals = complete(120);
  const workbook = await load(report);
  const summary = workbook.getWorksheet("Компенсации")!;
  const blocks = rows(summary).filter(row => row.getCell(2).text === "Маркетинг А");
  assert.deepEqual(blocks.map(row => row.getCell(5).value), [200, -80]);
  assert.equal(rows(summary).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!.getCell(5).value, 120);
  assert.equal(rows(workbook.getWorksheet("Детализация")!).filter(row => row.getCell(2).text === "Возврат").length, 0);
  assert.equal(rows(workbook.getWorksheet("Корректировки")!).filter(row => row.getCell(2).text === "Возврат").length, 1);
  report.totals = complete(777);
  const independent = (await load(report)).getWorksheet("Компенсации")!;
  assert.equal(rows(independent).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!.getCell(5).value, 777);
});

test("compensation XLSX preserves unknown totals and real zeros without partial-sum substitution", async () => {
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
  const workbook = await load(report);
  const sheet = workbook.getWorksheet("Детализация")!;
  const missing = rows(sheet).find(row => row.getCell(2).value === "Недостающие данные")!;
  assert.equal(missing.getCell(1).value, null);
  for (const column of [3, 4, 5, 6, 7]) unavailable(missing.getCell(column));
  const zero = rows(sheet).find(row => row.getCell(2).value === "Нулевые данные")!;
  assert.deepEqual(values(zero).slice(2), [0, 0, 0, 0, 0]);
  const summary = workbook.getWorksheet("Компенсации")!;
  const incomplete = rows(summary).find(row => row.getCell(1).text === "Филиал А" && row.getCell(2).text === "Маркетинг А")!;
  assert.deepEqual(values(incomplete).slice(3, 6), ["Рассчитанная часть", null, 252.4]);
  const total = rows(summary).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!;
  assert.deepEqual(values(total).slice(3, 6), ["Рассчитанная часть", null, 366.2]);
});

test("compensation XLSX keeps known store subtotals separate from an unknown report-wide total", async () => {
  const report = fixture();
  report.includeIncomplete = true;
  report.issues = [{ code: "missing_branch", message: "Есть движения с неопределённым филиалом" }];
  report.totals = { compensation: null, knownCompensation: 366.2, incompleteRows: 0 };
  const summary = rows((await load(report)).getWorksheet("Компенсации")!);
  assert.deepEqual(summary.filter(row => row.getCell(1).text.startsWith("Итого по магазину"))
    .map(row => row.getCell(5).value), [492.4, -126.2]);
  const total = summary.find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!;
  assert.deepEqual(values(total).slice(3, 6), ["Рассчитанная часть", null, 366.2]);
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
  const summary = rows(workbook.getWorksheet("Компенсации")!);
  const hostile = summary.find(row => row.getCell(2).text === "=SUM(1,2)" && row.getCell(1).text === branch.name)!;
  assert.equal(hostile.getCell(1).type, ExcelJS.ValueType.String);
  assert.equal(hostile.getCell(2).type, ExcelJS.ValueType.String);
  const diagnostics = workbook.worksheets.at(-1)!;
  const details = rows(diagnostics).filter(row => ["source_missing", "duplicate", "missing_price"].includes(String(row.getCell(6).value)));
  assert.equal(details.length, 5);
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
  for (const sheet of workbook.worksheets) sheet.eachRow(row => row.eachCell(cell => {
    assert.notEqual(cell.type, ExcelJS.ValueType.Formula);
    assert.notEqual(cell.type, ExcelJS.ValueType.Error);
  }));
});

test("compensation XLSX keeps equal store names and an unknown store in separate subtotal groups", async () => {
  const report = fixture();
  report.activities[0].branches[1].name = "Филиал А";
  report.activities[0].branches[1].hasSales = true;
  report.activities[0].branches.push({
    ...report.activities[0].branches[0], key: null, name: "Филиал А", rows: [item({ compensation: 0.1 })], totals: complete(0.1)
  });
  report.activities[1].branches[0].totals = complete(0.2);
  const workbook = await load(report);
  assert.deepEqual(workbook.worksheets.map(s => s.name), ["Компенсации", "Детализация", "Диагностика"]);
  const summary = workbook.getWorksheet("Компенсации")!;
  const subtotals = rows(summary).filter(row => row.getCell(1).text.startsWith("Итого по магазину"));
  assert.equal(subtotals.length, 3);
  assert.deepEqual(subtotals.map(row => row.getCell(5).value), [0.1, 252.6, -126.2]);
  const detail = workbook.getWorksheet("Детализация")!;
  assert.equal(rows(detail).filter(row => row.getCell(1).text === "Филиал А").length, 3);
  assert.equal(rows(detail).filter(row => row.getCell(2).text === "=1+1").length, 4);
  const diagnostics = rows(workbook.getWorksheet("Диагностика")!);
  for (const key of ["branch-a", "branch-b"]) assert.ok(diagnostics.some(row => row.getCell(3).text.includes(key)));
});

test("compensation XLSX omits proven inactive blocks but keeps zero-net sales and unknown diagnostics", async () => {
  const report = fixture();
  const inactive = { ...report.activities[0].branches[0], key: "inactive", name: "Нет движений", hasSales: false, hasReturns: false, rows: [], totals: complete(0) };
  report.activities[0].branches.push(inactive);
  report.activities[0].branches[0].rows[0].quantity = 0;
  report.activities[0].branches[0].rows[0].compensation = 0;
  report.activities[0].branches[0].hasReturns = true;
  report.activities[0].branches[0].totals = complete(0);
  report.totals = complete(113.8);
  const workbook = await load(report);
  const summary = workbook.getWorksheet("Компенсации")!;
  assert.ok(!rows(summary).some(row => row.getCell(1).text === "Нет движений"));
  assert.equal(rows(workbook.getWorksheet("Детализация")!).find(row => row.getCell(2).text === "=1+1")!.getCell(6).value, 0);
  const excluded = rows(workbook.getWorksheet("Диагностика")!).find(row => row.getCell(6).text === "no_movements")!;
  assert.ok(excluded.getCell(3).text.includes("inactive"));
  report.activities = [];
  report.includeIncomplete = true;
  report.issues = [{ code: "missing_source", message: "Нет источника" }];
  report.totals = { compensation: null, knownCompensation: 0, incompleteRows: 0 };
  const unknown = (await load(report)).getWorksheet("Компенсации")!;
  const total = rows(unknown).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!;
  assert.deepEqual(values(total).slice(3, 6), ["Нет рассчитанных строк", null, 0]);
  assert.ok(!rows(unknown).some(row => row.getCell(1).text === "За выбранный период продаж и возвратов не было"));
});

test("compensation XLSX exports an empty report with known zero totals and a diagnostic sheet", async () => {
  const report = fixture();
  report.activities = [];
  report.totals = complete(0);
  const workbook = await load(report);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Компенсации", "Детализация", "Диагностика"]);
  const summary = workbook.getWorksheet("Компенсации")!;
  const total = rows(summary).find(row => row.getCell(1).text === "ОБЩИЙ ИТОГ")!;
  assert.equal(total.getCell(5).value, 0);
  assert.equal(total.getCell(6).value, null);
  assert.ok(rows(summary).some(row => row.getCell(1).text === "За выбранный период продаж и возвратов не было"));
  assert.equal(workbook.getWorksheet("Диагностика")!.columnCount, 7);
});

test("compensation XLSX shows requested and effective dates even with no calculable items", async () => {
  const report = fixture();
  report.activities = [];
  report.totals = complete(0);
  report.coverage = { ...report.coverage, status: "partial", requestedFrom: "2026-08-01", requestedToExclusive: "2026-11-01", from: report.from, toExclusive: report.to };
  const workbook = await load(report);
  for (const sheet of workbook.worksheets) {
    assert.match(sheet.getCell("A2").text, /Запрошенный период.*01\.08\.2026–31\.10\.2026/);
    assert.match(sheet.getCell("A2").text, /Период расчёта.*01\.09\.2026–30\.09\.2026/);
    assert.match(sheet.getCell("A2").text, /Дни вне расчётного периода не включены в суммы/);
  }
  const summary = rows(workbook.getWorksheet("Компенсации")!);
  assert.match(summary.flatMap(values).join(" "), /За расчётный период продаж и возвратов не было/);
  assert.doesNotMatch(summary.flatMap(values).join(" "), /За выбранный период продаж и возвратов не было/);
});
