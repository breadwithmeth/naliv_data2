import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { after, before, test, type TestContext } from "node:test";
import type { Page, Route } from "playwright";
import type { CompensationActivityOption, MarketingCompensationReport } from "../src/api";
import { startTurnoverBrowser, workbookMime, type TurnoverBrowser } from "./turnover-browser";

const reportPath = "/api/marketing/compensations";
const listPath = `${reportPath}/activities`;
const excelPath = `${reportPath}.xlsx`;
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
  return {
    from: params.get("from")!, to: params.get("to")!, activityKey: params.get("activityKey"),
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
  await workbook.fulfill({ contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="compensation.xlsx"' }, body: "fixture" });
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
  await deliver(page, workbook, { contentType: workbookMime, headers: { "Content-Disposition": 'attachment; filename="stale.xlsx"' }, body: "stale" });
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
