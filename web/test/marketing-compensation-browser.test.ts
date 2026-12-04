import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { join } from "node:path";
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
const loadList = (page: Page) => page.getByRole("button", { name: "Загрузить список акций", exact: true });
const openReport = (page: Page) => page.getByRole("button", { name: "Открыть отчёт", exact: true });
const excel = (page: Page) => page.getByRole("button", { name: "Скачать Excel", exact: true });
const selector = (page: Page) => page.getByRole("combobox", { name: "Акция", exact: true });
const result = (page: Page) => page.getByRole("region", { name: "Общий итог компенсаций" });
const query = (route: Route) => new URL(route.request().url()).searchParams;

let browser: TurnoverBrowser;
before(async () => { browser = await startTurnoverBrowser(); });
after(async () => { await browser?.close(); });

type TracedWindow = Window & { compensationFetches: { path: string; aborted: boolean }[] };

async function session(t: TestContext, surviveAbort = false) {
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
  await page.getByRole("button", { name: "Применить", exact: true }).click();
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

test("compensation opens and edits without GETs; report and promo list load and retry independently", async t => {
  const { page, at, calls } = await session(t);
  await frame(page);
  assert.deepEqual(await calls(), [], "mount must not start either endpoint");
  assert.equal(await selector(page).isEnabled(), true);
  assert.equal(await selector(page).locator("option:checked").textContent(), "Все акции");
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);

  await setDates(page, "2026-11-03");
  await page.getByRole("checkbox", { name: /Включить строки без полного расчёта/ }).check();
  await frame(page);
  assert.deepEqual(await calls(), [], "changing dates or a filter must not start either endpoint");

  await loadReport(page).click();
  const firstReport = await at(0);
  assert.equal(new URL(firstReport.request().url()).pathname, reportPath);
  assert.deepEqual(Object.fromEntries(query(firstReport)), {
    from: "2026-11-01", to: "2026-11-04", calculationMode: "purchase-title", includeIncomplete: "true"
  });
  await page.getByRole("progressbar", { name: "Загрузка отчёта" }).waitFor();
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);
  await firstReport.fulfill({ status: 503, json: { error: "Test report failure" } });
  const reportError = page.getByRole("alert").filter({ hasText: "Не удалось загрузить компенсации" });
  await reportError.getByRole("button", { name: "Повторить" }).click();
  const secondReport = await at(1);
  assert.equal(secondReport.request().url(), firstReport.request().url());
  await secondReport.fulfill({ json: emptyReport(secondReport) });
  await openReport(page).waitFor();
  assert.equal(await result(page).count(), 0, "loading must not open the preview");
  const downloaded = page.waitForEvent("download");
  await excel(page).click();
  const workbook = await at(2);
  assert.equal(new URL(workbook.request().url()).pathname, excelPath);
  assert.deepEqual(Object.fromEntries(query(workbook)), Object.fromEntries(query(secondReport)));
  await workbook.fulfill({ contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="compensation.xlsx"' }, body: workbookBody });
  assert.equal((await downloaded).suggestedFilename(), "compensation.xlsx");
  assert.equal(await result(page).count(), 0, "Excel does not open the preview");

  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  const close = dialog.getByRole("button", { name: "Закрыть" });
  await result(page).waitFor();
  assert.equal(await close.evaluate(el => document.activeElement === el), true);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await openReport(page).evaluate(el => document.activeElement === el), true);
  await openReport(page).click();
  await result(page).waitFor();
  await close.click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual((await calls()).map(call => call.path), [reportPath, reportPath, excelPath], "opening and reopening reuse the loaded report");

  await loadList(page).click();
  const firstList = await at(3);
  assert.equal(await selector(page).evaluate(el => document.activeElement === el), true);
  assert.equal(new URL(firstList.request().url()).pathname, listPath);
  assert.deepEqual(Object.fromEntries(query(firstList)), { from: "2026-11-01", to: "2026-11-04" });
  await firstList.fulfill({ status: 503, json: { error: "Test list failure" } });
  const listError = page.getByRole("alert").filter({ hasText: "Не удалось загрузить список акций" });
  await listError.getByRole("button", { name: "Повторить" }).click();
  const secondList = await at(4);
  assert.equal(secondList.request().url(), firstList.request().url());
  await secondList.fulfill({ json: { activities: [activity] } });
  await selector(page).locator(`option[value="${activity.key}"]`).waitFor({ state: "attached" });
  assert.equal(await excel(page).isEnabled(), true, "loading the options does not invalidate an accepted report");

  await selector(page).selectOption(activity.key);
  await frame(page);
  assert.equal(await result(page).count(), 0);
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);
  assert.deepEqual((await calls()).map(call => call.path), [reportPath, reportPath, excelPath, listPath, listPath]);
});

