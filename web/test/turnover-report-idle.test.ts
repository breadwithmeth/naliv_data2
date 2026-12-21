import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import type { TurnoverPreview, TurnoverPreviewRow } from "../src/api";
import { row, report, loadButton, closeButton, groups, setDates, ready, open, view, cellText, setRows } from "./turnover-report-fixture";

function stockRow(index: number, store: "a" | "b", group: string, idle: boolean): TurnoverPreviewRow {
  return {
    ...row(index), storeKey: `store-${store}`, storeName: `Магазин ${store.toUpperCase()}`,
    rootGroupKey: group, rootGroupName: `Группа ${group}`, closingQty: 4 + index, closingCost: 100 * (index + 1),
    ...(idle ? { idleStock: true as const, turnoverQty: 0, turnoverQtyDays: null, turnoverCost: 0, turnoverCostDays: null,
      periodSales: { quantity: 0, cost: 0, revenue: 0, averageDailyQty: 0, averageDailyCost: 0 } } : {})
  };
}

function idleReport(): TurnoverPreview {
  const data = report();
  data.params.profile = "summary";
  data.idleStockCertified = true;
  setRows(data, [
    stockRow(0, "a", "g1", true), stockRow(1, "a", "g1", false), stockRow(2, "a", "g1", false), stockRow(3, "a", "g2", true),
    stockRow(4, "b", "g1", false), stockRow(5, "b", "g1", false)
  ]);
  return data;
}

const idleRows = (dialog: Locator) => dialog.locator("tr.turnover-idle-total");
const idleTexts = (dialog: Locator) => idleRows(dialog).evaluateAll(rows =>
  rows.map(item => (item as HTMLElement).innerText.replace(/\s+/g, " ").trim()));

test("ТБД is calculated separately for every category, every store and the whole selection", async t => {
  const data = idleReport();
  data.excludedIncompleteRows = 3;
  const { dialog } = await view(t, data);
  assert.deepEqual(await idleTexts(dialog), [
    "ТБД по категории ТБД 33,33 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 1 из 3 SKU остаток: 4 шт 100 ₸",
    "ТБД по категории ТБД 100 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 1 из 1 SKU остаток: 7 шт 400 ₸",
    "ТБД по магазину ТБД 50 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 2 из 4 SKU остаток: 11 шт 500 ₸",
    "ТБД по категории ТБД 0 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 0 из 2 SKU",
    "ТБД по магазину ТБД 0 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 0 из 2 SKU",
    "ТБД по всему отбору ТБД 33,33 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 2 из 6 позиций (магазин × SKU) остаток: 11 шт 500 ₸"
  ]);
  assert.match(await groups(dialog).first().innerText(), /без движения: 1 · ТБД 33,33 %/);
  const summary = dialog.locator(".turnover-idle-summary");
  assert.match(await summary.locator("summary").innerText(),
    /ТБД 33,33 % · без движения 2 из 6 позиций \(магазин × SKU\) · за прошлый месяц не рассчитан · за прошлый квартал не рассчитан · сумма остатков 500\s₸ · без учёта 3 строк без полного расчёта/);
  await summary.locator("summary").click();
  const stores = summary.locator("tbody tr");
  assert.deepEqual(await cellText(stores.nth(0).locator("th, td")), ["Магазин A", "2", "4", "50 %", "не рассчитан", "не рассчитан", "500"]);
  assert.deepEqual(await cellText(stores.nth(1).locator("th, td")), ["Магазин B", "0", "2", "0 %", "не рассчитан", "не рассчитан", "—"]);
  await summary.getByRole("button", { name: "Магазин B", exact: true }).click();
  await dialog.locator("tr[data-turnover-boundary=store]").nth(1).waitFor();
});

