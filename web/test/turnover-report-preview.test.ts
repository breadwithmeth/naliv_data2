import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import { turnoverCoefficientBand } from "../../api/src/services/turnover-domain";
import type { TurnoverPreviewRow } from "../src/api";
import { row, report, browser, collapseAll, products, groups, viewport, sticky, overallTotals, storeTotals, quantityTotals, financialTotal, frame, setDates, ready, open, view, productRow, cellText, cells, moneyCells, quantityCells, names, setRows, scrollPosition } from "./turnover-report-fixture";

test("preview filters show matching rows but keep the full category's daily subtotal", async t => {
  const data = report();
  data.params.includeIncomplete = true;
  const item = (index: number, unit: string, unitKey: string, quantities: number[], unvalued = false): TurnoverPreviewRow => {
    const base = row(index);
    return { ...base, unit, closingQty: quantities.at(-1)!, averageQty: index === 0 ? 100 : index === 1 ? 200 : 12,
      daily: base.daily.map((day, i) => ({ ...day, unit, unitKey, quantity: quantities[i],
        stockCost: unvalued && i === 1 ? null : quantities[i] * 10 })) };
  };
  const first = item(0, "кг", "kg", [100, 0, 0]);
  const ice = { ...item(1, "кг", "kg", [0, 0, 200]), name: "Бар Лед весовой", article: "1253", idleStock: true as const };
  setRows(data, [first, ice, item(2, "л", "liter", [12, 12, 12], true)]);
  const { dialog, previews, workbooks } = await view(t, data);
  const filters = dialog.getByRole("button", { name: /^Фильтры/ });
  assert.equal(await filters.count(), 1);
  assert.equal(await dialog.getByRole("searchbox").count(), 0);
  await filters.click();
  await dialog.getByLabel("Единица измерения").selectOption({ label: "кг" });
  assert.deepEqual(await names(dialog), ["Товар 0", "Бар Лед весовой"]);
  await dialog.getByLabel("Средний запас от").fill("150");
  assert.deepEqual(await names(dialog), ["Бар Лед весовой"]);
  await dialog.getByRole("checkbox", { name: "Без движения", exact: true }).check();
  assert.deepEqual(await names(dialog), ["Бар Лед весовой"]);
  await dialog.getByRole("searchbox", { name: "Товар или артикул" }).fill("1253");
  assert.deepEqual(await names(dialog), ["Бар Лед весовой"]);
  const total = (unit: string) => dialog.getByRole("rowheader", { name: `ИТОГО по категории, ${unit}`, exact: true }).locator("..");
  assert.equal((await quantityCells(total("кг")))[3], "150", "average of 100, 0, 200, not 100 + 200 or the visible 200");
  assert.equal((await quantityCells(total("л")))[3], "12", "quantity units stay separate and filter only changes the view");
  assert.equal((await moneyCells(total("₸")))[4], "1 620 Неполная сумма", "known daily stock values survive missing prices in hidden products");
  assert.equal((await quantityCells(quantityTotals(overallTotals(dialog))))[3], "10");
  await dialog.getByRole("searchbox", { name: "Товар или артикул" }).fill("нет такого артикула");
  await dialog.getByText("Нет товаров по фильтрам просмотра.", { exact: true }).waitFor();
  assert.equal(await products(dialog).count(), 0);
  assert.equal((await quantityCells(quantityTotals(overallTotals(dialog))))[3], "10");
  await dialog.getByRole("button", { name: "Сбросить фильтры" }).click();
  assert.deepEqual(await names(dialog), ["Товар 0", "Бар Лед весовой", "Товар 2"]);
  assert.equal(previews.count, 1);
  assert.equal(workbooks.count, 0);
});

