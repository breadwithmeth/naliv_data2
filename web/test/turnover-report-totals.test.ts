import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import type { TurnoverPreview } from "../src/api";
import { row, report, closeButton, expandAll, collapseAll, products, overallTotals, storeTotals, quantityTotals, financialTotal, session, ready, open, view, productRow, cellText, cells, moneyCells, quantityCells, names, setRows } from "./turnover-report-fixture";

test("two-day selection keeps both half-endpoints and uses authoritative overall totals", async t => {
  const data = report();
  data.params.from = "2026-10-31";
  data.params.to = "2026-11-02";
  const item = data.rows[0];
  item.daily = [100, 200].map((quantity, index) => ({
    ...item.daily[index], date: index ? "2026-11-01" : "2026-10-31", quantity, weight: 0.5
  }));
  Object.assign(item, { averageQty: 777, turnoverQty: 4, turnoverQtyDays: 0.5 });
  Object.assign(data.totals.overall, {
    daily: item.daily.map((day, index) => ({ ...day, quantity: index * 200 })),
    averageQty: 50, turnoverQty: 7, turnoverQtyDays: 0.43,
    periodSales: { ...data.totals.overall.periodSales, quantity: 350 }
  });
  const { dialog } = await view(t, data);
  await dialog.getByRole("button", { name: "Показать дни (2)" }).waitFor();
  assert.deepEqual(await cells(productRow(dialog, 0)), ["150", "777", "4", "2", "25", "0,5", "100", "250", "0", "400", "4", "200", "100,00 %"]);
  const footer = overallTotals(dialog);
  assert.deepEqual(await quantityCells(quantityTotals(footer)), ["100", "50", "7", "2", "350", "0,43", "4"]);
  assert.deepEqual(await moneyCells(financialTotal(footer)), ["100", "250", "0", "400", "", "200", "100,00 %"]);
  assert.doesNotMatch(await dialog.locator("header").allTextContents().then(value => value.join(" ")) ?? "", /350/);
});

test("shortened coverage and exclusions have one short notice; detailed warnings stay closed", async t => {
  const data = report();
  data.coverage.requestedTo = "2026-11-06";
  data.excludedIncompleteRows = 7;
  data.coverage.missingStockDates = ["2026-11-02"];
  data.warnings = [
    "Часть денежных показателей недоступна из-за пропусков снимков или учётных цен.",
    "Не во все дни выбранного периода есть проведённый розничный отчёт магазина."
  ];
  const app = await session(t, ["2026-11-01", "2026-11-05"]);
  await ready(app, data);
  const dialog = await open(app.page);
  assert.match(await dialog.textContent() ?? "", /01\.11\.2026 — 03\.11\.2026/);
  const notice = dialog.getByRole("status");
  assert.equal(await notice.count(), 1);
  assert.match(await notice.textContent() ?? "", /Период сокращён.*05\.11\.2026.*Исключено строк без полного расчёта: 7.*Нет дневных снимков остатков: 1 из 3/s);
  const summary = dialog.getByText("Предупреждения (2)", { exact: true });
  const details = data.warnings.map(warning => dialog.getByText(warning, { exact: true }));
  for (const detail of details) assert.equal(await detail.isVisible(), false);
  await summary.click();
  for (const detail of details) assert.equal(await detail.isVisible(), true);
});

