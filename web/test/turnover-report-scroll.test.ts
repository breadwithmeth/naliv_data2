import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator } from "playwright";
import { row, report, openButton, closeButton, expandAll, collapseAll, products, groups, viewport, sticky, pinnedGroup, overallTotals, storeTotals, quantityTotals, financialTotal, frame, session, ready, open, view, productRow, cells, names, setRows, pairedReport, scrollToRow, scrollPosition, backgroundPosition } from "./turnover-report-fixture";

test("148 paired rows stay in server order, independently disclose keyed groups, and keep both axes on reopen", async t => {
  const data = await pairedReport();
  const app = await session(t);
  const { page, context } = app;
  await page.getByLabel("Разбить по магазинам").check();
  await page.getByText("Дополнительные настройки", { exact: true }).click();
  const initialUrl = page.url();
  const initialHistory = await page.evaluate(() => history.length);
  await ready(app, data);
  await openButton(page).scrollIntoViewIfNeeded();
  const background = await backgroundPosition(page);
  const dialog = await open(page);
  assert.equal(await dialog.evaluate(element => element.matches(":modal") && !element.closest("form")), true);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), "hidden");
  assert.equal(await closeButton(dialog).evaluate(el => el === document.activeElement), true);
  assert.equal(await dialog.getByRole("heading", { name: "Оборачиваемость" }).count(), 1);
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true);
  }
  assert.equal(await context.pages().length, 1);
  assert.equal(page.url(), initialUrl);
  assert.equal(await page.evaluate(() => history.length), initialHistory);
  assert.match(await dialog.textContent() ?? "", /строк: 148/);
  assert.deepEqual(await names(dialog), data.rows.map(item => item.name));
  await collapseAll(dialog).click();
  assert.equal(await products(dialog).count(), 0);
  assert.equal(await expandAll(dialog).isEnabled(), true);
  assert.equal(await collapseAll(dialog).isEnabled(), false);
  assert.equal(await dialog.locator('tr[data-turnover-boundary="store"]').count(), 2);
  assert.equal(await groups(dialog).count(), 8);
  assert.equal(await groups(dialog).filter({ hasText: "Без группы" }).count(), 2);
  assert.equal(data.rows[0].rootGroupName, data.rows[30].rootGroupName);
  assert.notEqual(data.rows[0].rootGroupKey, data.rows[30].rootGroupKey);
  assert.equal(data.rows[0].rootGroupKey, data.rows[74].rootGroupKey);
  assert.equal(await financialTotal(dialog).count(), 3);
  const totalRows = storeTotals(dialog).or(overallTotals(dialog)).locator("tr.turnover-quantity-total, tr.turnover-money-total");
  const collapsedTotals = await Promise.all((await totalRows.all()).map(cells));
  await groups(dialog).nth(0).click();
  assert.deepEqual(await names(dialog), data.rows.slice(0, 30).map(item => item.name));
  assert.equal(await groups(dialog).nth(1).getAttribute("aria-expanded"), "false");
  assert.equal(await groups(dialog).nth(4).getAttribute("aria-expanded"), "false");
  await groups(dialog).nth(4).click();
  assert.deepEqual(await names(dialog), [...data.rows.slice(0, 30), ...data.rows.slice(74, 104)].map(item => item.name));
  await groups(dialog).nth(3).click();
  assert.deepEqual(await names(dialog), [...data.rows.slice(0, 30), ...data.rows.slice(73, 104)].map(item => item.name));
  await expandAll(dialog).click();
  assert.equal(await expandAll(dialog).isEnabled(), false);
  assert.equal(await collapseAll(dialog).isEnabled(), true);
  assert.deepEqual(await names(dialog), data.rows.map(item => item.name));
  assert.equal(await dialog.getByRole("navigation", { name: /Страницы отчёта/ }).count(), 0);
  assert.deepEqual(await Promise.all((await totalRows.all()).map(cells)), collapsedTotals);
  const scroll = await viewport(dialog).boundingBox();
  assert.ok(scroll);
  for (const index of [0, 147, 100]) {
    const target = productRow(dialog, index);
    await scrollToRow(dialog, target, 0.55);
    const box = await target.boundingBox();
    assert.ok(box && box.y >= scroll.y && box.y + box.height <= scroll.y + scroll.height, `row ${index + 1} is reachable`);
  }
  await productRow(dialog, 100).locator("th").click();
  assert.equal(await dialog.isVisible(), true, "clicking inside does not dismiss the report");
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();
  await scrollToRow(dialog, productRow(dialog, 100), 0.55);
  await viewport(dialog).evaluate(element => { element.scrollLeft = 85; });
  const offsets = await scrollPosition(dialog);
  assert.ok(offsets[0] > 0 && offsets[1] > 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await openButton(page).evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await backgroundPosition(page), background);
  const reopened = await open(page);
  assert.equal(await groups(reopened).nth(4).getAttribute("aria-expanded"), "true");
  assert.equal(await reopened.getByRole("button", { name: "Скрыть дни" }).isEnabled(), true);
  await frame(page);
  assert.deepEqual(await scrollPosition(reopened), offsets);
  assert.equal(app.previews.count, 1);
  await collapseAll(reopened).click();
  assert.equal(await products(reopened).count(), 0);
  assert.equal((await scrollPosition(reopened))[0], 0);
  await closeButton(reopened).click();
  await reopened.waitFor({ state: "hidden" });
  assert.deepEqual(await backgroundPosition(page), background);
});