test("category end and start jumps stay in the report on mobile with day columns open", async t => {
  const app = await browser.session(t, { width: 375 });
  const { page } = app;
  await app.goto();
  await setDates(page);
  const data = report();
  data.params.profile = "summary";
  await page.getByLabel("Разбить по магазинам").check();
  setRows(data, Array.from({ length: 1_700 }, (_, index) => row(index)));
  await ready(app, data);
  const dialog = await open(page);
  const down = dialog.getByRole("button", { name: /К концу категории/ }).first();
  assert.equal(await down.count(), 1);
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();
  const scroll = viewport(dialog);
  await scroll.evaluate(el => { el.scrollLeft = 400; });
  const [topBefore, leftBefore] = await scrollPosition(dialog);
  assert.ok(leftBefore > 0);
  await down.press("Enter");
  const up = dialog.getByRole("button", { name: /К началу категории/ });
  await up.waitFor();
  await page.waitForFunction(() => {
    const button = document.querySelector(".turnover-category-return button");
    const scroll = document.querySelector(".turnover-preview-scroll");
    const head = document.querySelector(".turnover-preview-table thead");
    const store = document.querySelector(".turnover-preview-sticky .turnover-preview-store");
    if (!button || !scroll || !head || !store || document.activeElement !== button) return false;
    const rect = button.getBoundingClientRect(), clip = scroll.getBoundingClientRect();
    return rect.top >= store.getBoundingClientRect().bottom - 2 && rect.bottom <= clip.bottom
      && rect.left >= clip.left && rect.right <= clip.right;
  }, undefined, { timeout: 2_000 });
  const [topAfter, leftAfter] = await scrollPosition(dialog);
  assert.ok(topAfter > topBefore + 1000);
  assert.equal(leftAfter, leftBefore);
  await up.press("Enter");
  await frame(page);
  assert.equal(await down.evaluate(el => el === document.activeElement), true);
  assert.ok((await scrollPosition(dialog))[0] <= topBefore + 2);
  assert.equal((await scrollPosition(dialog))[1], leftBefore);
});

test("a category jump from the top lands below the store heading that becomes sticky", async t => {
  const data = report();
  data.params.profile = "summary";
  setRows(data, Array.from({ length: 70 }, (_, index) => index < 35 ? row(index)
    : { ...row(index), rootGroupKey: "next", rootGroupName: "Следующая категория" }));
  const { dialog } = await view(t, data);
  assert.equal(await sticky(dialog).locator(".turnover-preview-store").count(), 0);
  await dialog.getByRole("button", { name: "К концу категории", exact: true }).first().press("Enter");
  const store = sticky(dialog).locator(".turnover-preview-store");
  await store.waitFor({ timeout: 2_000 });
  const button = dialog.getByRole("button", { name: "К началу категории", exact: true }).first();
  const [header, target] = await Promise.all([store.boundingBox(), button.boundingBox()]);
  assert.ok(header && target && target.y >= header.y + header.height - 1, "the newly pinned store must not cover the return button");
});

