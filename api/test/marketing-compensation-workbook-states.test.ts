import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough, Writable } from "node:stream";
import { writeMarketingCompensationWorkbook } from "../src/services/marketing-compensation-workbook.js";
import type { CompensationRow } from "../src/services/marketing-compensation-types.js";
import { complete, item, fixture, load, table, diagnostics } from "./marketing-compensation-workbook-fixture.js";

const unknown = { compensation: null, knownCompensation: 0, incompleteRows: 0 };

test("no certified days: the table is unavailable, not a zero", async () => {
  const report = fixture();
  report.activities = [];
  report.coverage = { status: "unavailable", requestedFrom: report.from, requestedToExclusive: report.to, from: null, toExclusive: null };
  report.totals = { compensation: null, knownCompensation: null, incompleteRows: 0 };
  const { text, overall } = table(await load(report));
  assert.match(text, /Расчёт недоступен: нет подтверждённых закрытых дней/);
  assert.match(text, /Запрошенный период.*01\.09\.2026–30\.09\.2026/);
  assert.doesNotMatch(text, /продаж и возвратов не было/);
  assert.equal(overall, undefined);
});

test("a missing barcode does not hide known money", async () => {
  const report = fixture();
  report.activities[0].branches[1].rows[0].barcode = null;
  const { lines } = table(await load(report));
  assert.deepEqual([lines[2]!["Штрихкод"], lines[2]!["Компенсация, ₸"]], [null, -126.2]);
});

test("unresolved shops and activities stay visible with a status even without product rows", async () => {
  const report = fixture();
  report.includeIncomplete = true;
  const [activity] = report.activities;
  activity.branches = [{ ...activity.branches[0], name: "Проверяемый магазин", hasSales: false, hasReturns: false, rows: [], issues: [], totals: complete(0) }];
  activity.issues = [{ code: "missing_rule", message: "Нет правила" }];
  activity.totals = unknown;
  report.activities = [activity, { ...activity, key: "lost", name: "Акция без магазина", branches: [], issues: [{ code: "missing_branch", message: "Не определён магазин" }] }];
  report.issues = [{ code: "missing_source", message: "Нет источника" }];
  report.totals = unknown;
  const workbook = await load(report);
  const { lines, overall } = table(workbook);
  assert.deepEqual(lines.map(line => [line["Магазин"], line["Акция"], line["Товар"], line["Компенсация, ₸"], line["Статус"]]), [
    ["Магазин не определён", "Акция без магазина", "Нет строк товаров", null, "Нужна проверка"],
    ["Проверяемый магазин", "Маркетинг А", "Нет строк товаров", null, "Нужна проверка"]
  ]);
  assert.deepEqual(overall, ["ИТОГО", 2, "", "Рассчитанная часть, без суммы: 2"], "no calculated row: the sum is blank, not a false zero");
  const codes = diagnostics(workbook).map(row => row.getCell(6).text);
  for (const code of ["missing_rule", "missing_branch", "missing_source"]) assert.ok(codes.includes(code), code);
  assert.ok(!codes.includes("no_movements"));
});

test("a coverage issue keeps an empty-looking shop in the table", async () => {
  const report = fixture();
  report.includeIncomplete = true;
  const [activity] = report.activities;
  activity.branches = [{ ...activity.branches[0], hasSales: false, hasReturns: false, rows: [], totals: complete(0),
    issues: [{ code: "missing_quantity", message: "Нет отчётов продаж" }] }];
  activity.totals = report.totals = complete(0);
  report.activities = [activity];
  const workbook = await load(report);
  assert.equal(table(workbook).lines[0]!["Статус"], "Нужна проверка");
  const codes = diagnostics(workbook).map(row => row.getCell(6).text);
  assert.ok(codes.includes("missing_quantity") && codes.includes("unresolved_movements") && !codes.includes("no_movements"));
});

test("fallback identifiers and document numbers stay out of readable names", async () => {
  for (const fallback of ["key", "number"] as const) {
    const report = fixture();
    const [activity] = report.activities;
    activity.name = fallback === "key" ? activity.key : activity.number!;
    activity.branches = [activity.branches[0]];
    activity.branches[0].rows = [item({ name: "same-item" })];
    activity.totals = report.totals = complete(252.4);
    report.activities = [activity];
    const workbook = await load(report);
    const { lines, activities } = table(workbook);
    assert.deepEqual([lines[0]!["Акция"], lines[0]!["Товар"], activities[0]![0]], ["Акция без названия", "Товар не определён", "Акция без названия"]);
    assert.ok(diagnostics(workbook).some(row => row.getCell(2).text.includes("activity-a") && row.getCell(2).text.includes("001") && row.getCell(4).text.includes("same-item")));
  }
});

