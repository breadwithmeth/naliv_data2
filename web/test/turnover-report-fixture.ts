import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, type TestContext } from "node:test";
import type { Locator, Page, Route } from "playwright";
import type { TurnoverOptions, TurnoverPreview, TurnoverPreviewRow } from "../src/api";
import { previewPath, startTurnoverBrowser, type TurnoverBrowser, type TurnoverBrowserSession } from "./turnover-browser";

export function row(index = 0): TurnoverPreviewRow {
  return {
    key: `row-${index}`, name: `Товар ${index}`, sku: `sku-${index}`, article: `article-${index}`,
    storeKey: "store-a", storeName: "Магазин А", categoryName: "Категория", unit: "шт.",
    rootGroupKey: "root", rootGroupName: "Верхняя группа",
    noSalesHistory: false, openingQty: 8, closingQty: 12, averageQty: 10,
    openingCost: 80, closingCost: 120, averageCost: 100,
    periodSales: { quantity: 25, cost: 250, revenue: 400, averageDailyQty: 12.5, averageDailyCost: 125 },
    turnoverQty: 2.5, turnoverQtyDays: 1.2, turnoverCost: 2.5, turnoverCostDays: 1.2,
    daily: [8, 10, 12].map((quantity, day) => ({ date: `2026-11-0${day + 1}`, unit: "шт.", quantity, stockCost: quantity * 10, salesQty: 0, salesCost: 0, revenue: 0, weight: day === 1 ? 1 : 0.5 })),
    purchaseQty: 4, purchaseCost: 200, stockDays: 1, risks: [], primaryAction: null
  };
}

export function report(): TurnoverPreview {
  const product = row();
  const total: TurnoverPreview["totals"]["overall"] = {
    unit: "шт.", openingQty: 8, closingQty: 12, averageQty: 10,
    openingCost: 80, closingCost: 120, averageCost: 100,
    periodSales: product.periodSales, comparisonSales: product.periodSales,
    quantityChange: { pct: 0, status: "comparable" }, costChange: { pct: 0, status: "comparable" },
    turnoverQty: 2.5, turnoverQtyDays: 1.2, turnoverCost: 2.5, turnoverCostDays: 1.2,
    stockDays: 1, excessQty: 0, deficitQty: 0, recommendedOrderQty: 0, openOrderQty: 0,
    stagnantCost: { d30: 0, d60: 0, d90: 0 }, daily: product.daily.map((day) => ({ ...day }))
  };
  return {
    params: { from: "2026-11-01", to: "2026-11-04", mode: "quantity", profile: "sample", groupBy: "sku" },
    comparison: { from: "2026-10-29", to: "2026-11-01", days: 3 },
    norms: { defaults: {
      minDays: 3, staleDays: 30, criticalStaleDays: 60, excessDays: 30, stopDays: 90,
      changePct: 20, targetDays: 14, highStockCost: null, leadTimeDays: null
    }, categories: {} },
    rows: [product], daily: [], transfers: [], totals: { overall: total, byUnit: [], byStore: [] },
    summary: { rowCount: 1, totalRowCount: 1, stagnantCount: 0, skuCount: 1, stockCost: 120,
      noSalesCount: 0, overstockCount: 0, deficitCount: 0, frozen30Cost: 0, frozen60Cost: 0,
      frozen90Cost: 0, costCoveragePct: 100, stockCoveragePct: 100 },
    options: { stores: [], warehouses: [], categories: [], brands: [], skus: [] },
    coverage: { firstStockDate: "2026-11-01", lastStockDate: "2026-11-03", firstSalesDate: "2026-11-01",
      lastSalesDate: "2026-11-03", missingStockDates: [], requestedTo: null, observedDays: 3, expectedDays: 3 },
    methodology: [], warnings: [], generatedAt: "2026-11-04T00:00:00.000Z"
  };
}

// Setup: npm ci; npx playwright install chromium; npm run test:web:turnover.
// Alternatively set TURNOVER_CHROMIUM_EXECUTABLE to a local Chromium binary.

export let browser: TurnoverBrowser;
before(async () => { browser = await startTurnoverBrowser(); });
after(async () => { await browser?.close(); });


export const loadButton = (page: Page) => page.getByRole("button", { name: "Загрузить отчёт", exact: true });
export const openButton = (page: Page) => page.getByRole("button", { name: "Открыть отчёт", exact: true });
export const excelButton = (page: Page) => page.getByRole("button", { name: "Скачать Excel", exact: true });
export const closeButton = (dialog: Locator) => dialog.getByRole("button", { name: "Закрыть", exact: true });
export const expandAll = (dialog: Locator) => dialog.getByRole("button", { name: "Раскрыть всё", exact: true });
export const collapseAll = (dialog: Locator) => dialog.getByRole("button", { name: "Свернуть всё", exact: true });
export const products = (dialog: Locator) => dialog.locator("tbody .turnover-preview-product");
export const groups = (dialog: Locator) => dialog.locator("tr[data-turnover-boundary=group] .turnover-group-toggle");
export const viewport = (dialog: Locator) => dialog.getByRole("region", { name: "Таблица оборачиваемости" });
export const sticky = (dialog: Locator) => dialog.locator(".turnover-preview-sticky");
export const pinnedGroup = (dialog: Locator) => sticky(dialog).locator(".turnover-group-toggle");
export const overallTotals = (dialog: Locator) => dialog.getByRole("rowgroup", { name: "Итог по всему отбору", exact: true });
export const storeTotals = (dialog: Locator) => dialog.locator('tbody:has(> tr[data-turnover-boundary="subtotal"])');
export const quantityTotals = (scope: Locator) => scope.locator("tr.turnover-quantity-total");
export const financialTotal = (scope: Locator) => scope.locator("tr.turnover-money-total");
export const query = (route: Route) => new URL(route.request().url()).searchParams;
export const frame = (page: Page) => page.evaluate(() => {
  const { promise, resolve } = Promise.withResolvers<void>();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  return promise;
});