test("desktop preview sums row excesses for category, store and report without color bands", async t => {
  const app = await browser.session(t, { width: 1280 });
  await app.goto();
  await setDates(app.page);
  await app.page.getByLabel("Разбить по магазинам").check();
  const data = report();
  data.params.profile = "summary";
  const product = data.rows[0];
  product.periodSales = { ...product.periodSales, cost: 37.25 };
  const second = row(1);
  second.periodSales.cost = 350;
  setRows(data, [product, second]);
  Object.assign(data.totals.overall, {
    averageQty: 20, averageCost: 200, closingCost: 240,
    daily: product.daily.map(day => ({ ...day, quantity: day.quantity! * 2, stockCost: day.stockCost! * 2 })),
    periodSales: { ...second.periodSales, quantity: 50, cost: 387.25 }
  });
  data.totals.byStore = [{ storeKey: product.storeKey, byUnit: [], total: data.totals.overall }];
  await ready(app, data);
  const dialog = await open(app.page);
  const header = dialog.getByRole("columnheader", { name: "Излишек запаса, ₸", exact: true });
  assert.equal(await header.getAttribute("title"), "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0");
  const headerId = await header.getAttribute("id");
  const category = dialog.getByRole("rowheader", { name: "ИТОГО по категории, ₸", exact: true }).locator("..");
  const excess = (row: Locator) => row.locator(`td.turnover-money[headers~="${headerId}"]`);
  for (const [row, amount] of [
    [productRow(dialog, 0), "82,75"],
    [productRow(dialog, 1), "0"],
    [category, "82,75"],
    [financialTotal(storeTotals(dialog)), "82,75"],
    [financialTotal(overallTotals(dialog)), "82,75"]
  ] as const) {
    assert.deepEqual(await cellText(excess(row)), [amount]);
    assert.doesNotMatch(await excess(row).getAttribute("class") ?? "", /turnover-coefficient-/);
  }
  const snapshots = process.env.TURNOVER_LAYOUT_VISUAL_DIR;
  if (snapshots) await app.page.screenshot({ path: join(snapshots, "preview-excess-desktop.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Фильтры", exact: true }).click();
  const overflow = () => viewport(dialog).evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(await overflow() <= 1, "category controls and totals must fit the desktop table");
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();
  assert.ok(await overflow() > 0, "daily columns still scroll inside the table");
  await dialog.getByRole("button", { name: "Скрыть дни" }).click();
  assert.ok(await overflow() <= 1);
  await dialog.getByLabel("Товар или артикул").fill("Товар 1");
  assert.deepEqual(await names(dialog), ["Товар 1"]);
  assert.deepEqual(await cellText(excess(category)), ["82,75"]);
  assert.deepEqual(await cellText(excess(financialTotal(overallTotals(dialog)))), ["82,75"]);
});

test("shop and report show signed known sales and stock without claiming a complete turnover", async t => {
  const data = report();
  Object.assign(data.params, { profile: "summary", includeIncomplete: true });
  const zero = { ...row(0), averageCost: 0, periodSales: { ...row(0).periodSales, cost: 0 } };
  zero.daily = zero.daily.map(day => ({ ...day, quantity: 0, stockCost: 0 }));
  const partial = { ...row(1), averageCost: null, turnoverCost: null, turnoverCostDays: null, periodSales: { ...row(1).periodSales, cost: null } };
  partial.daily = partial.daily.map((day, index) => ({ ...day, stockCost: [null, 100, null][index],
    salesCost: [50, null, -10][index], salesQty: [5, 2, -1][index] }));
  setRows(data, [zero, partial]);
  const total = { ...data.totals.overall, averageCost: null, turnoverCost: null, turnoverCostDays: null,
    periodSales: { ...data.totals.overall.periodSales, cost: null } };
  data.totals.overall = total;
  data.totals.byStore = [{ storeKey: zero.storeKey, total, byUnit: [] }];
  const { dialog } = await view(t, data);
  const expected = ["800", "", "400", "100,00 %", "100 Неполная сумма", "40 Неполная сумма", "120 Неполная сумма"];
  assert.deepEqual(await moneyCells(financialTotal(storeTotals(dialog))), expected);
  assert.deepEqual(await moneyCells(financialTotal(overallTotals(dialog))), expected);
  const category = dialog.getByRole("rowheader", { name: "ИТОГО по категории, ₸", exact: true }).locator("..");
  assert.deepEqual(await moneyCells(category), expected);
  assert.deepEqual(await moneyCells(productRow(dialog, 1)), ["400", "4", "200", "100,00 %", "—", "—", ""]);
});


test("the three cost metrics follow the original quantity columns", async t => {
  const data = report();
  const item = data.rows[0];
  item.unit = "кг [fd33bbe6-8cd3-11e8-840d-3085a9455e10]";
  item.averageCost = 123.45;
  item.periodSales = { ...item.periodSales, cost: 150 };
  item.closingCost = 225.5;
  const { dialog } = await view(t, data);
  const table = dialog.getByRole("table", { name: /количество в единицах товара/ });
  assert.equal(await dialog.locator("table").count(), 1);
  assert.equal(await table.locator('tr[data-turnover-boundary="store"]').count(), 0);
  assert.equal(await dialog.getByRole("combobox").count(), 0);
  assert.equal(await viewport(dialog).getAttribute("tabindex"), "0");
  assert.deepEqual(await table.getByRole("columnheader").allTextContents(), [
    "Номенклатура", "Продано, шт", "Сумма продаж, ₸", "Закуплено, шт", "Сумма закупа, ₸", "Рентабельность, %",
    "Сумма остатков за период", "Средний товарный запас", "Коэффициент оборачиваемости",
    "Дней в периоде", "Дни оборота",
    "Средний запас, ₸", "Себестоимость продаж, ₸", "Излишек запаса, ₸"
  ]);
  assert.deepEqual(await names(dialog), ["Товар 0"]);
  await collapseAll(dialog).click();
  assert.equal(await products(dialog).count(), 0);
  assert.equal(await groups(dialog).count(), 1);
  assert.match(await groups(dialog).textContent() ?? "", /Верхняя группа.*1/s);
  assert.equal(await groups(dialog).getAttribute("aria-expanded"), "false");
  const days = dialog.getByRole("button", { name: "Показать дни (3)", exact: true });
  assert.equal(await days.getAttribute("aria-expanded"), "false");
  assert.equal(await days.getAttribute("aria-controls"), await table.getAttribute("id"));
  assert.equal(await dialog.locator(".turnover-preview-day").count(), 0);
  await groups(dialog).press("Enter");
  assert.equal(await groups(dialog).getAttribute("aria-expanded"), "true");
  assert.equal(await products(dialog).locator(".turnover-preview-unit").textContent(), "кг");
  const product = productRow(dialog, 0);
  assert.deepEqual(await cells(product), ["25", "400", "4", "200", "100,00 %", "20", "10", "2,5", "3", "1,2", "123,45", "150", "75,5"]);
  assert.deepEqual(await moneyCells(product), ["400", "4", "200", "100,00 %", "123,45", "150", "75,5"]);
  const footer = overallTotals(dialog);
  assert.equal(await footer.getByRole("row").count(), 2);
  assert.equal(await quantityTotals(footer).getByRole("rowheader").textContent(), "ИТОГО по всему отбору, шт.");
  assert.equal(await financialTotal(footer).getByRole("rowheader").textContent(), "ИТОГО по всему отбору, ₸");
  assert.deepEqual(await quantityCells(quantityTotals(footer)), ["25", "4", "20", "10", "2,5", "3", "1,2"]);
  assert.deepEqual(await moneyCells(financialTotal(footer)), ["400", "", "200", "100,00 %", "100", "250", "75,5"]);
  assert.doesNotMatch(await dialog.textContent() ?? "", /fd33bbe6|По стоимости|Розничная выручка|SKU|Артикул|sku-0|article-0|Подробные столбцы|Остаток на начало|Остаток на конец|Оборотов за период:|n\/a|Шкала коэффициента/);
  await days.click();
  assert.equal(await dialog.getByRole("button", { name: "Скрыть дни" }).getAttribute("aria-expanded"), "true");
  assert.deepEqual(await table.locator("thead .turnover-preview-date").allTextContents(), ["01.11.", "01.11. ½", "02.11.", "03.11. ½", "03.11."]);
  assert.deepEqual(await productRow(dialog, 0).locator(".turnover-preview-day").allTextContents(), ["8", "4", "10", "6", "12"]);
  await groups(dialog).press("Space");
  assert.equal(await products(dialog).count(), 0);
  assert.equal(await table.locator("thead .turnover-preview-date").count(), 5);
});

test("default quantity selection keeps confirmed idle stock and active rows with unvalued stock", async t => {
  const data = report();
  const idle = row(0);
  Object.assign(idle, { idleStock: true, turnoverQty: 0, turnoverQtyDays: null, turnoverCost: 0, turnoverCostDays: null,
    periodSales: { quantity: 0, cost: 0, revenue: 0, averageDailyQty: 0, averageDailyCost: 0 } });
  const active = row(1);
  active.averageCost = active.turnoverCost = active.turnoverCostDays = null;
  for (const day of active.daily) day.stockCost = null;
  setRows(data, [idle, active]);
  const { dialog } = await view(t, data);
  assert.match(await groups(dialog).innerText(), /без движения: 1/i);
  const item = products(dialog).nth(0);
  assert.match(await item.innerText(), /Без движения · остаток 12 шт/);
  assert.doesNotMatch(await products(dialog).nth(1).innerText(), /Без движения/);
  assert.deepEqual(await cells(productRow(dialog, 0)), ["0", "0", "4", "200", "-100,00 %", "20", "10", "0", "3", "Без движения", "100", "0", "120"]);
  assert.deepEqual(await cells(productRow(dialog, 1)), ["25", "400", "4", "200", "100,00 %", "20", "10", "2,5", "3", "1,2", "—", "250", "0"]);
  assert.doesNotMatch(await productRow(dialog, 1).textContent() ?? "", /Без движения/);
});

test("stock and sales estimates are identified independently on the list and the authoritative total", async t => {
  const data = report();
  const stock = { ...row(0), averageCost: 4411, stockCostEstimated: true };
  const sale = { ...row(1), periodSales: { ...row(1).periodSales, estimated: true as const } };
  setRows(data, [stock, sale]);
  Object.assign(data.totals.overall, { averageCost: 4511, stockCostEstimated: true,
    periodSales: { ...sale.periodSales, cost: 500 } });
  const { dialog } = await view(t, data);
  const financial = productRow(dialog, 0).locator("td.turnover-money");
  assert.match(await financial.nth(4).innerText(), /4\s411\s+расчётная оценка/i);
  assert.doesNotMatch(await financial.nth(5).innerText(), /расчётная оценка/i);
  assert.deepEqual((await moneyCells(productRow(dialog, 1))).slice(4, 6), ["100", "250 расчётная оценка"]);
  assert.deepEqual((await moneyCells(financialTotal(overallTotals(dialog)))).slice(4, 6),
    ["4 511 расчётная оценка", "500 расчётная оценка"]);
});

for (const [from, to] of [["2026-11-01", "2026-12-01"], ["2026-10-28", "2026-11-04"]]) {
  test(`the ordinary product list opens for ${from}..${to} and preserves exact money`, async t => {
    const data = report();
    Object.assign(data.params, { from, to });
    const value = "9007199254740993.01";
    Object.assign(data.rows[0], { averageCost: Number(value), exact: { averageCost: value } });
    const { dialog } = await view(t, data);
    const table = dialog.locator("table.turnover-preview-table");
    assert.equal(await table.count(), 1);
    assert.equal(await table.evaluate(node => node.classList.contains("turnover-totals-blocks")), false);
    assert.deepEqual(await names(dialog), ["Товар 0"]);
    assert.equal((await moneyCells(productRow(dialog, 0)))[4], "9 007 199 254 740 993,01");
  });
}

test("returns do not increase excess and a missing closing cost leaves product excess blank", async t => {
  const data = report();
  data.params.includeIncomplete = true;
  const missing = row(2);
  missing.daily[0].quantity = null;
  Object.assign(missing, {
    averageQty: null, turnoverQty: null, turnoverQtyDays: null, averageCost: 0, closingCost: null,
    periodSales: { ...missing.periodSales, quantity: 0, cost: 0 }
  });
  const returned = {
    ...row(3), noSalesHistory: true, turnoverCost: null, turnoverCostDays: null,
    periodSales: { ...row().periodSales, quantity: -3, cost: -15, revenue: -50 }
  };
  setRows(data, [missing, returned]);
  const { dialog } = await view(t, data);
  assert.equal(await productRow(dialog, 0).locator('[aria-label="Показатель не рассчитан"]').count(), 4);
  assert.equal((await cells(productRow(dialog, 0)))[0], "0");
  assert.equal((await cells(productRow(dialog, 1)))[0], "-3");
  assert.deepEqual(await moneyCells(productRow(dialog, 0)), ["400", "4", "200", "100,00 %", "0", "0", ""]);
  assert.deepEqual(await moneyCells(productRow(dialog, 1)), ["-50", "4", "200", "-125,00 %", "100", "-15", "120"]);
  assert.match(await dialog.textContent() ?? "", /Включены строки без полного расчёта/);
  assert.doesNotMatch(await productRow(dialog, 1).textContent() ?? "", /нет продаж|продаж не было|истори|n\/a/);
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();
  assert.equal(await productRow(dialog, 0).locator('.turnover-preview-day [aria-label="Показатель не рассчитан"]').count(), 2);
});

test("coefficient bands depend on raw thresholds, never the rounded display", async t => {
  assert.equal(turnoverCoefficientBand(NaN), null);
  assert.equal(turnoverCoefficientBand(Infinity), null);
  const data = report();
  data.params.includeIncomplete = true;
  setRows(data, [-1, 0, 1, 1.999, 2, 2.999, 3, 3.01, null, NaN, Infinity]
    .map((value, index) => ({ ...row(index), turnoverQty: value })));
  const { dialog } = await view(t, data);
  const productRows = dialog.locator("tbody tr:has(> .turnover-preview-product)");
  for (const [band, label, count] of [["red", "Плохо", 3], ["orange", "Средне", 2], ["green", "Хорошо", 2]] as const) {
    const selected = productRows.locator(`.turnover-coefficient-${band}:not(.turnover-money)`);
    assert.equal(await selected.count(), count);
    assert.match(await selected.locator(".turnover-visually-hidden").first().textContent() ?? "", new RegExp(label));
  }
  assert.equal(await productRow(dialog, 3).locator(".turnover-coefficient-red:not(.turnover-money)").count(), 1);
  assert.equal((await cells(productRow(dialog, 3)))[7], "2");
  assert.equal((await cells(productRow(dialog, 0)))[7], "-1");
  assert.equal(await productRows.locator('[aria-label="Показатель не рассчитан"]').count(), 3);
  for (const index of [8, 9, 10]) assert.equal((await cells(productRow(dialog, index)))[7], "—");
  assert.equal((await cellText(productRows.locator("td:not(.turnover-money)"))).filter(value => value === "1,2").length, data.rows.length);
  assert.doesNotMatch((await productRows.allTextContents()).join(" "), /n\/a/);
});
