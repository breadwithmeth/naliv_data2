import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { after, before, test, type TestContext } from "node:test";
import type { Page, Route } from "playwright";
import type { CompensationActivityOption, MarketingCompensationReport } from "../src/api";
import { startTurnoverBrowser, workbookMime, type TurnoverBrowser } from "./turnover-browser";
import { emptyZip } from "./workbook-fixture";

const reportPath = "/api/marketing/compensations";
const listPath = `${reportPath}/activities`;
const excelPath = `${reportPath}.xlsx`;
const workbookBody = Buffer.from(emptyZip);
const compensationPath = "/#marketing/compensations";
const activity = { key: "activity-a", name: "Акция А", number: null, startsOn: "2026-11-01", endsOn: "2026-11-03" } satisfies CompensationActivityOption;
const loadReport = (page: Page) => page.getByRole("button", { name: "Загрузить отчёт", exact: true });
const openReport = (page: Page) => page.getByRole("button", { name: "Открыть отчёт", exact: true });
const excel = (page: Page) => page.getByRole("button", { name: "Скачать Excel", exact: true });
const picker = (page: Page) => page.locator("form .picker");
const choice = (page: Page, name: string) => picker(page).getByRole("button", { name, exact: true });
const mode = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const reportCalls = (calls: { path: string }[]) => calls.filter(call => call.path !== listPath).map(call => call.path);
const result = (page: Page) => page.getByRole("region", { name: "Общий итог компенсаций" });
const query = (route: Route) => new URL(route.request().url()).searchParams;

let browser: TurnoverBrowser;
before(async () => { browser = await startTurnoverBrowser(); });
after(async () => { await browser?.close(); });

type TracedWindow = Window & { compensationFetches: { path: string; aborted: boolean }[] };

async function session(t: TestContext, { surviveAbort = false, holdLists = false } = {}) {
  const app = await browser.session(t, { path: compensationPath });
  const { page } = app;
  const paths = [reportPath, listPath, excelPath];
  await page.addInitScript(({ paths, surviveAbort }) => {
    const calls: TracedWindow["compensationFetches"] = [];
    (window as TracedWindow).compensationFetches = calls;
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (!paths.includes(path)) return fetch(input, init);
      const call = { path, aborted: false };
      calls.push(call);
      init?.signal?.addEventListener("abort", () => { call.aborted = true; }, { once: true });
      // Let the browser deliver an already canceled response after a newer request has started.
      return fetch(input, surviveAbort ? { ...init, signal: undefined } : init);
    };
  }, { paths, surviveAbort });
  const routes: Route[] = [];
  const arrivals = new EventEmitter();
  await page.route(url => url.hostname === "127.0.0.1" && paths.includes(url.pathname), route => {
    assert.equal(route.request().method(), "GET");
    // The promotion list loads by itself; only its own test needs to hold it.
    if (!holdLists && new URL(route.request().url()).pathname === listPath) return route.fulfill({ json: { activities: [activity] } });
    const index = routes.push(route) - 1;
    arrivals.emit(String(index), route);
  });
  await app.goto();
  await page.getByRole("heading", { name: "Компенсации", exact: true }).waitFor();
  return {
    page,
    at: async (index: number): Promise<Route> => routes[index] ?? (await once(arrivals, String(index), { signal: AbortSignal.timeout(8_000) }))[0],
    calls: () => page.evaluate(() => (window as TracedWindow).compensationFetches),
  };
}

async function frame(page: Page) {
  await page.evaluate(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    return promise;
  });
}

async function setDates(page: Page, to: string) {
  await page.getByLabel("С", { exact: true }).fill("2026-11-01");
  await page.getByLabel("По", { exact: true }).fill(to);
}

function emptyReport(route: Route): MarketingCompensationReport {
  const params = query(route);
  const from = params.get("from")!;
  const to = params.get("to")!;
  return {
    from, to, activityKey: params.get("activityKey"),
    coverage: { status: "verified", requestedFrom: from, requestedToExclusive: to, from, toExclusive: to },
    calculationMode: params.get("calculationMode") === "retail-rule" ? "retail-rule" : "purchase-title",
    includeIncomplete: params.get("includeIncomplete") === "true",
    activities: [], totals: { compensation: 0, knownCompensation: 0, incompleteRows: 0 }, issues: []
  };
}