export async function setDates(page: Page, from = "2026-11-01", to = "2026-11-03") {
  await page.locator('input[type="date"]').nth(0).fill(from);
  await page.locator('input[type="date"]').nth(1).fill(to);
}

export async function session(t: TestContext, dates?: [string, string]) {
  const app = await browser.session(t);
  await app.goto();
  await loadButton(app.page).waitFor();
  await setDates(app.page, ...(dates ?? []));
  return app;
}

export const openCategories = (page: Page) => page.locator("summary").filter({ hasText: /^Категории/ }).click();

export async function categorySession(t: TestContext, categories: TurnoverOptions["categories"]) {
  const app = await browser.session(t);
  const { page } = app;
  await page.route(`**${previewPath}/options`, route => route.fulfill({
    json: { stores: [], warehouses: [], brands: [], categories } satisfies TurnoverOptions
  }));
  await app.goto();
  await setDates(page);
  await openCategories(page);
  return app;
}

export async function ready(app: TurnoverBrowserSession, data: TurnoverPreview) {
  const index = app.previews.count;
  // An open list covers the buttons below it.
  if (await app.page.locator(".picker[open]").count()) await app.page.keyboard.press("Escape");
  await loadButton(app.page).click();
  const req = await app.previews.at(index);
  await req.fulfill({ json: data });
  await openButton(app.page).waitFor();
  return req;
}

export async function open(page: Page) {
  await openButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Оборачиваемость" });
  await dialog.waitFor();
  return dialog;
}

export async function view(t: TestContext, data: TurnoverPreview) {
  const to = new Date(Date.parse(data.params.to) - 86_400_000).toISOString().slice(0, 10);
  const app = await session(t, [data.params.from, to]);
  if (data.params.profile === "summary") await app.page.getByLabel("Разбить по магазинам").check();
  if (data.params.includeIncomplete) {
    await app.page.getByText("Дополнительные настройки", { exact: true }).click();
    await app.page.getByLabel("Включить строки без полного расчёта").check();
  }
  await ready(app, data);
  return { ...app, dialog: await open(app.page) };
}

export function productRow(dialog: Locator, index: number) {
  return products(dialog).nth(index).locator("..");
}

export function cellText(cells: Locator): Promise<string[]> {
  return cells.evaluateAll(cells => cells.map(cell => {
    const copy = cell.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".turnover-visually-hidden").forEach(label => label.remove());
    return (copy.textContent ?? "").trim().replace(/\s+/g, " ");
  }));
}

export const cells = (row: Locator) => cellText(row.locator("td"));
export const moneyCells = (row: Locator) => cellText(row.locator("td.turnover-money"));
export const quantityCells = (row: Locator) => cellText(row.locator("td:not([colspan])"));

export function names(dialog: Locator): Promise<string[]> {
  return products(dialog).evaluateAll(headers => headers.map(header => {
    return (header.firstChild?.textContent ?? "").trim();
  }));
}

export function setRows(data: TurnoverPreview, rows: TurnoverPreviewRow[]) {
  data.rows = rows;
  data.summary.rowCount = data.summary.totalRowCount = rows.length;
  data.summary.skuCount = new Set(rows.map(item => item.sku).filter(Boolean)).size;
}


export async function pairedReport(): Promise<TurnoverPreview> {
  try {
    return JSON.parse(await readFile(new URL("../../verify-out-paired/turnover-preview.json", import.meta.url), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const data = report();
  Object.assign(data.params, { profile: "summary", sort: "name" });
  setRows(data, Array.from({ length: 148 }, (_, index) => {
    const inStore = index % 74;
    const group = inStore < 30 ? "g1" : inStore < 60 ? "g2" : inStore < 73 ? "g3" : null;
    return { ...row(index), name: `Товар ${String(index).padStart(3, "0")}`, unit: inStore % 4 ? "шт" : "кг",
      storeKey: index < 74 ? "store-a" : "store-b", storeName: index < 74 ? "Магазин А" : "Магазин Б",
      rootGroupKey: group, rootGroupName: group === "g3" ? "Другая категория" : group === null ? "" : "Категория-тёзка" };
  }));
  data.totals.byUnit = [
    { ...data.totals.overall, unitKey: "unit:kg", unit: "кг" },
    { ...data.totals.overall, unitKey: "unit:pieces", unit: "шт" }
  ];
  data.totals.byStore = ["store-a", "store-b"].map(storeKey => ({
    storeKey, total: data.totals.overall, byUnit: data.totals.byUnit
  }));
  return data;
}

export async function scrollToRow(dialog: Locator, row: Locator, fraction: number) {
  const scroll = await viewport(dialog).boundingBox();
  const target = await row.boundingBox();
  assert.ok(scroll && target);
  await viewport(dialog).evaluate((element, dy) => { element.scrollTop += dy; },
    target.y - scroll.y - scroll.height * fraction);
}

export function scrollPosition(dialog: Locator) {
  return viewport(dialog).evaluate(element => [element.scrollTop, element.scrollLeft]);
}

export function backgroundPosition(page: Page) {
  return page.evaluate(() => [window.scrollX, window.scrollY, document.body.getAttribute("style"),
    document.documentElement.getAttribute("style")]);
}