test("late compensation work cannot reappear after date A → B → A, filter changes or navigation", async t => {
  const { page, at, calls } = await session(t, true);
  await setDates(page, "2026-11-03");
  await loadList(page).click();
  const oldList = await at(0);
  await loadReport(page).click();
  const oldReport = await at(1);
  await setDates(page, "2026-11-04");
  await setDates(page, "2026-11-03");
  await frame(page);
  assert.deepEqual(await calls(), [{ path: listPath, aborted: true }, { path: reportPath, aborted: true }]);

  await loadList(page).click();
  const currentList = await at(2);
  await loadReport(page).click();
  const currentReport = await at(3);
  assert.equal(currentList.request().url(), oldList.request().url());
  assert.equal(currentReport.request().url(), oldReport.request().url());
  await deliver(page, oldList, { json: { activities: [{ ...activity, key: "stale", name: "Устаревшая акция" }] } });
  await deliver(page, oldReport, { json: emptyReport(oldReport) });
  assert.equal(await selector(page).locator('option[value="stale"]').count(), 0);
  assert.equal(await page.getByRole("progressbar", { name: "Загрузка отчёта" }).isVisible(), true);
  assert.equal(await result(page).count(), 0);
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);

  await currentList.fulfill({ json: { activities: [activity] } });
  await selector(page).locator(`option[value="${activity.key}"]`).waitFor({ state: "attached" });
  await currentReport.fulfill({ json: emptyReport(currentReport) });
  await openReport(page).waitFor();
  const downloads: string[] = [];
  page.on("download", download => { downloads.push(download.suggestedFilename()); });
  await excel(page).click();
  const workbook = await at(4);
  assert.equal(new URL(workbook.request().url()).pathname, excelPath);
  assert.deepEqual(Object.fromEntries(query(workbook)), Object.fromEntries(query(currentReport)));

  const mode = page.getByRole("switch");
  await mode.check();
  await loadReport(page).click();
  const legacyReport = await at(5);
  assert.equal(query(legacyReport).get("calculationMode"), "retail-rule");
  await mode.uncheck();
  assert.deepEqual((await calls()).slice(4), [{ path: excelPath, aborted: true }, { path: reportPath, aborted: true }]);
  await deliver(page, legacyReport, { json: emptyReport(legacyReport) });
  await deliver(page, workbook, { contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="stale.xlsx"' }, body: workbookBody });
  assert.deepEqual(downloads, []);
  assert.equal(await result(page).count(), 0);
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);

  await setDates(page, "2026-11-04");
  assert.equal(await selector(page).locator("option").count(), 1);
  await loadList(page).click();
  const navigatingList = await at(6);
  await loadReport(page).click();
  const navigatingReport = await at(7);
  await page.goto(new URL("/#stock/turnover", page.url()).href);
  await page.getByRole("heading", { name: "Оборачиваемость", exact: true }).waitFor();
  assert.deepEqual((await calls()).slice(6), [{ path: listPath, aborted: true }, { path: reportPath, aborted: true }]);
  await page.goto(new URL(compensationPath, page.url()).href);
  await page.getByRole("heading", { name: "Компенсации", exact: true }).waitFor();
  await deliver(page, navigatingList, { json: { activities: [activity] } });
  await deliver(page, navigatingReport, { json: emptyReport(navigatingReport) });
  assert.equal((await calls()).length, 8);
  assert.equal(await result(page).count(), 0);
  assert.equal(await selector(page).locator("option").count(), 1);
  assert.equal(await openReport(page).count(), 0);
  assert.equal(await excel(page).count(), 0);
  await loadReport(page).click();
  const cancelled = await at(8);
  await page.getByRole("progressbar", { name: "Загрузка отчёта" }).waitFor();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await deliver(page, cancelled, { json: emptyReport(cancelled) });
  assert.equal((await calls()).at(-1)?.aborted, true);
  assert.equal(await loadReport(page).isEnabled(), true);
  assert.equal(await openReport(page).count(), 0);
});