async function deliver(page: Page, route: Route, options: Parameters<Route["fulfill"]>[0]) {
  const finished = page.waitForEvent("requestfinished", request => request === route.request());
  await route.fulfill(options);
  await finished;
  await frame(page);
}

async function openResult(page: Page, route: Route, data: MarketingCompensationReport) {
  await route.fulfill({ json: data });
  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  await dialog.waitFor();
  return { dialog, table: dialog.getByRole("table"), total: dialog.locator("tfoot") };
}

const totals = (compensation: number | null, knownCompensation = compensation ?? 0, incompleteRows = 0) => ({ compensation, knownCompensation, incompleteRows });

/** Two stores with one name, two promotions, one store without movements. */
function sample(route: Route): MarketingCompensationReport {
  const data = emptyReport(route);
  const item = (name: string, compensation: number, barcode: string | null = null) => ({
    itemKey: `key-${name}`, characteristicKey: null, name, barcode, price: 100, quantity: compensation / 20, discountPct: 20,
    unitCompensation: 20, compensation, from: data.from, to: data.to, issues: []
  });
  const branch = (key: string, name: string, rows: ReturnType<typeof item>[]) => ({
    key, name, hasSales: rows.length > 0, hasReturns: false, issues: [], rows, totals: totals(rows.reduce((sum, row) => sum + row.compensation, 0))
  });
  const promotion = (key: string, name: string, branches: ReturnType<typeof branch>[]) => ({
    ...activity, key, name, from: data.from, to: data.to, issues: [], branches, totals: totals(branches.reduce((sum, { totals }) => sum + totals.compensation!, 0))
  });
  data.activities = [
    promotion("drinks", "Акция Напитки", [branch("north", "Магазин", [item("Сок", 100, "00123"), item("Вода", 40)]), branch("south", "Магазин", [item("Сок", 60, "00123")])]),
    promotion("snacks", "Акция Снеки", [branch("north", "Магазин", [item("Чипсы", 300)]), branch("idle", "Закрытый магазин", [])])
  ];
  data.totals = totals(500);
  return data;
}

test("promotions load by themselves, only for the settled period, and never block the report", async t => {
  const { page, at, calls } = await session(t, { holdLists: true });
  const first = await at(0);
  assert.equal(new URL(first.request().url()).pathname, listPath);
  await picker(page).getByText("Все акции", { exact: true }).first().waitFor();
  assert.equal(await loadReport(page).isEnabled(), true, "the report does not wait for the list");

  // Typing passes through intermediate dates; only the last one is requested.
  await page.getByLabel("С", { exact: true }).fill("2026-11-01");
  await page.getByLabel("По", { exact: true }).fill("2026-11-05");
  await page.getByLabel("По", { exact: true }).fill("2026-11-03");
  const second = await at(1);
  assert.deepEqual(Object.fromEntries(query(second)), { from: "2026-11-01", to: "2026-11-04" });
  assert.deepEqual((await calls()).map(call => call.aborted), [true, false]);
  await second.fulfill({ status: 503, json: { error: "Test list failure" } });
  const failure = page.getByRole("alert").filter({ hasText: "Не удалось загрузить список акций" });
  await failure.getByRole("button", { name: "Повторить" }).click();
  const third = await at(2);
  assert.equal(third.request().url(), second.request().url());
  await third.fulfill({ json: { activities: [activity, { ...activity, key: "activity-b", name: "Акция Б" }] } });
  await page.getByText("Акций за период: 2").waitFor();

  await picker(page).locator("summary").click();
  await page.getByRole("searchbox", { name: "Найти акцию" }).fill("б");
  assert.equal(await choice(page, "Акция А").count(), 0);
  await choice(page, "Акция Б").click();
  assert.equal(await choice(page, "Акция Б").count(), 0, "one choice closes the list");
  await loadReport(page).click();
  assert.equal(query(await at(3)).get("activityKey"), "activity-b");

  await page.getByLabel("По", { exact: true }).fill("2026-10-01");
  await page.getByText("Дата «По» должна быть не раньше даты «С».").waitFor();
  assert.equal(await loadReport(page).isEnabled(), false);
  await page.waitForTimeout(500);
  assert.equal((await calls()).length, 4, "an impossible period requests nothing");
  await picker(page).getByText("Все акции", { exact: true }).first().waitFor();
});