test("same-named stores retain independent subtotals and accessible cell headers", async t => {
  const data = report();
  data.params.profile = "summary";
  const keys = ["store-a", "store-b"];
  setRows(data, keys.map((storeKey, i) => ({ ...row(i), storeKey, storeName: "Магазин" })));
  data.totals.byStore = keys.map((storeKey, i) => ({
    storeKey, byUnit: [], total: { ...data.totals.overall,
      periodSales: { ...data.totals.overall.periodSales, quantity: 12 + i, cost: 100 + i } }
  }));
  const { dialog } = await view(t, data);
  const sectionSequence = () => dialog.locator("tbody tr").evaluateAll(rows => rows.map(row => {
    if (row.matches(".turnover-quantity-total")) return row.querySelectorAll("td")[4].textContent;
    if (row.matches(".turnover-money-total")) return `₸ ${row.querySelectorAll("td.turnover-money")[1].textContent}`;
    return row.getAttribute("data-turnover-boundary") ?? row.querySelector("th")?.firstChild?.textContent;
  }));
  await collapseAll(dialog).click();
  assert.deepEqual(await sectionSequence(), ["store", "group", "12", "₸ 100", "store", "group", "13", "₸ 101"]);
  await groups(dialog).nth(1).click();
  assert.deepEqual(await names(dialog), ["Товар 1"]);
  assert.deepEqual(await sectionSequence(), ["store", "group", "12", "₸ 100",
    "store", "group", "Товар 1", "category-total", "25", "₸ 250", "13", "₸ 101"]);
  const item = data.rows[1];
  const product = productRow(dialog, 0);
  for (const [metric, label] of [
    [product.locator("td").nth(4), "Продажи за период"],
    [product.locator("td.turnover-money").nth(1), "Себестоимость продаж, ₸"]
  ] as const) {
    const headerText = await metric.evaluate(cell => (cell.getAttribute("headers") ?? "").split(/\s+/).map(id => {
      const header = document.getElementById(id);
      return header?.getAttribute("abbr") || header?.textContent?.trim();
    }));
    assert.deepEqual(headerText, [item.storeName, item.rootGroupName, `${item.name}${item.unit}`, label]);
  }
});

