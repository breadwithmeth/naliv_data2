import assert from "node:assert/strict";
import { test } from "node:test";
import { row, report, browser, loadButton, openButton, excelButton, closeButton, products, groups, viewport, overallTotals, quantityTotals, financialTotal, query, frame, setDates, session, categorySession, openCategories, ready, open, view, cells, moneyCells, quantityCells, setRows, scrollToRow, scrollPosition } from "./turnover-report-fixture";

test("builder keeps advanced filters closed, applies inclusive dates and does not calculate on input", async t => {
  const app = await session(t);
  const { page } = app;
  const form = page.locator("form.turnover-form");
  const advanced = form.locator("details.turnover-advanced");
  assert.equal(await form.locator('button[type="submit"]').count(), 1);
  assert.equal(await form.locator('input[type="hidden"], input[type="radio"]').count(), 0);
  assert.equal(await form.locator("input[type=date]").count(), 2);
  assert.match(await form.textContent() ?? "", /Период.*Магазины.*Разбить по магазинам.*Товары/s);
  assert.equal(await advanced.evaluate(el => (el as HTMLDetailsElement).open), false);
  for (const label of ["Склад", "Бренд"]) assert.equal(await advanced.getByLabel(label, { exact: true }).isVisible(), false, label);
  for (const label of ["Включать офисы и отделы",
    "Исключить нулевые товары", "Включить строки без полного расчёта"]) {
    assert.equal(await advanced.getByText(label, { exact: true }).first().isVisible(), false, label);
  }
  assert.equal(await advanced.locator("input:checked").count(), 0);
  assert.equal(await form.getByLabel("Разбить по магазинам").isChecked(), false);
  await form.locator("summary").filter({ hasText: /^Магазины/ }).click();
  await form.getByLabel("Магазин А", { exact: true }).check();
  assert.equal(await form.getByLabel("Разбить по магазинам").isChecked(), false);
  await form.locator("summary").filter({ hasText: /^Магазины/ }).click();
  await form.getByRole("searchbox", { name: "Товар", exact: true }).fill("  Coca  ");
  assert.equal(await openButton(page).count(), 0);
  assert.equal(await excelButton(page).count(), 0);
  assert.equal(await page.locator("dialog, .turnover-preview-table").count(), 0);
  assert.doesNotMatch(await form.textContent() ?? "", /Ваш Excel|Ответ из кэша|n\/a|Подробные столбцы|Как считается/);
  assert.equal(app.previews.count, 0);
  const request = await ready(app, report());
  assert.deepEqual(Object.fromEntries(query(request)), {
    from: "2026-11-01", to: "2026-11-04", storeScope: "retail", includeIncomplete: "false", search: "Coca",
    mode: "quantity", groupBy: "sku", sort: "name", profile: "sample", store: "store-a"
  });
  assert.equal(app.workbooks.count, 0);
  assert.equal(await page.locator("dialog[open], .turnover-preview-table").count(), 0);
  assert.equal(await excelButton(page).isEnabled(), true);
  await form.getByRole("searchbox", { name: "Товар", exact: true }).fill("Coca");
  assert.equal(await openButton(page).isEnabled(), true, "equivalent trimmed filters keep the ready report");
  await form.getByRole("searchbox", { name: "Товар", exact: true }).fill("other");
  assert.equal(await loadButton(page).isEnabled(), true);
  assert.equal(await openButton(page).count(), 0);
  assert.equal(await excelButton(page).count(), 0);
  assert.equal(app.previews.count, 1);
});