test("the report loads, retries, opens and downloads without repeated requests", async t => {
  const { page, at, calls } = await session(t);
  await setDates(page, "2026-11-03");
  await page.getByRole("checkbox", { name: /Включить строки без полного расчёта/ }).check();
  assert.deepEqual(reportCalls(await calls()), [], "changing dates or a filter must not start the calculation");
  await loadReport(page).click();
  const firstReport = await at(0);
  assert.deepEqual(Object.fromEntries(query(firstReport)), {
    from: "2026-11-01", to: "2026-11-04", calculationMode: "purchase-title", includeIncomplete: "true"
  });
  await page.getByRole("progressbar", { name: "Загрузка отчёта" }).waitFor();
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);
  await firstReport.fulfill({ status: 503, json: { error: "Test report failure" } });
  await page.getByRole("alert").filter({ hasText: "Не удалось загрузить компенсации" }).getByRole("button", { name: "Повторить" }).click();
  const secondReport = await at(1);
  assert.equal(secondReport.request().url(), firstReport.request().url());
  await secondReport.fulfill({ json: sample(secondReport) });
  await openReport(page).waitFor();
  assert.equal(await result(page).count(), 0, "loading must not open the report");

  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  const close = dialog.getByRole("button", { name: "Закрыть" });
  await result(page).waitFor();
  assert.equal(await close.evaluate(el => document.activeElement === el), true);
  const downloaded = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Скачать Excel", exact: true }).click();
  const workbook = await at(2);
  assert.equal(new URL(workbook.request().url()).pathname, excelPath);
  assert.deepEqual(Object.fromEntries(query(workbook)), Object.fromEntries(query(secondReport)));
  const cancel = dialog.getByRole("button", { name: "Отменить", exact: true });
  await page.waitForFunction(() => document.activeElement?.textContent === "Отменить");
  assert.equal(await cancel.isVisible(), true);
  await workbook.fulfill({ contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="compensation.xlsx"' }, body: workbookBody });
  assert.equal((await downloaded).suggestedFilename(), "compensation.xlsx");
  await page.waitForFunction(() => document.activeElement?.textContent === "Скачать Excel");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await openReport(page).evaluate(el => document.activeElement === el), true);
  await openReport(page).click();
  await close.click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(reportCalls(await calls()), [reportPath, reportPath, excelPath], "opening and reopening reuse the loaded report");

  await picker(page).locator("summary").click();
  await choice(page, activity.name).click();
  assert.equal(await openReport(page).count(), 0, "another promotion needs another report");
  assert.equal(await excel(page).count(), 0);
});