test("incomplete selection hides ineligible quantity rows and withholds totals for a different population", async t => {
  const data = report();
  data.excludedIncompleteRows = 2;
  setRows(data, [
    { ...row(0), name: "Complete missing identity", sku: null, article: null },
    { ...row(1), name: "Unknown opening", openingQty: null },
    { ...row(2), name: "Unknown ratios", turnoverQtyDays: null },
    { ...row(3), name: "Nonfinite cost ignored in quantity", averageCost: Infinity, turnoverCost: null }
  ]);
  const { page, dialog, ...app } = await view(t, data);
  assert.deepEqual(await names(dialog), ["Complete missing identity", "Nonfinite cost ignored in quantity"]);
  assert.equal(await dialog.locator('tbody td:not(.turnover-money) [aria-label="Показатель не рассчитан"]').count(), 0);
  assert.deepEqual(await moneyCells(productRow(dialog, 1)), ["—", "250", "0", "400", "4", "200", "100,00 %"]);
  assert.match(await dialog.textContent() ?? "", /Исключено строк без полного расчёта: 4/);
  const footer = overallTotals(dialog);
  assert.equal(await quantityTotals(footer).count(), 0);
  assert.equal(await financialTotal(footer).locator('[aria-label="Показатель не рассчитан"]').count(), 2);
  assert.deepEqual(await moneyCells(financialTotal(footer)), ["—", "—", "0", "800", "", "400", "100,00 %"]);
  assert.match(await dialog.getByRole("status").textContent() ?? "", /Количественный итог недоступен/);
  await closeButton(dialog).click();
  await page.getByText("Дополнительные настройки", { exact: true }).click();
  await page.getByLabel("Включить строки без полного расчёта").check();
  data.params.includeIncomplete = true;
  await ready({ page, ...app }, data);
  const optedIn = await open(page);
  assert.equal(await optedIn.getByRole("button", { name: "Показать дни (3)" }).getAttribute("aria-expanded"), "false");
  assert.deepEqual(await names(optedIn), data.rows.map(item => item.name));
  assert.ok(await optedIn.locator('tbody [aria-label="Показатель не рассчитан"]').count() > 0);
});

test("missing identifiers and units stay neutral and do not add quantitative columns", async t => {
  const data = report();
  data.params.includeIncomplete = true;
  data.params.profile = "summary";
  Object.assign(data.rows[0], { sku: "", article: null, storeKey: null, storeName: "Stale store name", unit: null,
    rootGroupKey: "unnamed", rootGroupName: "" });
  data.totals.overall.unit = null;
  data.totals.byStore = [{ storeKey: null, total: data.totals.overall, byUnit: [] }];
  const { dialog } = await view(t, data);
  assert.match(await dialog.textContent() ?? "", /Магазин не определён.*Группа без названия/s);
  assert.doesNotMatch(await dialog.textContent() ?? "", /SKU:|Артикул:|n\/a|Stale store name/);
  assert.equal(await dialog.getByRole("columnheader", { name: /^(Магазин|Единица)$/ }).count(), 0);
  assert.equal((await cells(productRow(dialog, 0))).length, 13);
  for (const [scope, label] of [
    [overallTotals(dialog), "ИТОГО по всему отбору, ₸"],
    [storeTotals(dialog), "ИТОГО по магазину, ₸"]
  ] as const) {
    assert.equal(await scope.getByRole("row").count(), 1);
    assert.equal(await quantityTotals(scope).count(), 0);
    assert.equal(await financialTotal(scope).getByRole("rowheader").textContent(), label);
    assert.deepEqual(await moneyCells(financialTotal(scope)), ["100", "250", "0", "400", "", "200", "100,00 %"]);
  }
  assert.equal(await dialog.getByRole("combobox").count(), 0);
  assert.match(await dialog.getByRole("status").textContent() ?? "", /Количественный итог недоступен/);
  for (const span of await dialog.locator('th[scope="rowgroup"]').evaluateAll(headers => headers.map(header => (header as HTMLTableCellElement).colSpan))) {
    assert.equal(span, 14);
  }
});