test("the idle summary and store table retain exact, partial and unknown idle balance values", async t => {
  const data = idleReport();
  Object.assign(data.rows[0], { closingCost: 9007199254740992, exact: { closingCost: "9007199254740992.02" } });
  data.rows[3].closingCost = null;
  data.rows[4] = { ...stockRow(4, "b", "g1", true), closingCost: null };
  const { dialog } = await view(t, data);
  const summary = dialog.locator(".turnover-idle-summary > summary");
  assert.match((await summary.innerText()).replace(/\s+/g, " "), /сумма остатков 9 007 199 254 740 992,02 ₸ Неполная сумма/);
  await summary.click();
  const table = dialog.getByRole("table", { name: "ТБД по магазинам", exact: true });
  const heading = table.getByRole("columnheader", { name: "Сумма остатков товаров без движения, ₸", exact: true });
  const column = await heading.evaluate(header => (header as HTMLTableCellElement).cellIndex);
  assert.deepEqual(await cellText(table.locator("tbody tr").locator(`td:nth-child(${column + 1})`)),
    ["9 007 199 254 740 992,02 Неполная сумма", "—"]);
});

test("the preview help opens by keyboard and fits alongside the idle summary at three widths", async t => {
  const { page, dialog } = await view(t, idleReport());
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  const opener = dialog.getByRole("button", { name: "Как считаются показатели", exact: true });
  const help = page.getByRole("dialog", { name: "Как считаются показатели", exact: true });
  const close = help.getByRole("button", { name: "Закрыть", exact: true });
  const tableHeader = dialog.getByRole("columnheader", { name: "Излишек запаса, ₸", exact: true });
  const idleSummary = dialog.locator(".turnover-idle-summary > summary");
  const snapshots = process.env.TURNOVER_LAYOUT_VISUAL_DIR;
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await tableHeader.scrollIntoViewIfNeeded();
      assert.equal(await tableHeader.isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await dialog.evaluate(element => element.scrollWidth - element.clientWidth), 0);
      const capture = (state: string) => snapshots && page.screenshot({
        path: join(snapshots, `preview-${state}-${width}-${colorScheme}.png`), animations: "disabled"
      });
      await capture("excess");
      await idleSummary.click();
      assert.equal(await dialog.getByRole("table", { name: "ТБД по магазинам", exact: true }).isVisible(), true);
      assert.equal(await dialog.evaluate(element => element.scrollWidth - element.clientWidth), 0);
      await capture("idle");
      await idleSummary.click();
      await opener.focus();
      await opener.press("Enter");
      await help.waitFor();
      assert.equal(await close.evaluate(button => button === document.activeElement), true);
      assert.equal(await help.getByText("Излишек запаса, ₸", { exact: true }).isVisible(), true);
      assert.equal(await help.getByText("Сумма остатков товаров без движения, ₸", { exact: true }).isVisible(), true);
      const bounds = await help.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 820);
      assert.equal(await help.evaluate(element => element.scrollWidth - element.clientWidth), 0);
      await capture("help");
      if (colorScheme === "light") await page.keyboard.press("Escape");
      else await close.click();
      await help.waitFor({ state: "hidden" });
      assert.equal(await dialog.isVisible(), true);
      assert.equal(await opener.evaluate(button => button === document.activeElement), true);
    }
  }
  assert.deepEqual(errors, []);
});

test("a view filter changes the shown rows but not the ТБД of a category header, and «скрыто» counts only visible options", async t => {
  const data = idleReport();
  const app = await view(t, data);
  const { dialog, page } = app;
  assert.match(await groups(dialog).first().innerText(), /3 · без движения: 1 · ТБД 33,33 %/);
  await dialog.getByRole("button", { name: /^Фильтры/ }).click();
  await dialog.getByRole("checkbox", { name: "Без движения", exact: true }).check();
  assert.match(await groups(dialog).first().innerText(), /1 · без движения: 1 · ТБД 33,33 %/);
  assert.deepEqual((await idleTexts(dialog)).slice(0, 1), ["ТБД по категории ТБД 33,33 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан без движения: 1 из 3 SKU остаток: 4 шт 100 ₸"]);

  await dialog.getByRole("button", { name: /^Итоги/ }).click();
  await dialog.getByRole("checkbox", { name: "По магазинам", exact: true }).uncheck();
  assert.equal((await dialog.getByRole("button", { name: /^Итоги/ }).textContent())?.trim(), "Итоги · скрыто 1");
  await closeButton(dialog).click();
  data.params.profile = "sample";
  await page.getByLabel("Разбить по магазинам").uncheck();
  await ready(app, data);
  const flat = await open(page);
  assert.equal((await flat.getByRole("button", { name: /^Итоги/ }).textContent())?.trim(), "Итоги");
});

