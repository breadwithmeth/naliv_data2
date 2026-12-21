import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import ExcelJS from "exceljs";
import type { Page, Route } from "playwright";
import { previewPath, workbookMime, workbookPath } from "./turnover-browser";
import { report, browser, loadButton, openButton, excelButton, closeButton, collapseAll, products, query, frame, setDates, session, ready, open, view, names, setRows, backgroundPosition } from "./turnover-report-fixture";

interface TransportTrace {
  aborted: string[];
  consumed: string[];
}

type TracedWindow = Window & { turnoverTransport: TransportTrace };

async function traceTransport(page: Page, surviveAbort = false) {
  await page.addInitScript(({ previewPath, workbookPath, surviveAbort }) => {
    const trace = (window as TracedWindow).turnoverTransport = { aborted: [], consumed: [] };
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const isPreview = url.pathname === previewPath;
      if (!isPreview && url.pathname !== workbookPath) return fetch(input, init);
      init?.signal?.addEventListener("abort", () => trace.aborted.push(url.href), { once: true });
      // Model a response whose transport already crossed the abort boundary.
      const response = await fetch(input, isPreview && surviveAbort ? { ...init, signal: undefined } : init);
      if (isPreview && surviveAbort) {
        const tag = response.headers.get("X-Test-Generation")!;
        return new Response(response.body!.pipeThrough(new TransformStream({
          flush() { trace.consumed.push(tag); }
        })), { headers: response.headers });
      }
      return response;
    };
  }, { previewPath, workbookPath, surviveAbort });
}

async function assertAborted(page: Page, route: Route) {
  await page.waitForFunction(url => (window as TracedWindow).turnoverTransport.aborted.includes(url), route.request().url());
}

test("A → B → A ignores late results even when older transports still deliver their bodies", async t => {
  const app = await browser.session(t);
  const { page, previews, workbooks } = app;
  await traceTransport(page, true);
  await app.goto();
  await loadButton(page).waitFor();
  await setDates(page);
  const search = page.getByRole("searchbox", { name: "Товар", exact: true });
  const loading = page.getByRole("progressbar", { name: "Загрузка отчёта" });
  const captured: Route[] = [];
  for (const [index, value] of ["A", "B", "A"].entries()) {
    await search.fill(value);
    await loadButton(page).click();
    const request = await previews.at(index);
    assert.equal(query(request).get("search"), value);
    await loading.waitFor();
    captured.push(request);
  }
  await search.press("Enter");
  await search.press("Enter");
  assert.equal(previews.count, 3);
  assert.equal(await openButton(page).count(), 0);
  assert.equal(await excelButton(page).count(), 0);
  await assertAborted(page, captured[0]);
  await assertAborted(page, captured[1]);
  for (const index of [1, 0, 2]) {
    const data = report();
    data.generatedAt = `2026-11-04T0${index}:00:00.000Z`;
    data.rows[0].name = index === 2 ? "Current A" : `Stale ${index}`;
    await captured[index].fulfill({ json: data, headers: { "X-Test-Generation": data.generatedAt } });
    await page.waitForFunction(tag => (window as TracedWindow).turnoverTransport.consumed.includes(tag), data.generatedAt);
    if (index !== 2) {
      await frame(page);
      assert.equal(await loading.isVisible(), true);
      assert.equal(await openButton(page).count(), 0);
    }
  }
  const dialog = await open(page);
  assert.deepEqual(await names(dialog), ["Current A"]);
  assert.equal(workbooks.count, 0);
});

test("reduced motion shows elapsed time instead of a frozen bar, then the report refusal replaces it", async t => {
  const app = await browser.session(t);
  const { page, previews } = app;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await app.goto();
  await setDates(page);
  await loadButton(page).click();
  const pending = await previews.at(0);
  const timer = page.getByRole("timer");
  await timer.filter({ hasText: /Прошло 0:0[1-9]/ }).waitFor();
  assert.equal(await page.getByRole("progressbar").count(), 0);
  const reason = "Недостаточно памяти для этого отчёта. Уменьшите период или уточните фильтры.";
  await pending.fulfill({ status: 503, json: { code: "REPORT_UNAVAILABLE", error: reason } });
  await page.getByRole("alert").filter({ hasText: reason }).waitFor();
  assert.equal(await timer.count(), 0);
  assert.equal(await loadButton(page).isEnabled(), true);
});