test("partial coverage keeps search and drill-down local and pins Excel to the dates shown in the report", async t => {
  const { page, at, calls } = await session(t);
  await setDates(page, "2026-11-06");
  await page.getByRole("switch").check();
  await page.getByRole("checkbox", { name: /Включить строки без полного расчёта/ }).check();
  await loadReport(page).click();
  const route = await at(0);
  const data = emptyReport(route);
  data.from = "2026-11-02";
  data.to = "2026-11-05";
  data.coverage = { ...data.coverage, status: "partial", from: data.from, toExclusive: data.to };
  data.totals = { compensation: null, knownCompensation: 987.65, incompleteRows: 1 };
  const full = {
    ...activity, name: "Акция Напитки", from: data.from, to: "2026-11-04", issues: [],
    totals: { compensation: 120, knownCompensation: 120, incompleteRows: 0 },
    branches: [{
      key: "shop-a", name: "Магазин Север", hasSales: true, hasReturns: false, issues: [],
      totals: { compensation: 120, knownCompensation: 120, incompleteRows: 0 },
      rows: [{
        itemKey: "item-a", characteristicKey: null, name: "Товар без штрихкода", barcode: null,
        price: 100, quantity: 6, discountPct: 20, unitCompensation: 20, compensation: 120,
        from: data.from, to: "2026-11-04", issues: []
      }]
    }]
  };
  data.activities = [full, {
    ...full, key: "activity-b", name: "Акция Снеки",
    totals: { compensation: null, knownCompensation: 73.25, incompleteRows: 1 }
  }];
  await route.fulfill({ json: data });
  const requested = /Запрошено: 01\.11\.2026 — 06\.11\.2026/;
  const certified = /В расчёте: 02\.11\.2026 — 04\.11\.2026/;
  await page.getByText(requested).waitFor();
  await page.getByText(certified).waitFor();
  await openReport(page).click();

  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  await dialog.getByText(requested).waitFor();
  await dialog.getByText(certified).waitFor();
  const table = dialog.getByRole("table", { name: "Акции", exact: true });
  const snack = table.getByRole("row").filter({ hasText: "Акция Снеки" });
  assert.match(await snack.innerText(), /73,25\s*₸/);
  assert.match(await snack.innerText(), /Рассчитанная часть/);
  assert.match(await result(page).innerText(), /987,65\s*₸/);
  assert.doesNotMatch(await result(page).innerText(), /Не рассчитано|Нужна проверка/);
  assert.equal(await result(page).getByRole("alert").count(), 0);
  await page.setViewportSize({ width: 375, height: 800 });

  const search = dialog.getByRole("searchbox", { name: "Поиск по акциям" });
  await search.fill("  нАПИТКИ  ");
  await snack.waitFor({ state: "hidden" });
  assert.match(await result(page).innerText(), /987,65\s*₸/, "local search must not turn the server subtotal into a filtered total");
  const drinks = table.getByRole("button", { name: "Акция Напитки" });
  await table.getByRole("row").filter({ hasText: "Акция Напитки" }).getByText(/02\.11\.2026 — 03\.11\.2026 · Магазинов: 1/).waitFor();
  await drinks.press("Enter");
  await table.getByRole("button", { name: "Магазин Север" }).click();
  const product = table.getByRole("button", { name: "Товар без штрихкода" });
  await product.click();
  const calculation = table.getByText("Компенсация на единицу", { exact: true });
  await calculation.waitFor();
  const viewport = dialog.getByRole("region", { name: "Результаты отчёта" });
  assert.equal(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth), true, "expanded tables must fit on mobile");
  await search.fill("совпадений нет");
  await dialog.getByText("Акции не найдены").waitFor();
  await search.fill("напитки");
  await calculation.waitFor();
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await openReport(page).click();
  assert.equal(await search.inputValue(), "напитки");
  await calculation.waitFor();
  await dialog.getByRole("button", { name: "Закрыть" }).click();

  const filenames: string[] = [];
  page.on("download", file => filenames.push(file.suggestedFilename()));
  await excel(page).click();
  const workbook = await at(1);
  assert.deepEqual(Object.fromEntries(query(workbook)), {
    from: "2026-11-01", to: "2026-11-07", calculationMode: "retail-rule", includeIncomplete: "true",
    acceptedFrom: "2026-11-02", acceptedToExclusive: "2026-11-05"
  });
  assert.deepEqual((await calls()).map(call => call.path), [reportPath, excelPath]);
  await workbook.fulfill({ status: 503, json: { error: "Обновите отчёт перед выгрузкой Excel." } });
  const error = page.getByRole("alert").filter({ hasText: "Не удалось скачать Excel" });
  await error.getByRole("button", { name: "Повторить", exact: true }).click();
  const retried = await at(2);
  assert.equal(retried.request().url(), workbook.request().url());
  assert.deepEqual(filenames, [], "an unconfirmed range must not download a file");
  const downloaded = page.waitForEvent("download");
  await retried.fulfill({ contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="partial.xlsx"' }, body: workbookBody });
  assert.equal((await downloaded).suggestedFilename(), "partial.xlsx");
});

test("bonus promotion sales remain visible without the incomplete-compensation filter", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = emptyReport(route);
  data.activities = [{
    ...activity, name: "Акция 3+1", salesOnly: true, from: data.from, to: data.to, issues: [], totals: data.totals,
    branches: [{
      key: "shop", name: "Магазин Север", hasSales: true, hasReturns: true, issues: [],
      totals: data.totals, rows: [{
        itemKey: "gift", characteristicKey: null, name: "Товар по акции", barcode: "001234", price: null,
        quantity: 5, discountPct: null, unitCompensation: null, compensation: null,
        from: data.from, to: data.to, issues: [], sales: { sold: 6, returned: 1, netAmount: 4580 }
      }]
    }]
  }];
  await route.fulfill({ json: data });
  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  await dialog.getByRole("button", { name: "Акция 3+1", exact: true }).click();
  await dialog.getByRole("button", { name: "Магазин Север", exact: true }).click();
  const products = dialog.getByRole("table", { name: "Товары: Магазин Север" });
  await products.getByRole("columnheader", { name: "Сумма продаж нетто, ₸" }).waitFor();
  const product = products.getByRole("button", { name: "Товар по акции" });
  const productRow = products.getByRole("row").filter({ has: page.getByRole("button", { name: "Товар по акции" }) });
  assert.match(await productRow.innerText(), /4\s*580,00\s*₸/);
  assert.equal(await productRow.getByRole("cell", { name: "5", exact: true }).count(), 1);
  await product.click();
  const detail = products.getByRole("row").filter({ has: page.getByText("Продано", { exact: true }) });
  assert.match(await detail.innerText(), /Продано\s+6\s+Возвраты\s+1/);
  assert.equal(await products.getByText("Компенсация на единицу").count(), 0);
  assert.doesNotMatch(await result(page).innerText(), /Строк без расчёта|4\s*580/);
  assert.match(await result(page).innerText(), /только продажи без процента/i);
  if (process.env.COMPENSATION_VISUAL_DIR) {
    const viewport = dialog.getByRole("region", { name: "Результаты отчёта" });
    for (const width of [375, 768, 1280]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme });
      assert.equal(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth), true, `${width} ${colorScheme}`);
      await dialog.screenshot({ path: join(process.env.COMPENSATION_VISUAL_DIR, `${width}-${colorScheme}-bonus.png`), animations: "disabled" });
    }
  }
});