test("late work cannot reappear after date A → B → A, mode changes or navigation", async t => {
  const { page, at, calls } = await session(t, { surviveAbort: true });
  const work = async () => (await calls()).filter(call => call.path !== listPath);
  await setDates(page, "2026-11-03");
  await loadReport(page).click();
  const oldReport = await at(0);
  await setDates(page, "2026-11-04");
  await setDates(page, "2026-11-03");
  await loadReport(page).click();
  const currentReport = await at(1);
  assert.equal(currentReport.request().url(), oldReport.request().url());
  await deliver(page, oldReport, { json: emptyReport(oldReport) });
  assert.deepEqual(await work(), [{ path: reportPath, aborted: true }, { path: reportPath, aborted: false }]);
  assert.equal(await page.getByRole("progressbar", { name: "Загрузка отчёта" }).isVisible(), true);
  assert.equal(await openReport(page).count(), 0);

  await currentReport.fulfill({ json: emptyReport(currentReport) });
  await openReport(page).waitFor();
  const downloads: string[] = [];
  page.on("download", download => { downloads.push(download.suggestedFilename()); });
  await excel(page).click();
  const workbook = await at(2);
  await mode(page, "По рознице (прежний)").click();
  await loadReport(page).click();
  const legacyReport = await at(3);
  assert.equal(query(legacyReport).get("calculationMode"), "retail-rule");
  await mode(page, "По закупу").click();
  assert.deepEqual((await work()).slice(2), [{ path: excelPath, aborted: true }, { path: reportPath, aborted: true }]);
  await deliver(page, legacyReport, { json: emptyReport(legacyReport) });
  await deliver(page, workbook, { contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="stale.xlsx"' }, body: workbookBody });
  assert.deepEqual(downloads, []);
  assert.equal(await openReport(page).count(), 0);

  await loadReport(page).click();
  const navigating = await at(4);
  await page.goto(new URL("/#stock/turnover", page.url()).href);
  await page.getByRole("heading", { name: "Оборачиваемость", exact: true }).waitFor();
  assert.equal((await work()).at(-1)?.aborted, true);
  await page.goto(new URL(compensationPath, page.url()).href);
  await page.getByRole("heading", { name: "Компенсации", exact: true }).waitFor();
  await deliver(page, navigating, { json: emptyReport(navigating) });
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await page.getByLabel("По", { exact: true }).inputValue(), "2026-11-03", "the period is shared with the other reports");

  await loadReport(page).click();
  const cancelled = await at(5);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await deliver(page, cancelled, { json: emptyReport(cancelled) });
  assert.equal((await work()).at(-1)?.aborted, true);
  assert.equal(await loadReport(page).isEnabled(), true);
  assert.equal(await openReport(page).count(), 0);
});

test("filters, grouping and sorting work together and the total follows them", async t => {
  const { page, at, calls } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const { dialog, table, total } = await openResult(page, route, sample(route));
  const groups = () => dialog.locator(".compensation-group").evaluateAll(rows => rows.map(row => [row.querySelector("span")!.textContent, row.lastElementChild!.textContent]));
  const products = () => dialog.locator(".compensation-product").allTextContents();
  assert.match(await total.innerText(), /Итого · строк: 4\s+500,00/);
  assert.deepEqual(await groups(), [["Магазин", "440,00"], ["Магазин", "60,00"]], "stores with one name are not merged");
  assert.deepEqual(await products(), ["Чипсы", "Сок", "Вода", "Сок"]);

  await dialog.getByRole("searchbox", { name: "Товар или штрихкод" }).fill("  00123 ");
  assert.match(await total.innerText(), /Итого по фильтру · строк: 2\s+160,00/);
  assert.match(await result(page).innerText(), /По фильтру, из 500,00\s*₸\s+160,00\s*₸/);
  await dialog.getByRole("button", { name: "Сбросить фильтры" }).click();

  await dialog.locator("summary").filter({ hasText: /^Акции/ }).click();
  const list = dialog.locator(".picker[open]");
  assert.match(await list.getByRole("group", { name: "Акции" }).innerText(), /Акция Напитки\s+200,00\s+Акция Снеки\s+300,00/);
  await list.getByRole("checkbox", { name: /Акция Напитки/ }).check();
  await page.keyboard.press("Escape");
  assert.equal(await list.count(), 0);
  assert.equal(await dialog.isVisible(), true, "Escape closes the list, not the report");
  assert.match(await total.innerText(), /строк: 3\s+200,00/);

  await dialog.getByRole("group", { name: "Группировать" }).getByRole("button", { name: "Нет" }).click();
  assert.deepEqual(await groups(), []);
  await table.getByRole("button", { name: "Товар", exact: true }).click();
  assert.deepEqual(await products(), ["Вода", "Сок", "Сок"]);
  assert.equal(await table.getByRole("columnheader", { name: "Товар" }).getAttribute("aria-sort"), "ascending");
  await dialog.getByRole("group", { name: "Группировать" }).getByRole("button", { name: "Акция" }).click();
  await dialog.getByRole("button", { name: "Сбросить фильтры" }).click();
  assert.deepEqual(await groups(), [["Акция Напитки", "200,00"], ["Акция Снеки", "300,00"]]);
  await table.getByRole("button", { name: "Акция Напитки" }).click();
  assert.deepEqual(await products(), ["Чипсы"]);
  assert.match(await total.innerText(), /500,00/, "a collapsed group stays in the total");

  await dialog.getByRole("checkbox", { name: "Показать без движений (1)" }).check();
  await table.getByText("Нет движений").waitFor();
  assert.match(await total.innerText(), /строк: 5\s+500,00/);
  await dialog.getByRole("checkbox", { name: "Только требующие проверки" }).check();
  await dialog.getByRole("heading", { name: "Ничего не найдено" }).waitFor();
  assert.deepEqual(reportCalls(await calls()), [reportPath], "the view never recalculates");
});

test("a long report mounts rows in portions and still totals all of them", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = sample(route);
  const [store] = data.activities[0].branches;
  store.rows = Array.from({ length: 2_000 }, (_, index) => ({ ...store.rows[0], itemKey: `i${index}`, name: `Товар ${index}`, compensation: 1 }));
  data.activities = [{ ...data.activities[0], branches: [store] }];
  data.totals = totals(2_000);
  const { dialog, total } = await openResult(page, route, data);
  assert.match(await total.innerText(), /строк: 2\s000\s+2\s000,00/);
  assert.ok(await dialog.locator(".compensation-product").count() < 1_000);
  const viewport = dialog.getByRole("region", { name: "Результаты отчёта" });
  await page.waitForFunction(() => {
    const scroll = document.querySelector(".compensation-report-scroll")!;
    scroll.scrollTop = scroll.scrollHeight;
    return document.querySelectorAll(".compensation-product").length === 2_000;
  });
  assert.equal(await dialog.getByRole("button", { name: /Показать ещё/ }).count(), 0);
  const position = await viewport.evaluate(el => el.scrollTop);
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await openReport(page).click();
  assert.ok(Math.abs(await viewport.evaluate(el => el.scrollTop) - position) < 2, "reopening keeps the place");
});