test("JSON cancellation and failure never enable Excel; retry can load an empty selection", async t => {
  const app = await browser.session(t);
  const { page, previews } = app;
  await traceTransport(page);
  await app.goto();
  await loadButton(page).waitFor();
  await setDates(page);
  await loadButton(page).click();
  const cancelled = await previews.at(0);
  await page.getByRole("progressbar", { name: "Загрузка отчёта" }).waitFor();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await assertAborted(page, cancelled);
  assert.equal(await page.getByRole("progressbar").count(), 0);
  assert.equal(await loadButton(page).isEnabled(), true);
  assert.equal(await excelButton(page).count(), 0);
  assert.equal(await page.getByRole("alert").count(), 0);
  await loadButton(page).click();
  await (await previews.at(1)).fulfill({ status: 422, json: { error: "Тестовая ошибка JSON" } });
  await page.getByRole("alert").filter({ hasText: "Тестовая ошибка JSON" }).waitFor();
  assert.equal(await openButton(page).count(), 0);
  assert.equal(await excelButton(page).count(), 0);
  const empty = report();
  setRows(empty, []);
  empty.warnings = ["Фильтрам не соответствуют наблюдаемые остатки."];
  await ready(app, empty);
  assert.equal(await excelButton(page).isEnabled(), true);
  const dialog = await open(page);
  await dialog.getByText(/По выбранным условиям товаров нет\. Закройте отчёт и измените параметры\./).waitFor();
  assert.equal(await dialog.locator('tfoot, th[scope="rowgroup"], [aria-label="Показатель не рассчитан"]').count(), 0);
  await dialog.getByText(/Предупреждения/).click();
  assert.equal(await dialog.getByText(empty.warnings[0]).isVisible(), true);
  await closeButton(dialog).click();
  const download = page.waitForEvent("download");
  await excelButton(page).click();
  const emptyBook = new ExcelJS.Workbook();
  emptyBook.addWorksheet("Кратко");
  await (await app.workbooks.at(0)).fulfill({
    contentType: workbookMime, headers: { "content-disposition": 'attachment; filename="empty.xlsx"' },
    body: Buffer.from(await emptyBook.xlsx.writeBuffer())
  });
  assert.equal((await download).suggestedFilename(), "empty.xlsx");
});

test("all-filtered results explain the calculation filter without an unavailable footer", async t => {
  const data = report();
  data.rows[0].turnoverQtyDays = null;
  const { dialog } = await view(t, data);
  assert.match(await dialog.textContent() ?? "", /Все строки.*исключены.*Закройте отчёт и измените параметры.*включить/s);
  assert.equal(await dialog.locator('tfoot, [aria-label="Показатель не рассчитан"]').count(), 0);
});