test("the purchase-price preview labels retail replacements and shows their actual price and rate", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = emptyReport(route);
  data.totals = { compensation: 120, knownCompensation: 120, incompleteRows: 0 };
  data.activities = [{
    ...activity, from: data.from, to: data.to, issues: [], totals: data.totals,
    branches: [{ key: "shop", name: "Магазин Север", hasSales: true, hasReturns: false, issues: [],
      totals: data.totals, rows: [{
        itemKey: "item-retail", characteristicKey: null, name: "Товар без цены поступления", barcode: "000123",
        retailFallback: true, price: 1200, discountPct: 10, unitCompensation: 120, quantity: 1, compensation: 120,
        from: data.from, to: data.to, issues: []
      }] }]
  }];
  await route.fulfill({ json: data });
  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  await dialog.getByText(/нет подтверждённой цены поступления.*розничная цена.*процент из правила/i).waitFor();
  await dialog.getByRole("button", { name: activity.name, exact: true }).click();
  await dialog.getByRole("button", { name: "Магазин Север", exact: true }).click();
  const products = dialog.getByRole("table", { name: "Товары: Магазин Север" });
  await products.getByText("Розничная замена", { exact: true }).waitFor();
  await products.getByRole("button", { name: "Товар без цены поступления", exact: true }).click();
  await products.getByText("Розничная цена до скидки", { exact: true }).waitFor();
  await products.getByText("Процент из правила скидки", { exact: true }).waitFor();
  assert.doesNotMatch(await products.innerText(), /Процент из названия акции/);
  if (process.env.COMPENSATION_VISUAL_DIR) {
    const viewport = dialog.getByRole("region", { name: "Результаты отчёта" });
    for (const width of [375, 768, 1280]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme });
      assert.ok(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth), `${width} ${colorScheme}`);
      await dialog.screenshot({ path: join(process.env.COMPENSATION_VISUAL_DIR, `${width}-${colorScheme}-replacement.png`), animations: "disabled" });
    }
  }
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await page.getByText("Как считается", { exact: true }).click();
  await page.locator("details.compensation-method[open]").getByText(
    /нет подтверждённой цены поступления.*розничная цена.*процент из правила/i
  ).waitFor();
});