test("an opted-in homogeneous server unit named N/A² still has scoped quantity totals", async t => {
  const data = report();
  Object.assign(data.params, { profile: "summary", includeIncomplete: true });
  const item = data.rows[0];
  item.unit = "N/A²";
  item.daily = item.daily.map(day => ({ ...day, unit: "N/A²", unitKey: "unit-n-a-squared" }));
  const total = { ...data.totals.overall, unit: item.unit, daily: item.daily };
  data.totals.overall = total;
  data.totals.byStore = [{ storeKey: item.storeKey, total, byUnit: [] }];
  const { dialog } = await view(t, data);
  for (const [scope, label] of [
    [overallTotals(dialog), "ИТОГО по всему отбору"],
    [storeTotals(dialog), "ИТОГО по магазину"]
  ] as const) {
    assert.equal(await quantityTotals(scope).getByRole("rowheader").textContent(), `${label}, N/A²`);
    assert.deepEqual(await quantityCells(quantityTotals(scope)), ["20", "10", "2,5", "3", "25", "1,2", "4"]);
    assert.equal(await financialTotal(scope).getByRole("rowheader").textContent(), `${label}, ₸`);
  }
});

test("every keyed unit has its own quantity total and every scope has one independent financial total", async t => {
  const data = report();
  data.params.profile = "summary";
  const units = [
    { unitKey: "unit:pieces", unit: "шт", averageQty: 10, quantity: 109 },
    { unitKey: "unit-kilograms", unit: "кг", averageQty: 6, quantity: 15 },
    { unitKey: "unit-kilograms-other", unit: "кг", averageQty: null, quantity: null },
    { unitKey: "unit-litres", unit: "л", averageQty: 4, quantity: -9 },
    { unitKey: "unit-packs", unit: "упак", averageQty: 0, quantity: 0 },
    { unitKey: "unit-boxes", unit: "короб", averageQty: 12, quantity: 36 }
  ];
  const base = data.totals.overall;
  setRows(data, [
    ...units.map(({ unit }, index) => ({ ...row(index), unit })),
    { ...row(units.length), storeKey: "store-b", storeName: "Магазин Б",
      periodSales: { ...base.periodSales, cost: null }, daily: base.daily.map(day => ({ ...day, salesCost: null })) }
  ]);
  data.totals.byUnit = units.map(({ unitKey, unit, averageQty, quantity }, index) => ({
    ...base, unitKey, unit, averageQty, averageCost: 20 + index,
    daily: base.daily.map(day => ({ ...day, unit, quantity: averageQty })),
    periodSales: { ...base.periodSales, quantity, cost: 900 + index },
    turnoverQty: quantity === null || quantity < 0 ? null : quantity ? 2.5 : 0,
    turnoverQtyDays: quantity !== null && quantity > 0 ? 1.2 : null, turnoverCostDays: 33 + index
  }));
  data.totals.overall = {
    ...base, unit: null, daily: [], openingQty: null, closingQty: null, averageQty: null,
    turnoverQty: null, turnoverQtyDays: null, averageCost: 1234.5, turnoverCost: 0.2167, turnoverCostDays: 4.75,
    periodSales: { ...base.periodSales, quantity: null, cost: 267.5, revenue: 9999 }
  };
  data.totals.byStore = [
    { storeKey: "store-a",
      total: { ...data.totals.overall, averageCost: 976.75, turnoverCost: null, turnoverCostDays: null,
        periodSales: { ...data.totals.overall.periodSales, cost: -5.5 } },
      byUnit: data.totals.byUnit.map((unit, index) => ({
        ...unit, averageQty: unit.averageQty === null ? null : unit.averageQty / 2,
        daily: unit.daily.map(day => ({ ...day, quantity: day.quantity === null ? null : day.quantity / 2 })),
        periodSales: { ...unit.periodSales, quantity: [108, 14, null, -10, 0, 35][index] }
      })) },
    { storeKey: "store-b", byUnit: [],
      total: { ...base, averageCost: 0, turnoverCost: null, turnoverCostDays: null,
        periodSales: { ...base.periodSales, cost: null, revenue: 8888, quantity: 12 } } }
  ];

  const { dialog } = await view(t, data);
  const overall = overallTotals(dialog);
  const subtotals = storeTotals(dialog);
  const firstStore = subtotals.nth(0);
  const secondStore = subtotals.nth(1);
  await collapseAll(dialog).click();
  assert.equal(await products(dialog).count(), 0);
  assert.equal(await subtotals.count(), 2);
  assert.equal(await dialog.getByRole("combobox").count(), 1);
  assert.equal(await dialog.getByRole("combobox", { name: "Перейти к магазину", exact: true }).count(), 1);
  await dialog.getByRole("button", { name: "Показать дни (3)" }).click();

  const expected = [
    ["шт", ["10", "5", "10", "5", "10", "20", "10", "2,5", "3", "109", "1,2"],
      ["5", "2,5", "5", "2,5", "5", "10", "5", "2,5", "3", "108", "1,2"]],
    ["кг (1)", ["6", "3", "6", "3", "6", "12", "6", "2,5", "3", "15", "1,2"],
      ["3", "1,5", "3", "1,5", "3", "6", "3", "2,5", "3", "14", "1,2"]],
    ["кг (2)", ["—", "—", "—", "—", "—", "—", "—", "—", "3", "—", "—"],
      ["—", "—", "—", "—", "—", "—", "—", "—", "3", "—", "—"]],
    ["л", ["4", "2", "4", "2", "4", "8", "4", "—", "3", "-9", "—"],
      ["2", "1", "2", "1", "2", "4", "2", "—", "3", "-10", "—"]],
    ["упак", ["0", "0", "0", "0", "0", "0", "0", "0", "3", "0", "—"],
      ["0", "0", "0", "0", "0", "0", "0", "0", "3", "0", "—"]],
    ["короб", ["12", "6", "12", "6", "12", "24", "12", "2,5", "3", "36", "1,2"],
      ["6", "3", "6", "3", "6", "12", "6", "2,5", "3", "35", "1,2"]]
  ] as const;

  for (const [scope, label, money, units] of [
    [overall, "ИТОГО по всему отбору", ["1 234,5", "267,5", "0 Неполная сумма", "2 800", "", "1 400", "100,00 %"],
      expected.map(([unit, values]) => [unit, values] as const)],
    [firstStore, "ИТОГО по магазину", ["976,75", "-5,5", "0", "2 400", "", "1 200", "100,00 %"],
      expected.map(([unit, , values]) => [unit, values] as const)],
    [secondStore, "ИТОГО по магазину", ["0", "—", "—", "400", "", "200", "100,00 %"],
      [["шт.", ["8", "4", "10", "6", "12", "20", "10", "2,5", "3", "12", "1,2"]]]]
  ] as const) {
    assert.equal(await scope.getByRole("row").count(), units.length + 1);
    assert.equal(await quantityTotals(scope).count(), units.length);
    assert.equal(await financialTotal(scope).count(), 1);
    for (const [unit, values] of units) {
      const total = scope.getByRole("rowheader", { name: `${label}, ${unit}`, exact: true }).locator("..");
      assert.equal(await total.count(), 1);
      const shown = await quantityCells(total);
      assert.deepEqual(shown.slice(0, -1), values);
      assert.deepEqual(await cellText(total.locator('td[colspan="4"]')), [""]);
      assert.equal(await total.locator('[aria-label="Показатель не рассчитан"]').count(),
        values.filter(value => value === "—").length + Number(shown.at(-1) === "—"));
    }
    const financial = financialTotal(scope);
    assert.equal(await financial.getByRole("rowheader").textContent(), `${label}, ₸`);
    assert.deepEqual(await moneyCells(financial), money);
    assert.deepEqual(await cellText(financial.locator('td[colspan="11"]')), [""]);
  }
  await expandAll(dialog).click();
  const body = (await dialog.locator("tbody").allTextContents()).join(" ");
  assert.ok(body.indexOf("ИТОГО по магазину") > body.indexOf("Товар 5"));
  assert.ok(body.indexOf("ИТОГО по магазину") < body.indexOf("Товар 6"));
  assert.doesNotMatch(await dialog.textContent() ?? "", /unit:pieces|unit-kilograms|\b9 999\b|\b8 888\b/);
});