test("builder category folders send only the parent scope and restore separately selected children", async t => {
  const app = await categorySession(t, [
    { key: "catalog", name: "Каталог", parentKey: null },
    { key: "drinks", name: "Напитки", parentKey: "catalog" },
    { key: "tea", name: "Чай", parentKey: "drinks" },
    { key: "coffee", name: "Кофе", parentKey: "drinks" },
    { key: "water", name: "Вода", parentKey: "drinks" }
  ]);
  const { page } = app;
  const catalog = page.getByRole("checkbox", { name: "Каталог", exact: true });
  const tea = page.getByRole("checkbox", { name: "Чай", exact: true });
  const coffee = page.getByRole("checkbox", { name: "Кофе", exact: true });
  const water = page.getByRole("checkbox", { name: "Вода", exact: true });
  const catalogToggle = page.getByRole("button", { name: "Раскрыть «Каталог»" });
  assert.equal(await tea.isVisible(), false);
  await catalogToggle.press("Enter");
  assert.equal(await tea.isVisible(), false);
  await page.getByRole("button", { name: "Раскрыть «Напитки»" }).click();
  await tea.check();
  assert.equal(await catalog.evaluate(input => (input as HTMLInputElement).indeterminate), true);
  assert.deepEqual(query(await ready(app, report())).getAll("category"), ["tea"]);
  await openCategories(page);
  await coffee.check();
  assert.deepEqual(query(await ready(app, report())).getAll("category"), ["coffee", "tea"]);

  await openCategories(page);
  await catalog.check();
  for (const descendant of [tea, coffee, water]) {
    assert.equal(await descendant.isChecked(), true);
    assert.equal(await descendant.isDisabled(), true);
  }
  const parentPreview = await ready(app, report());
  assert.deepEqual(query(parentPreview).getAll("category"), ["catalog"]);
  await excelButton(page).click();
  const parentWorkbook = await app.workbooks.at(0);
  assert.deepEqual(query(parentWorkbook).getAll("category"), ["catalog"]);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();

  await openCategories(page);
  await page.getByRole("button", { name: "Свернуть «Напитки»" }).click();
  assert.equal(await tea.isVisible(), false);
  assert.equal(await openButton(page).isEnabled(), true, "disclosure keeps the current report");
  await page.getByRole("button", { name: "Раскрыть «Напитки»" }).click();
  await catalog.uncheck();
  assert.equal(await tea.isChecked(), true);
  assert.equal(await tea.isEnabled(), true);
  assert.equal(await coffee.isChecked(), true);
  assert.equal(await water.isChecked(), false);
  assert.deepEqual(query(await ready(app, report())).getAll("category"), ["coffee", "tea"]);
});

test("builder category search reveals all ancestors and retains selected keys until cleared", async t => {
  const app = await categorySession(t, [
    { key: "root", name: "Каталог" },
    { key: "drinks", name: "Напитки", parentKey: "root" },
    { key: "leaf", name: "Чай", parentKey: "drinks" },
    { key: "sibling", name: "Кофе", parentKey: "drinks" },
    { key: "standalone", name: "Прочее", parentKey: null }
  ]);
  const { page } = app;
  const search = page.getByRole("searchbox", { name: "Найти категорию" });
  const tea = page.getByRole("checkbox", { name: "Чай", exact: true });
  await search.fill("leaf");
  await tea.waitFor();
  assert.equal(await page.getByRole("checkbox", { name: "Каталог", exact: true }).isVisible(), true);
  assert.equal(await page.getByRole("checkbox", { name: "Напитки", exact: true }).isVisible(), true);
  assert.equal(await page.getByRole("checkbox", { name: "Кофе", exact: true }).isVisible(), false);
  await tea.check();
  const preview = await ready(app, report());
  assert.deepEqual(query(preview).getAll("category"), ["leaf"]);
  await openCategories(page);
  await search.fill("ПРОЧЕЕ");
  assert.equal(await tea.isChecked(), true);
  assert.equal(await page.getByRole("checkbox", { name: "Прочее", exact: true }).isVisible(), true);
  assert.equal(await openButton(page).isEnabled(), true, "search keeps the current report");
  await page.getByRole("button", { name: "Очистить выбор", exact: true }).click();
  assert.equal(await tea.isVisible(), false);
  assert.equal(await search.inputValue(), "ПРОЧЕЕ");
  assert.deepEqual(query(await ready(app, report())).getAll("category"), []);
});