test("split-view store jump reaches keyed homonymous headings without recalculating or changing filters", async t => {
  const data = report();
  data.params.profile = "summary";
  const keys = ["store-a", "store-b", "store-c"];
  setRows(data, Array.from({ length: 150 }, (_, index) => ({
    ...row(index), storeKey: keys[Math.floor(index / 50)], storeName: index < 100 ? "Магазин-тёзка" : "Другой магазин"
  })));
  data.totals.byStore = keys.map(storeKey => ({ storeKey, total: data.totals.overall, byUnit: [] }));

  const app = await session(t);
  const { page, previews, workbooks } = app;
  const storeFilter = page.getByLabel("Разбить по магазинам");
  const searchFilter = page.getByRole("searchbox", { name: "Товар", exact: true });
  const builderDates = page.locator("form").filter({ has: searchFilter }).locator('input[type="date"]');
  await storeFilter.check();
  await searchFilter.fill("Товар");
  await ready(app, data);
  const dialog = await open(page);
  await collapseAll(dialog).click();
  const storeHeadings = dialog.locator('tr[data-turnover-boundary="store"] th');
  assert.deepEqual(await storeHeadings.allTextContents(), ["Магазин-тёзка", "Магазин-тёзка", "Другой магазин"]);
  const ids = await storeHeadings.evaluateAll(headings => headings.map(heading => heading.id));
  assert.ok(ids.every(Boolean) && new Set(ids).size === 3);
  const jump = dialog.getByRole("combobox", { name: "Перейти к магазину", exact: true });
  assert.equal(await jump.evaluate(element => element.tagName), "SELECT");
  assert.deepEqual(await jump.locator("option").evaluateAll(options =>
    options.map(option => (option as HTMLOptionElement).value).filter(Boolean)
  ), ids);
  await jump.focus();
  await jump.press("ArrowDown");
  await jump.press("ArrowDown");
  assert.equal(await jump.inputValue(), ids[1], "keyboard selection can reach stores beyond the first");
  assert.ok(await jump.evaluate(element => element === document.activeElement));
  await groups(dialog).nth(0).click();
  await groups(dialog).nth(1).click();
  const expectedProducts = data.rows.slice(0, 100).map(item => item.name);
  const url = page.url();
  const historyLength = await page.evaluate(() => history.length);
  const requests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url());
  });

  for (const index of [1, 0, 1]) {
    await jump.selectOption(ids[index]);
    await frame(page);
    const [target, head, scroll] = await Promise.all([
      storeHeadings.nth(index).boundingBox(), dialog.locator("thead").boundingBox(), viewport(dialog).boundingBox()
    ]);
    assert.ok(target && head && scroll);
    assert.ok(target.y >= head.y + head.height - 2 && target.y + target.height <= scroll.y + scroll.height,
      `store ${ids[index]} is visible below the pinned headings`);
    assert.deepEqual(await groups(dialog).evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-expanded"))), ["true", "true", "false"]);
  }
  assert.deepEqual(await names(dialog), expectedProducts);
  assert.equal(await dialog.getByRole("button", { name: "Показать дни (3)" }).getAttribute("aria-expanded"), "false");
  await closeButton(dialog).click();
  assert.equal(await openButton(page).isEnabled(), true);
  assert.equal(await storeFilter.isChecked(), true);
  assert.equal(await searchFilter.inputValue(), "Товар");
  assert.deepEqual(await builderDates.evaluateAll(inputs =>
    inputs.map(input => (input as HTMLInputElement).value)), ["2026-11-01", "2026-11-03"]);
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => history.length), historyLength);
  assert.deepEqual(requests, []);
  assert.equal(previews.count, 1);
  assert.equal(workbooks.count, 0);
});