function purchaseReport(): TurnoverPreview {
  const data = report();
  data.params.profile = "summary";
  const priced = (index: number, group: string, sales: number, qty: number | null, cost: number | null) => ({
    ...row(index), rootGroupKey: group, rootGroupName: `Группа ${group}`, purchaseQty: qty, purchaseCost: cost,
    periodSales: { ...row(index).periodSales, cost: 777, revenue: sales }
  });
  setRows(data, [priced(0, "g1", 250, 4, 200), priced(1, "g1", 100, 8, 400), priced(2, "g1", 50, 0, 0), priced(3, "g2", 90, null, null)]);
  data.totals.byStore = [{ storeKey: "store-a", byUnit: [], total: data.totals.overall }];
  return data;
}

test("purchase and profitability show per product, with a negative result and a blank when nothing was bought", async t => {
  const { dialog } = await view(t, purchaseReport());
  const last = async (row: Locator) => (await cells(row)).slice(-3);
  assert.deepEqual(await last(productRow(dialog, 0)), ["4", "200", "25,00 %"]);
  assert.deepEqual(await last(productRow(dialog, 1)), ["8", "400", "-75,00 %"]);
  assert.deepEqual(await last(productRow(dialog, 2)), ["0", "0", ""], "no purchase: profitability stays blank");
  assert.deepEqual(await last(productRow(dialog, 3)), ["", "—", ""], "unknown purchase is not a zero");
});