test("builder category hierarchy keeps orphans and cyclic entries selectable", async t => {
  const app = await categorySession(t, [
    { key: "orphan", name: "Без родителя", parentKey: "absent" },
    { key: "loop-a", name: "Папка А", parentKey: "loop-b" },
    { key: "loop-b", name: "Папка Б", parentKey: "loop-a" },
    { key: "child", name: "Дочерняя группа", parentKey: "loop-b" }
  ]);
  const { page } = app;
  await page.getByRole("checkbox", { name: "Без родителя", exact: true }).check();
  await page.getByRole("checkbox", { name: "Папка А", exact: true }).check();
  await page.getByRole("button", { name: "Раскрыть «Папка Б»" }).click();
  await page.getByRole("checkbox", { name: "Дочерняя группа", exact: true }).check();
  assert.deepEqual(query(await ready(app, report())).getAll("category"), ["child", "loop-a", "orphan"]);
});

test("builder accepts 366 inclusive days but rejects one day and 367 days", async t => {
  const { page, previews } = await session(t);
  for (const [from, to, valid] of [
    ["2026-11-01", "2026-11-01", false],
    ["2025-11-01", "2026-11-01", true],
    ["2025-11-01", "2026-11-02", false]
  ] as const) {
    await setDates(page, from, to);
    assert.equal(await loadButton(page).isEnabled(), valid);
    await page.getByText(valid ? /366 дн\., обе даты включены/ : "Выберите от 2 до 366 календарных дней.").waitFor();
  }
  assert.equal(previews.count, 0);
});


test("375 px mobile dialog scrolls both axes independently from the dashboard and wraps category names", async t => {
  const app = await browser.session(t, { width: 375 });
  const { page } = app;
  await app.goto();
  await loadButton(page).waitFor();
  await setDates(page);
  const data = report();
  const longName = "Длинное название категории для проверки переносов и доступности на небольшом экране ".repeat(4);
  setRows(data, Array.from({ length: 120 }, (_, index) => ({ ...row(index), rootGroupName: longName })));
  await ready(app, data);
  const dialog = await open(page);
  const viewportSize = page.viewportSize()!;
  const box = await dialog.boundingBox();
  assert.ok(box && box.x === 0 && box.width === viewportSize.width && Math.abs(box.height - viewportSize.height) <= 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  const heading = groups(dialog).locator(".turnover-section-label");
  const wrapped = await heading.evaluate(element => ({
    height: element.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(element).lineHeight),
    overflow: element.scrollWidth > element.clientWidth + 1
  }));
  assert.ok(wrapped.height > wrapped.line * 2 && !wrapped.overflow);
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();
  await viewport(dialog).hover();
  await page.mouse.wheel(320, 440);
  await page.waitForFunction(() => {
    const scroll = document.querySelector(".turnover-preview-scroll");
    return scroll && scroll.scrollTop > 0 && scroll.scrollLeft > 0;
  });
  const offsets = await scrollPosition(dialog);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  await closeButton(dialog).click();
  await dialog.waitFor({ state: "hidden" });
  await open(page);
  await frame(page);
  assert.deepEqual(await scrollPosition(dialog), offsets);
});