test("sticky context follows store and subtotal boundaries; the final financial total is reachable", async t => {
  const data = report();
  Object.assign(data.params, { profile: "summary", sort: "name" });
  setRows(data, Array.from({ length: 150 }, (_, index) => ({
    ...row(index), storeKey: index < 75 ? "store-a" : "store-b",
    storeName: index < 75 ? "Магазин А" : "Магазин Б",
    rootGroupKey: index < 75 ? "root-a" : "root-b", rootGroupName: index < 75 ? "Первая группа" : "Вторая группа"
  })));
  data.totals.byStore = ["store-a", "store-b"].map(storeKey => ({ storeKey, total: data.totals.overall, byUnit: [] }));
  data.totals.overall = { ...data.totals.overall, unit: null };
  data.totals.byUnit = Array.from({ length: 4 }, (_, index) => ({
    ...data.totals.overall, unitKey: `unit-${index}`, unit: `Единица ${index}`
  }));
  const { page, dialog } = await view(t, data);
  const head = dialog.locator("thead");
  const scroll = viewport(dialog);
  await scrollToRow(dialog, productRow(dialog, 35), 0.3);
  await sticky(dialog).getByText("Магазин А", { exact: true }).waitFor();
  await sticky(dialog).getByRole("button", { name: /Первая группа/ }).waitFor();
  const [headBox, scrollBox, storeBox] = await Promise.all([
    head.boundingBox(), scroll.boundingBox(), sticky(dialog).locator(".turnover-preview-store").boundingBox()
  ]);
  assert.ok(headBox && scrollBox && storeBox && Math.abs(headBox.y - scrollBox.y) < 3,
    "column headers stay at the top of the scroller");
  const firstSubtotal = storeTotals(dialog).first();
  await scrollToRow(dialog, firstSubtotal, (headBox.height + storeBox.height) / scrollBox.height);
  await pinnedGroup(dialog).waitFor({ state: "hidden" });
  assert.equal(await sticky(dialog).getByText("Магазин А", { exact: true }).isVisible(), true);
  await scrollToRow(dialog, productRow(dialog, 110), 0.3);
  await sticky(dialog).getByText("Магазин Б", { exact: true }).waitFor();
  await sticky(dialog).getByRole("button", { name: /Вторая группа/ }).waitFor();
  assert.equal(await sticky(dialog).getByText("Магазин А", { exact: true }).isVisible(), false);
  assert.equal(await sticky(dialog).getByText("Первая группа", { exact: true }).isVisible(), false);
  const footer = overallTotals(dialog);
  assert.equal(await quantityTotals(footer).count(), 4);
  assert.equal(await financialTotal(footer).count(), 1);
  assert.equal(await footer.evaluate(element => element.previousElementSibling?.firstElementChild
    ?.getAttribute("data-turnover-boundary")), "subtotal");
  await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await frame(page);
  const [moneyBox, pinnedHead] = await Promise.all([financialTotal(footer).boundingBox(), head.boundingBox()]);
  assert.ok(moneyBox && pinnedHead && moneyBox.y >= pinnedHead.y + pinnedHead.height
    && moneyBox.y + moneyBox.height <= scrollBox.y + scrollBox.height + 1);
});

test("source and pinned categories respond across both scroll axes and return keyboard focus", async t => {
  const data = report();
  data.params.profile = "summary";
  setRows(data, Array.from({ length: 224 }, (_, index) => ({
    ...row(index), storeKey: index < 40 ? "store-a" : "store-b", storeName: "Магазин-тёзка",
    rootGroupKey: index < 120 ? "shared-root" : "other-root", rootGroupName: "Категория-тёзка"
  })));
  data.totals.byStore = ["store-a", "store-b"].map(storeKey => ({ storeKey, total: data.totals.overall, byUnit: [] }));
  const { page, dialog } = await view(t, data);
  await collapseAll(dialog).click();
  const scroll = viewport(dialog);
  const source = groups(dialog).nth(1);
  const pinned = pinnedGroup(dialog);
  const expandedStates = () => groups(dialog).evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-expanded")));
  await groups(dialog).nth(0).press("Enter");
  await groups(dialog).nth(2).press("Space");
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();
  await scroll.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  const [, horizontal] = await scrollPosition(dialog);
  assert.ok(horizontal > 0);
  const right = await scroll.evaluate(element =>
    element.getBoundingClientRect().left + element.clientLeft + element.clientWidth - 56);

  async function blankRightEdge(button: Locator) {
    const box = await button.boundingBox();
    assert.ok(box);
    const point = { x: right, y: box.y + box.height / 2 };
    assert.ok(await button.evaluate((expected, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && hit.closest("button") === expected && !hit.closest(".turnover-section-label, .turnover-group-count, svg");
    }, point), "the blank area next to the jump button still toggles the group");
    return point;
  }

  for (const activation of ["pointer", "Enter", "Space"] as const) {
    await scrollToRow(dialog, source, 0.5);
    await frame(page);
    const original = await blankRightEdge(source);
    await page.mouse.click(original.x, original.y);
    assert.deepEqual(await expandedStates(), ["true", "true", "true"]);
    await scrollToRow(dialog, productRow(dialog, 100), 0.5);
    await pinned.waitFor();
    await frame(page);
    const [deepTop, left] = await scrollPosition(dialog);
    assert.equal(left, horizontal);
    const [pinnedBox, storeBox, sourceBefore] = await Promise.all([
      pinned.boundingBox(), sticky(dialog).locator(".turnover-preview-store").boundingBox(), source.boundingBox()
    ]);
    assert.ok(pinnedBox && storeBox && sourceBefore && sourceBefore.y + sourceBefore.height < storeBox.y);
    assert.ok(pinnedBox.y >= storeBox.y + storeBox.height - 1);
    if (activation === "pointer") {
      const point = await blankRightEdge(pinned);
      await page.mouse.click(point.x, point.y);
    } else {
      await scroll.focus();
      await page.keyboard.press("Tab");
      assert.ok(await pinned.evaluate(button => button === document.activeElement));
      await page.keyboard.press(activation);
      assert.ok(await source.evaluate(button => button === document.activeElement));
    }
    await frame(page);
    assert.deepEqual(await expandedStates(), ["true", "false", "true"]);
    assert.deepEqual(await names(dialog), [...data.rows.slice(0, 40), ...data.rows.slice(120)].map(item => item.name));
    const sourceAfter = await source.boundingBox();
    assert.ok(sourceAfter && Math.abs(sourceAfter.y - pinnedBox.y) <= 2,
      "the original heading replaces its pinned copy immediately below the pinned stack");
    await blankRightEdge(source);
    const [anchoredTop, anchoredLeft] = await scrollPosition(dialog);
    assert.equal(anchoredLeft, horizontal);
    const maxTop = await scroll.evaluate(element => element.scrollHeight - element.clientHeight);
    assert.ok(anchoredTop > 0 && anchoredTop + 300 < deepTop && deepTop < maxTop,
      "collapse anchors the original heading even when the old offset would still be valid");

    if (activation === "pointer") {
      await page.mouse.move(original.x, original.y);
      await page.mouse.wheel(0, 160);
      await page.waitForFunction(top => document.querySelector(".turnover-preview-scroll")!.scrollTop >= top + 100, anchoredTop);
      const screen = page.viewportSize();
      assert.ok(screen);
      // A geometry change must not reapply the collapse anchor after the wheel moved it.
      await page.setViewportSize({ ...screen, height: screen.height - 40 });
      await frame(page);
      const [manualTop, manualLeft] = await scrollPosition(dialog);
      assert.ok(manualTop >= anchoredTop + 100, "manual scrolling is not pulled back to the collapsed heading");
      assert.equal(manualLeft, horizontal);
    }
  }
});