test("the ТБД label does not make idle product cells bold", async t => {
  const { dialog } = await view(t, idleReport());
  const weight = (locator: Locator) => locator.first().evaluate(element => getComputedStyle(element).fontWeight);
  assert.notEqual(await weight(dialog.locator("td.turnover-idle-label")), "700");
  assert.equal(await weight(dialog.locator(".turnover-idle-total-label")), "700");
});

test("totals open as the familiar list; the block view is opt-in and survives a reload", async t => {
  const data = idleReport();
  const app = await view(t, data);
  const { dialog, page } = app;
  const table = dialog.locator("table.turnover-preview-table");
  const isBlocks = (scope: Locator) => scope.evaluate(element => element.classList.contains("turnover-totals-blocks"));
  const background = (locator: Locator) => locator.first().evaluate(element => getComputedStyle(element).backgroundColor);
  assert.equal(await isBlocks(table), false);
  const categoryRow = dialog.locator("tr.turnover-total-category.turnover-quantity-total");
  const listBackground = await background(categoryRow);
  await dialog.getByRole("button", { name: /^Итоги/ }).click();
  assert.equal(await dialog.getByRole("radio", { name: "Список", exact: true }).isChecked(), true);
  await dialog.getByRole("radio", { name: "Блоки по уровням", exact: true }).check();
  assert.equal(await isBlocks(table), true);
  assert.notEqual(await background(categoryRow), listBackground);
  assert.equal((await dialog.getByRole("button", { name: /^Итоги/ }).textContent())?.trim(), "Итоги");

  await page.reload();
  await loadButton(page).waitFor();
  await setDates(page, data.params.from, "2026-11-03");
  await page.getByLabel("Разбить по магазинам").check();
  await ready(app, data);
  const again = await open(page);
  assert.equal(await isBlocks(again.locator("table.turnover-preview-table")), true);
});

test("totals hide by level and by kind, the choice survives a page reload and can be reset", async t => {
  const data = idleReport();
  const app = await view(t, data);
  const { dialog, page } = app;
  const quantity = dialog.locator("tr.turnover-quantity-total");
  const money = dialog.locator("tr.turnover-money-total");
  const idle = idleRows(dialog);
  const counts = async () => [await quantity.count(), await money.count(), await idle.count()];
  const toggle = dialog.getByRole("button", { name: /^Итоги/ });
  await toggle.click();
  const panel = dialog.getByRole("group", { name: "Настройка итогов" });
  const box = (name: string) => panel.getByRole("checkbox", { name, exact: true });
  assert.deepEqual(await counts(), [4, 4, 6]);

  await box("Единицы измерения").uncheck();
  assert.deepEqual(await counts(), [0, 4, 6]);
  assert.equal((await toggle.textContent())?.trim(), "Итоги · скрыто 1");
  await box("Деньги, ₸").uncheck();
  await box("Товары без движения (ТБД)").uncheck();
  assert.deepEqual(await counts(), [0, 0, 0]);
  assert.equal(await dialog.locator("tfoot").count(), 0);
  assert.equal(await dialog.locator(".turnover-idle-summary").count(), 0);
  await panel.getByRole("button", { name: "Показать все итоги", exact: true }).click();
  assert.deepEqual(await counts(), [4, 4, 6]);
  assert.equal((await toggle.textContent())?.trim(), "Итоги");

  await box("По категориям").uncheck();
  assert.deepEqual(await counts(), [1, 1, 3]);
  await box("По всему отбору").uncheck();
  assert.deepEqual(await counts(), [0, 0, 2]);
  assert.equal(await dialog.locator("tfoot").count(), 0);

  await page.reload();
  await loadButton(page).waitFor();
  await setDates(page, data.params.from, "2026-11-03");
  await page.getByLabel("Разбить по магазинам").check();
  await ready(app, data);
  const again = await open(page);
  assert.equal((await again.getByRole("button", { name: /^Итоги/ }).textContent())?.trim(), "Итоги · скрыто 2");
  assert.deepEqual([await again.locator("tr.turnover-quantity-total").count(), await idleRows(again).count()], [0, 2]);
  await again.getByRole("button", { name: /^Итоги/ }).click();
  await again.getByRole("button", { name: "Показать все итоги", exact: true }).click();
  assert.equal(await idleRows(again).count(), 6);
});