test("5,000 unique SKUs × 31 days have contiguous data in a bounded DOM from start to end and back", async t => {
  const data = report();
  data.params.from = "2026-01-01";
  data.params.to = "2026-02-01";
  const salesAt = (index: number) => 25 + index % 17;
  const expected = Array.from({ length: 5_000 }, (_, index) => {
    const item = row(index);
    const group = Math.floor(index / 1_000);
    const quantity = 10 + index % 7;
    item.name = `Массовый SKU ${String(index).padStart(4, "0")}`;
    item.rootGroupKey = `group-${group}`;
    item.rootGroupName = `Категория ${group}`;
    item.averageQty = 20 + index % 5;
    item.periodSales.quantity = salesAt(index);
    item.averageCost = 200 + index % 11;
    item.periodSales.cost = 250 + index % 13;
    item.daily = Array.from({ length: 31 }, (_, day) => ({
      date: `2026-01-${String(day + 1).padStart(2, "0")}`,
      unit: "шт.", quantity: quantity + day, stockCost: 10 * (quantity + day),
      salesQty: 0, salesCost: 0, revenue: 0, weight: day === 0 || day === 30 ? 0.5 : 1
    }));
    return item;
  });
  setRows(data, expected);
  data.coverage.expectedDays = data.coverage.observedDays = 31;
  data.totals.overall.daily = expected[0].daily;
  data.totals.overall.periodSales.quantity = 125_030;
  data.totals.overall.periodSales.cost = 280_123.25;
  const { dialog, page, previews } = await view(t, data);
  assert.match(await dialog.textContent() ?? "", /строк: 5[\s\u00a0\u202f]000/);
  await dialog.getByRole("button", { name: "Показать дни (31)" }).click();
  assert.equal(await dialog.locator("thead .turnover-preview-date").count(), 33);
  const blocks = dialog.locator("tbody[data-turnover-block]");
  const footer = overallTotals(dialog);
  const quantity = quantityTotals(footer);
  const money = financialTotal(footer);
  const total = await quantityCells(quantity);
  const financial = await moneyCells(money);
  assert.deepEqual([total[0], total.at(-2)], ["125 030", "31"]);
  assert.deepEqual(financial, ["2 000 000", "", "1 000 000", "100,00 %", "100", "280 123,25", "0"]);
  const counted = new Set<string>();
  for (const block of await blocks.all()) {
    const blockStart = Number(await block.getAttribute("data-turnover-block"));
    const blockEnd = Math.min(blockStart + 32, (Math.floor(blockStart / 1_000) + 1) * 1_000);
    await scrollToRow(dialog, block, 0.35);
    const heads = block.locator(".turnover-preview-product");
    await heads.last().waitFor({ state: "attached" });
    const visibleNames = await heads.evaluateAll(headers => headers.map(header => header.firstChild?.textContent));
    assert.deepEqual(visibleNames, expected.slice(blockStart, blockEnd).map(item => item.name));
    for (const name of visibleNames) {
      assert.ok(name && !counted.has(name), `duplicate SKU: ${name}`);
      counted.add(name);
    }
    assert.ok(await products(dialog).count() < 512, "only blocks near the viewport may mount product rows");
  }
  assert.equal(counted.size, 5_000);
  const distant = dialog.locator('tbody[data-turnover-block][aria-hidden="true"]');
  assert.ok(await distant.count() > 0);
  assert.ok(await distant.evaluateAll(blocks => blocks.every(block => block.children.length === 1)));
  assert.ok(await dialog.locator("tr").count() < 750, "spacers cannot mount a row per distant SKU");
  assert.equal(await groups(dialog).count(), 5);
  for (const index of [4_999, 2_501, 0]) {
    const groupStart = Math.floor(index / 1_000) * 1_000;
    const start = groupStart + Math.floor((index - groupStart) / 32) * 32;
    const block = blocks.and(dialog.locator(`[data-turnover-block="${start}"]`));
    await scrollToRow(dialog, block, 0.35);
    const item = block.locator(".turnover-preview-product").nth(index - start).locator("..");
    await item.waitFor({ state: "attached" });
    await scrollToRow(dialog, item, 0.6);
    const observed = await cells(item);
    assert.equal(observed[5], String(10 + index % 7));
    assert.equal(observed[37], String(40 + index % 7));
    assert.deepEqual(observed.slice(0, 5), [String(salesAt(index)), "400", "4", "200", "100,00 %"]);
    assert.deepEqual(observed.slice(-8), [
      String(30 * (25 + index % 7)), String(20 + index % 5), "2,5", "31", "1,2",
      String(200 + index % 11), String(250 + index % 13), "0"
    ]);
    assert.equal(await dialog.locator(".turnover-preview-product").filter({ hasText: expected[index].name }).count(), 1);
  }
  await page.setViewportSize({ width: 1_050, height: 700 });
  await dialog.getByRole("button", { name: "Скрыть дни" }).click();
  assert.equal(await dialog.locator("thead .turnover-preview-date").count(), 0);
  const firstProduct = blocks.first().locator(".turnover-preview-product").first();
  await firstProduct.waitFor({ state: "attached" });
  assert.deepEqual(await cells(firstProduct.locator("..")), ["25", "400", "4", "200", "100,00 %", "750", "20", "2,5", "31", "1,2", "200", "250", "0"]);
  assert.deepEqual(await quantityCells(quantity), [...total.slice(0, 2), ...total.slice(-5)]);
  assert.deepEqual(await moneyCells(money), financial);
  assert.equal(previews.count, 1);
});