test("partial coverage states both periods and pins Excel to the dates shown in the report", async t => {
  const { page, at, calls } = await session(t);
  await setDates(page, "2026-11-06");
  await mode(page, "По рознице (прежний)").click();
  await page.getByRole("checkbox", { name: /Включить строки без полного расчёта/ }).check();
  await loadReport(page).click();
  const route = await at(0);
  const data = sample(route);
  data.from = "2026-11-02";
  data.to = "2026-11-05";
  data.coverage = { ...data.coverage, status: "partial", from: data.from, toExclusive: data.to };
  data.totals = totals(null, 987.65, 1);
  await route.fulfill({ json: data });
  const requested = /Запрошено: 01\.11\.2026 — 06\.11\.2026/;
  const certified = /В расчёте: 02\.11\.2026 — 04\.11\.2026/;
  await page.getByText(requested).waitFor();
  await page.getByText(certified).waitFor();
  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  await dialog.getByText(requested).waitFor();
  await dialog.getByText(certified).waitFor();
  assert.match(await result(page).innerText(), /Рассчитанная часть\s+987,65\s*₸\s+Строк без расчёта: 1/);
  await dialog.getByRole("button", { name: "Закрыть" }).click();

  const filenames: string[] = [];
  page.on("download", file => filenames.push(file.suggestedFilename()));
  await excel(page).click();
  const workbook = await at(1);
  assert.deepEqual(Object.fromEntries(query(workbook)), {
    from: "2026-11-01", to: "2026-11-07", calculationMode: "retail-rule", includeIncomplete: "true",
    acceptedFrom: "2026-11-02", acceptedToExclusive: "2026-11-05"
  });
  assert.deepEqual(reportCalls(await calls()), [reportPath, excelPath]);
  await workbook.fulfill({ status: 503, json: { error: "Обновите отчёт перед выгрузкой Excel." } });
  await page.getByRole("alert").filter({ hasText: "Не удалось скачать Excel" }).getByRole("button", { name: "Повторить", exact: true }).click();
  const retried = await at(2);
  assert.equal(retried.request().url(), workbook.request().url());
  assert.deepEqual(filenames, [], "an unconfirmed range must not download a file");
  const downloaded = page.waitForEvent("download");
  await retried.fulfill({ contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="partial.xlsx"' }, body: workbookBody });
  assert.equal((await downloaded).suggestedFilename(), "partial.xlsx");
});

test("bonus promotion sales have their own table and never enter the compensation", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = sample(route);
  const [store] = data.activities[0].branches;
  data.activities.push({
    ...data.activities[0], key: "gift", name: "Акция 3+1", salesOnly: true, totals: totals(0),
    branches: [{ ...store, totals: totals(0), rows: [{ ...store.rows[0], name: "Товар по акции", price: null, discountPct: null,
      unitCompensation: null, compensation: null, quantity: 5, sales: { sold: 6, returned: 1, netAmount: 4580 } }] }]
  });
  const { dialog, table, total } = await openResult(page, route, data);
  assert.match(await total.innerText(), /строк: 4\s+500,00/);
  assert.equal(await dialog.getByText("Товар по акции").count(), 0);
  await dialog.getByRole("button", { name: "Продажи без процента" }).click();
  assert.deepEqual(await table.getByRole("columnheader").allInnerTexts(), ["Акция", "Товар", "Продано", "Возвраты", "Нетто", "Сумма продаж нетто, ₸"]);
  assert.match(await table.getByRole("row").filter({ hasText: "Товар по акции" }).innerText(), /6\s+1\s+5\s+4\s580,00/);
  assert.match(await result(page).innerText(), /не входят в компенсацию\s+4\s580,00\s*₸/);
});

test("retail replacements are labelled and show their actual price and rate", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = sample(route);
  Object.assign(data.activities[0].branches[0].rows[0], { retailFallback: true, price: 1200, discountPct: 10 });
  const { dialog, table } = await openResult(page, route, data);
  await dialog.getByRole("checkbox", { name: "Только требующие проверки" }).check();
  assert.equal(await dialog.locator(".compensation-product").count(), 1);
  await table.getByText("Розничная замена", { exact: true }).waitFor();
  await table.getByRole("button", { name: "Сок", exact: true }).click();
  await table.getByText("Розничная цена до скидки", { exact: true }).waitFor();
  await table.getByText("Процент из правила скидки", { exact: true }).waitFor();
  assert.doesNotMatch(await table.innerText(), /Процент из названия акции/);
  await dialog.getByText("Как считается", { exact: true }).click();
  await dialog.getByText(/нет подтверждённой цены поступления.*розничная цена.*процент из правила/i).waitFor();
});