test("focus follows a pinned category across a scroll and returns to the viewport when none remains", async t => {
  const data = report();
  setRows(data, Array.from({ length: 180 }, (_, i) => ({
    ...row(i), rootGroupKey: `g${Math.floor(i / 60)}`, rootGroupName: `Раздел ${Math.floor(i / 60)}`
  })));
  const { dialog, page } = await view(t, data);
  const scroll = viewport(dialog), pinned = pinnedGroup(dialog);
  await scrollToRow(dialog, productRow(dialog, 30), 0.4);
  await pinned.focus();
  await scrollToRow(dialog, productRow(dialog, 90), 0.4);
  await frame(page);
  assert.match(await pinned.innerText(), /Раздел 1/);
  assert.ok(await pinned.evaluate(el => el === document.activeElement));
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await pinned.waitFor({ state: "hidden" });
  assert.ok(await scroll.evaluate(el => el === document.activeElement));

  // Enter activates the still-focused original even after scrolling away from it.
  const source = groups(dialog).nth(1);
  await source.focus();
  await scrollToRow(dialog, productRow(dialog, 10), 0.5);
  await page.keyboard.press("Enter");
  await frame(page);
  assert.equal(await source.getAttribute("aria-expanded"), "false");
  const [button, region, head] = await Promise.all([source.boundingBox(), scroll.boundingBox(), dialog.locator("thead").boundingBox()]);
  assert.ok(button && region && head && button.y >= head.y + head.height - 2 && button.y + button.height <= region.y + region.height + 1);

  // A scroll with no wheel/pointer/key event (e.g. browser Find) also releases that anchor.
  await scrollToRow(dialog, productRow(dialog, 100), 0.4);
  await frame(page);
  const top = (await scrollPosition(dialog))[0];
  await page.setViewportSize({ width: 1365, height: 720 });
  await frame(page);
  assert.ok(Math.abs((await scrollPosition(dialog))[0] - top) < 3);
});