test("ТБД stays visible in every category header, marked unconfirmed, when absence of movement is not certified", async t => {
  const data = idleReport();
  data.idleStockCertified = false;
  setRows(data, data.rows.map(item => { const { idleStock, ...rest } = item; return rest; }));
  const { dialog } = await view(t, data);
  assert.equal(await idleRows(dialog).count(), 0);
  assert.equal(await dialog.locator(".turnover-idle-summary").count(), 0);
  for (const text of await groups(dialog).evaluateAll(items => items.map(item => (item as HTMLElement).innerText))) {
    assert.match(text, /ТБД [\d\s,]+ % \(не подтверждён\)/);
  }
  assert.match(await dialog.getByRole("status").filter({ hasText: "ТБД не подтверждён" }).innerText(), /не подтверждена полная загрузка/);
  await dialog.getByRole("button", { name: /^Итоги/ }).click();
  assert.equal(await dialog.getByRole("checkbox", { name: "Товары без движения (ТБД)", exact: true }).isDisabled(), true);
  assert.ok(await dialog.locator("tr.turnover-quantity-total").count() > 0);
});


function priorIdleReport(): TurnoverPreview {
  const data = idleReport();
  const [month, quarter] = [[true, false, false, true, false, null], [false, false, false, false, false, false]];
  data.rows.forEach((item, index) => { item.idlePrevMonth = month[index] as boolean | null; item.idlePrevQuarter = quarter[index]; });
  data.idleWindows = {
    month: { from: "2026-10-01", to: "2026-11-01", certified: true },
    quarter: { from: "2026-07-01", to: "2026-10-01", certified: false }
  };
  return data;
}

test("prior-period ТБД is shown for a certified window, as «не рассчитан» for an uncertified one or an unproven row", async t => {
  const { dialog } = await view(t, priorIdleReport());
  const texts = (await idleTexts(dialog)).map(text => text.replace(/ без движения.*$/, ""));
  assert.deepEqual(texts, [
    "ТБД по категории ТБД 33,33 % за прошлый месяц 33,33 % · за прошлый квартал не рассчитан",
    "ТБД по категории ТБД 100 % за прошлый месяц 100 % · за прошлый квартал не рассчитан",
    "ТБД по магазину ТБД 50 % за прошлый месяц 50 % · за прошлый квартал не рассчитан",
    "ТБД по категории ТБД 0 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан",
    "ТБД по магазину ТБД 0 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан",
    "ТБД по всему отбору ТБД 33,33 % за прошлый месяц не рассчитан · за прошлый квартал не рассчитан"
  ], "a quarter that is all false but uncertified must not read as 0 %; one null row makes its scopes unproven");
  const summary = dialog.locator(".turnover-idle-summary");
  assert.match((await summary.locator("summary").innerText()).replace(/\s+/g, " "),
    /за прошлый месяц не рассчитан · за прошлый квартал не рассчитан/);
  await summary.locator("summary").click();
  const stores = summary.locator("tbody tr");
  assert.deepEqual(await cellText(summary.locator("thead th")),
    ["Магазин", "Без движения", "Всего SKU", "ТБД", "ТБД, прошлый месяц", "ТБД, прошлый квартал", "Сумма остатков товаров без движения, ₸"]);
  assert.deepEqual((await cellText(stores.nth(0).locator("th, td"))).slice(4, 6), ["2 из 4 (50 %)", "не рассчитан"]);
  assert.deepEqual((await cellText(stores.nth(1).locator("th, td"))).slice(4, 6), ["не рассчитан", "не рассчитан"]);
});