test("scope totals divide summed retail amounts by summed purchase and never average the row percentages", async t => {
  const { dialog } = await view(t, purchaseReport());
  const category = dialog.getByRole("rowheader", { name: "ИТОГО по категории, ₸", exact: true }).locator("..");
  const withUnits = dialog.locator("tr.turnover-total-category.turnover-quantity-total");
  const last = async (row: Locator, count: number) => (await cells(row)).slice(-count);
  const quantityOf = async (row: Locator) => (await quantityCells(row)).at(-1);
  // Retail: (250 + 100 + 50 − 600) / 600 × 100; the mean of the row percentages 25 and −75 would be −25.
  assert.deepEqual(await last(category.first(), 3), ["", "600", "-33,33 %"]);
  assert.deepEqual((await cells(category.first())).at(-4), "400", "the retail amount is totalled over all units");
  assert.equal(await quantityOf(withUnits.first()), "12", "purchase quantity totals per unit like sales quantity");
  assert.deepEqual(await last(category.nth(1), 2), ["—", "—"], "a category without a known purchase has no total");
  const store = financialTotal(storeTotals(dialog));
  assert.deepEqual(await last(store, 2), ["600 Неполная сумма", "—"], "an unknown product makes the scope partial");
  assert.deepEqual(await last(financialTotal(overallTotals(dialog)), 2), ["600 Неполная сумма", "—"]);
});

test("the purchase block and its help entries stay readable at three widths", async t => {
  const { page, dialog } = await view(t, purchaseReport());
  const header = dialog.getByRole("columnheader", { name: "Рентабельность, %", exact: true });
  assert.equal(await header.getAttribute("title"), "(Розничная стоимость − Закуп) / Закуп × 100. Если закупа за период не было — пусто");
  const snapshots = process.env.TURNOVER_LAYOUT_VISUAL_DIR;
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await header.scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (snapshots) await page.screenshot({ path: join(snapshots, `preview-purchase-${width}-${colorScheme}.png`), animations: "disabled" });
    }
  }
  await dialog.getByRole("button", { name: "Как считаются показатели", exact: true }).click();
  const help = page.getByRole("dialog", { name: "Как считаются показатели", exact: true });
  for (const name of ["Розничная стоимость, ₸", "Закуп, шт", "Закуп, ₸", "Рентабельность, %", "Доля товаров без движения за прошлый календарный месяц и за прошлый квартал"]) {
    assert.equal(await help.locator("li > strong", { hasText: name }).count(), 1, name);
  }
  assert.match(await help.textContent() ?? "", /\(Розничная стоимость − Закуп\) \/ Закуп × 100\. Если закупа за период не было — пусто/);
});