test("partial coverage limits the no-movements notice whether inactive promotions are hidden or shown", async t => {
  const { page, at } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).click();
  const route = await at(0);
  const data = emptyReport(route);
  data.from = "2026-11-02";
  data.to = "2026-11-05";
  data.coverage = { ...data.coverage, status: "partial", from: data.from, toExclusive: data.to };
  data.activities = [{
    ...activity, from: "2026-11-02", to: "2026-11-04", issues: [], totals: { compensation: 0, knownCompensation: 0, incompleteRows: 0 },
    branches: [{ key: "shop", name: "Магазин", hasSales: false, hasReturns: false, rows: [], issues: [],
      totals: { compensation: 0, knownCompensation: 0, incompleteRows: 0 } }]
  }];
  await route.fulfill({ json: data });
  await openReport(page).click();
  const dialog = page.getByRole("dialog", { name: "Компенсации" });
  const message = "За расчётный период продаж и возвратов не было";
  await dialog.getByRole("heading", { name: message }).waitFor();
  await dialog.getByRole("checkbox", { name: /Показать без движений/ }).check();
  await dialog.getByRole("table", { name: "Акции", exact: true }).waitFor();
  await dialog.getByText(message, { exact: true }).waitFor();
});

test("unavailable coverage shows an empty calculated subtotal without enabling unpinned export", async t => {
  const { page, at, calls } = await session(t);
  await setDates(page, "2026-11-06");
  await loadReport(page).press("Enter");
  const route = await at(0);
  const cancel = page.getByRole("button", { name: "Отменить", exact: true });
  await cancel.waitFor();
  assert.equal(await cancel.evaluate(el => document.activeElement === el), true);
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
  assert.deepEqual(await calls(), [{ path: reportPath, aborted: false }]);
});