test("an all-inactive report is a known empty result", async () => {
  const report = fixture();
  const [activity] = report.activities;
  activity.branches = [{ ...activity.branches[0], hasSales: false, rows: [], totals: complete(0) }];
  activity.totals = report.totals = complete(0);
  report.activities = [activity];
  const { lines, text } = table(await load(report));
  assert.equal(lines.length, 0);
  assert.match(text, /За выбранный период продаж и возвратов не было/);
});

test("by default incomplete rows leave the table, mark its totals as partial and stay in diagnostics", async () => {
  const report = fixture();
  const [sale, returned] = report.activities[0].branches;
  sale.rows.push(item({ name: "Скрытая цена", price: null, compensation: null, issues: [{ code: "missing_price", message: "Не определена цена" }] }));
  returned.rows.push(item({ name: "Скрытый возврат", quantity: null, compensation: null }));
  sale.totals = { compensation: null, knownCompensation: 252.4, incompleteRows: 1 };
  returned.totals = { compensation: null, knownCompensation: -126.2, incompleteRows: 1 };
  report.activities[0].totals = { compensation: null, knownCompensation: 126.2, incompleteRows: 2 };
  report.totals = { compensation: null, knownCompensation: 366.2, incompleteRows: 2 };
  const workbook = await load(report);
  const { lines, overall, stores, activities, text } = table(workbook);
  assert.doesNotMatch(JSON.stringify(lines), /Скрыт|Нет данных/);
  const partial = (count: number) => `Рассчитанная часть, исключено строк: ${count}`;
  assert.deepEqual(overall, ["ИТОГО", 3, 366.2, partial(2)]);
  assert.deepEqual(stores.map(total => total[3]), [partial(1), partial(1)]);
  assert.deepEqual(activities.map(total => total[3]), [partial(2), ""]);
  assert.match(text, /Строк без расчёта: 2/);
  assert.ok(diagnostics(workbook).some(row => row.getCell(6).text === "missing_price"));
  assert.ok(diagnostics(workbook).some(row => row.getCell(4).text.includes("Скрытый возврат")));
});

test("only incomplete rows: the table says so and the setting brings them back", async () => {
  const report = fixture();
  const [activity] = report.activities;
  report.activities = [activity];
  activity.branches = [activity.branches[0]];
  activity.branches[0].rows = [item({ name: "Без процента", discountPct: null, unitCompensation: null, compensation: null })];
  activity.totals = report.totals = activity.branches[0].totals = { compensation: null, knownCompensation: 0, incompleteRows: 1 };
  const { lines, text } = table(await load(report));
  assert.equal(lines.length, 0);
  assert.match(text, /Нет строк с полным расчётом/);
  assert.doesNotMatch(text, /продаж и возвратов не было/);
  report.includeIncomplete = true;
  assert.equal(table(await load(report)).lines[0]!["Товар"], "Без процента");
});

test("compensation XLSX rejects an already closed download", async () => {
  const output = new PassThrough();
  output.destroy();
  await assert.rejects(writeMarketingCompensationWorkbook(fixture(), output), Error);
});

test("compensation XLSX stops reading detail rows when the download closes during generation", { timeout: 10_000 }, async () => {
  const report = fixture();
  let visited = 0;
  const tracked = item();
  Object.defineProperty(tracked, "barcode", {
    get() { visited++; return "000123"; }
  });
  const branch = report.activities[0].branches[0];
  branch.rows = Array<CompensationRow>(4096).fill(tracked);
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
      if (visited > 0) this.destroy();
    }
  });
  await assert.rejects(writeMarketingCompensationWorkbook(report, output), Error);
  assert.ok(visited > 0, "the download must close after detail generation starts");
  assert.ok(visited < branch.rows.length, "closed downloads must stop further detail generation");
});

test("compensation XLSX propagates download write failures", { timeout: 10_000 }, async () => {
  const failure = new Error("Download write failed");
  const output = new Writable({
    write(_chunk, _encoding, callback) { callback(failure); }
  });
  await assert.rejects(writeMarketingCompensationWorkbook(fixture(), output), error => error === failure);
});