test("Excel cancel and error preserve the JSON; a collapsed report still downloads the full book once", async t => {
  const app = await browser.session(t);
  const { page, workbooks, previews } = app;
  await traceTransport(page);
  await app.goto();
  await loadButton(page).waitFor();
  await setDates(page);
  await page.getByRole("searchbox", { name: "Товар", exact: true }).fill("  Товар 0  ");
  await page.getByLabel("Разбить по магазинам").check();
  const data = report();
  data.params.profile = "summary";
  data.generation = "a".repeat(64);
  const preview = await ready(app, data);
  const dialog = await open(page);
  await collapseAll(dialog).click();
  assert.equal(await products(dialog).count(), 0);
  await closeButton(dialog).click();
  const downloads: string[] = [];
  page.on("download", event => downloads.push(event.suggestedFilename()));
  await excelButton(page).dblclick();
  const cancelled = await workbooks.at(0);
  await page.getByRole("progressbar", { name: "Загрузка Excel" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Формируем Excel…" }).isEnabled(), false);
  assert.equal(workbooks.count, 1);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await assertAborted(page, cancelled);
  assert.equal(await openButton(page).isEnabled(), true);
  await excelButton(page).click();
  const failed = await workbooks.at(1);
  await failed.fulfill({ status: 422, json: { error: "Тестовая ошибка Excel" } });
  await page.getByRole("alert").filter({ hasText: "Тестовая ошибка Excel" }).waitFor();
  await open(page);
  assert.equal(await products(dialog).count(), 0);
  await closeButton(dialog).click();
  const downloadEvent = page.waitForEvent("download");
  await excelButton(page).click();
  const request = await workbooks.at(2);
  for (const workbook of [cancelled, failed, request]) {
    const expected = query(preview);
    expected.set("generation", data.generation);
    assert.deepEqual([...query(workbook)].sort(), [...expected].sort());
    assert.equal(workbook.request().headers().accept, workbookMime);
  }
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Кратко");
  workbook.addWorksheet("Товары").addRow([data.rows[0].name, 25]);
  const filename = "Оборачиваемость.xlsx";
  await request.fulfill({
    contentType: workbookMime,
    headers: { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` },
    body: Buffer.from(await workbook.xlsx.writeBuffer())
  });
  const downloaded = await downloadEvent;
  assert.equal(downloaded.suggestedFilename(), filename);
  const result = new ExcelJS.Workbook();
  await result.xlsx.readFile(await downloaded.path());
  assert.deepEqual(result.getWorksheet("Товары")?.getRow(1).values, [, "Товар 0", 25]);
  assert.deepEqual(downloads, [filename]);
  assert.equal(previews.count, 1);
  assert.equal(workbooks.count, 3);
});

test("a truncated Excel response shows an error instead of downloading the file", async t => {
  const app = await session(t);
  const { page, workbooks } = app;
  await ready(app, report());
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Товары").addRow(["Товар 0", 25]);
  const body = Buffer.from(await workbook.xlsx.writeBuffer()).subarray(0, 1869);
  const downloads: string[] = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  await excelButton(page).click();
  const request = await workbooks.at(0);
  const error = page.getByRole("alert").getByText("Excel-файл получен не полностью. Повторите выгрузку.", { exact: true });
  const outcome = Promise.race([
    error.waitFor().then(() => "error"),
    page.waitForEvent("download").then(file => file.suggestedFilename())
  ]);
  await request.fulfill({
    status: 200, contentType: workbookMime, body,
    headers: { "content-disposition": 'attachment; filename="turnover.xlsx"' }
  });
  assert.equal(await outcome, "error");
  assert.deepEqual(downloads, []);
});

test("standard Excel download preserves the loaded selection for network and store-split reports", async t => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Продажи за период").addRow(["Товар 0", 25]);
  const body = Buffer.from(await workbook.xlsx.writeBuffer());
  for (const profile of ["sample", "summary"] as const) {
    const app = await session(t);
    const { page, previews, workbooks } = app;
    const split = page.getByLabel("Разбить по магазинам");
    if (profile === "summary") await split.check();
    const data = report();
    data.params.profile = profile;
    data.generation = "d".repeat(64);
    const preview = await ready(app, data);
    const expected = query(preview);
    assert.equal(expected.get("profile"), profile);
    expected.set("generation", data.generation);

    const actions = page.locator(".turnover-download-actions");
    assert.equal(await actions.getByRole("checkbox").count(), 0, "there is no workbook layout to choose");
    const downloadEvent = page.waitForEvent("download");
    await excelButton(page).click();
    const request = await workbooks.at(0);
    assert.deepEqual([...query(request)].sort(), [...expected].sort());
    await request.fulfill({ contentType: workbookMime, body,
      headers: { "content-disposition": 'attachment; filename="turnover.xlsx"' } });
    const downloaded = await downloadEvent;
    assert.equal(downloaded.suggestedFilename(), "turnover.xlsx");
    const result = new ExcelJS.Workbook();
    await result.xlsx.readFile(await downloaded.path());
    assert.deepEqual(result.getWorksheet("Продажи за период")?.getRow(1).values, [, "Товар 0", 25]);
    assert.equal(previews.count, 1);
    assert.equal(workbooks.count, 1);
  }
});

test("standard report actions fit on mobile, tablet and desktop", async t => {
  const app = await session(t);
  const { page } = app;
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await ready(app, report());
  const snapshots = process.env.TURNOVER_LAYOUT_VISUAL_DIR;
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      if (snapshots) {
        await page.screenshot({ path: join(snapshots, `${width}-${colorScheme}.png`), fullPage: true, animations: "disabled" });
      }
      for (const action of [openButton(page), excelButton(page)]) {
        const bounds = await action.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width, `${width} ${colorScheme}: report action is on screen`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${width} ${colorScheme}: viewport fits`);
    }
  }
  assert.deepEqual(errors, []);
});

test("a changed report revision offers a fresh preview instead of retrying a stale download", async t => {
  const app = await session(t);
  const data = { ...report(), generation: "b".repeat(64) };
  await ready(app, data);
  await excelButton(app.page).click();
  const download = await app.workbooks.at(0);
  assert.equal(query(download).get("generation"), data.generation);
  await download.fulfill({ status: 409, json: { error: "Изменились данные. Загрузите отчёт заново." } });
  await app.page.getByRole("alert").filter({ hasText: "Изменились данные" }).waitFor();
  await ready(app, { ...data, generation: "c".repeat(64) });
  assert.equal(await openButton(app.page).isEnabled(), true);
});

test("a legacy bookmark replaces the old query and cannot open a report without a signed-in session", async t => {
  const app = await browser.session(t, { signedIn: false, path: "/reports/turnover?from=2026-11-01&to=2026-11-03&search=Legacy" });
  const { page } = app;
  await page.addInitScript(() => {
    if (location.pathname === "/reports/turnover") sessionStorage.setItem("bookmarkHistory", String(history.length));
  });
  await app.goto();
  await page.getByRole("region", { name: "Авторизация" }).waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash, "/#stock/turnover");
  assert.equal(await page.evaluate(() => String(history.length) === sessionStorage.getItem("bookmarkHistory")), true);
  assert.equal(await loadButton(page).count(), 0);
  assert.equal(app.previews.count, 0);
  await page.getByLabel("Электронная почта").fill("turnover@example.test");
  await page.getByLabel("Пароль").fill("fixture-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await loadButton(page).waitFor();
  assert.equal(await page.getByRole("searchbox", { name: "Товар", exact: true }).inputValue(), "");
  assert.equal(await page.locator("dialog").count(), 0);
  assert.equal(app.previews.count, 0);
});

test("logout in another tab destroys an open dialog, aborts its Excel and resets the next session", async t => {
  const app = await browser.session(t);
  const { page, context, workbooks } = app;
  await traceTransport(page);
  await app.goto();
  await loadButton(page).waitFor();
  await setDates(page);
  await ready(app, report());
  await excelButton(page).click();
  const pending = await workbooks.at(0);
  const background = await backgroundPosition(page);
  const dialog = await open(page);
  const secondTab = await context.newPage();
  await traceTransport(secondTab);
  await secondTab.goto("/#stock/turnover");
  await loadButton(secondTab).waitFor();
  await setDates(secondTab);
  await loadButton(secondTab).click();
  const pendingPreview = await app.previews.at(1);
  await secondTab.locator(".account-menu summary").click();
  await secondTab.getByRole("button", { name: "Выйти", exact: true }).click();
  await page.getByRole("region", { name: "Авторизация" }).waitFor();
  await assertAborted(page, pending);
  await assertAborted(secondTab, pendingPreview);
  assert.equal(app.logoutCount, 1);
  assert.equal(await page.locator("dialog, .turnover-preview-table").count(), 0);
  assert.deepEqual((await backgroundPosition(page)).slice(2), background.slice(2));
  await page.getByLabel("Электронная почта").fill("turnover@example.test");
  await page.getByLabel("Пароль").fill("fixture-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await loadButton(page).waitFor();
  assert.equal(await openButton(page).count(), 0);
  assert.equal(await excelButton(page).count(), 0);
  assert.equal(app.previews.count, 2);
});