for (const width of [375, 768, 1365]) test(`form, list and report fit a ${width} px screen`, async t => {
  const { page, at } = await session(t);
  await page.setViewportSize({ width, height: 800 });
  await setDates(page, "2026-11-06");
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await picker(page).locator("summary").click();
  assert.ok(await fits(), "open list");
  await page.keyboard.press("Escape");
  await loadReport(page).click();
  const route = await at(0);
  const { dialog, table } = await openResult(page, route, sample(route));
  const viewport = dialog.getByRole("region", { name: "Результаты отчёта" });
  assert.ok(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth), "no sideways scrolling");
  // Figures that do not fit a narrow table stay reachable in the row.
  await table.getByRole("button", { name: "Чипсы" }).click();
  await table.getByText("Компенсация на единицу", { exact: true }).waitFor();
  assert.ok(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth), "open row");
});

test("partial coverage limits the no-movements notice", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = sample(route);
  data.from = "2026-11-02";
  data.to = "2026-11-05";
  data.coverage = { ...data.coverage, status: "partial", from: data.from, toExclusive: data.to };
  data.activities = [{ ...data.activities[1], branches: [data.activities[1].branches[1]], totals: totals(0) }];
  data.totals = totals(0);
  const { dialog, table } = await openResult(page, route, data);
  await dialog.getByRole("heading", { name: "За расчётный период продаж и возвратов не было" }).waitFor();
  await dialog.getByRole("checkbox", { name: /Показать без движений/ }).check();
  await table.getByText("Нет движений").waitFor();
});

test("unavailable coverage shows an empty calculated subtotal without enabling unpinned export", async t => {
  const { page, at, calls } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).press("Enter");
  const route = await at(0);
  const cancel = page.getByRole("button", { name: "Отменить", exact: true });
  await cancel.waitFor();
  assert.equal(await cancel.evaluate(el => document.activeElement === el), true, "focus follows the replaced button");
  const data = emptyReport(route);
  data.coverage = { ...data.coverage, status: "unavailable", from: null, toExclusive: null };
  data.totals = { compensation: null, knownCompensation: null, incompleteRows: 0 };
  await route.fulfill({ json: data });
  await openReport(page).waitFor();
  assert.equal(await openReport(page).evaluate(el => document.activeElement === el), true);
  const unavailable = "В запрошенном периоде нет подтверждённых дней для расчёта.";
  await page.getByText(unavailable, { exact: true }).waitFor();
  assert.equal(await excel(page).count(), 0);
  await openReport(page).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  await dialog.getByText(unavailable, { exact: true }).waitFor();
  await dialog.getByText(/Запрошено: 01\.11\.2026 — 06\.11\.2026/).waitFor();
  assert.equal(await dialog.getByText(/^В расчёте:/).count(), 0);
  assert.match(await result(page).innerText(), /0,00\s*₸/);
  await dialog.getByText(/^Нет рассчитанных строк\./).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await openReport(page).evaluate(el => document.activeElement === el), true);
  assert.deepEqual(reportCalls(await calls()), [reportPath]);
});
