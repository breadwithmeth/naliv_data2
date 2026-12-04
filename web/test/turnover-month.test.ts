import assert from "node:assert/strict";
import { test } from "node:test";
import { startTurnoverBrowser } from "./turnover-browser";
import type { TurnoverMonthReport, TurnoverMonthItem, MonthAmount } from "../../api/src/services/turnover-month-types";

const known = (value: string): MonthAmount => ({ value, known: value, missing: 0, estimated: 0 });
const missing: MonthAmount = { value: null, known: "0", missing: 1, estimated: 0 };
const partial: MonthAmount = { value: null, known: "25.50", missing: 1, estimated: 1 };
const q = { opening: known("0"), closing: known("5"), average: known("5"), saleQty: known("0"), returnQty: known("0"), purchaseQty: known("5") };
const metrics = { opening: missing, closing: partial, average: { value: null, known: null, missing: 2, estimated: 1 }, grossRevenue: known("250"), refundRevenue: known("13.25"), netRevenue: known("236.75"), netCost: partial, purchases: known("47.25"), coefficient: null, turnoverDays: null, quantity: q };
const sku = "00000000-0000-0000-0000-000000000001";
const defaultFilters: TurnoverMonthReport["filters"] = { store: [], category: [], storeScope: "retail", excludeZero: false, includeIncomplete: false, splitByStore: false };
const filters: TurnoverMonthReport["filters"] = {
  store: ["store-a"], category: ["root"], storeScope: "all", excludeZero: true, includeIncomplete: true,
  splitByStore: true, warehouse: "warehouse-a", brand: "brand-a", search: "Товар"
};
const item = { key: sku, label: "Товар с неизвестной единицей", unit: null, metrics };
const additionalItems = Array.from({ length: 100 }, (_, i) => ({
  key: `00000000-0000-0000-0000-${String(i + 2).padStart(12, "0")}`, label: `Товар ${i + 2}`, unit: "кг",
  metrics: { ...metrics, grossRevenue: i === 0 ? known("9007199254740993.10") : metrics.grossRevenue,
    purchases: i === 0 ? missing : metrics.purchases,
    quantity: { ...q, closing: known(i === 0 ? "9007199254740993.125" : "3.125"), saleQty: known("1.25"), returnQty: missing } }
}));
const storeSkus = [item, ...additionalItems].map(row => ({
  ...row, key: `address:a/${row.key}`, sku: row.key, store: "address:a", storeLabel: "Физическая точка"
}));
const report: TurnoverMonthReport = { kind: "month-close", from: "2026-11-01", to: "2026-12-01", openingDate: "2026-11-01", closingDate: "2026-12-01", generation: "test-3864", currency: "KZT", status: "partial", metrics,
  coverage: { retailDays: 30, chequeDays: 30, receiptDays: 30, balanceDates: 31, outOfMonthShifts: 26, outOfMonthCheques: 365 }, method: "Средний запас по выбранным параметрам", warnings: ["Returns reduce net cost"],
  stores: [{ key: "address:a", label: "Физическая точка", metrics }], units: [{ key: "unknown:item", label: "Единица не указана", unit: null, metrics }],
  filters, skus: [item, ...additionalItems], storeSkus,
  daily: Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i+1).padStart(2,"0")}`, stockDate: i === 29 ? "2026-12-01" : `2026-11-${String(i+2).padStart(2,"0")}`, closing: partial, quantity: null, grossRevenue: known("0"), refundRevenue: known("0"), netRevenue: known("0"), netCost: missing, purchases: known("0") })) };
const detail: TurnoverMonthItem = { kind: "month-item", from: report.from, to: report.to, generation: report.generation, sku, name: "Товар с неизвестной единицей", group: null, article: null, unit: null, metrics,
  stores: report.stores, daily: report.daily, evidence: [{ kind: "stock", at: "2026-12-01 00:00:00", rawStore: "legal-key-a", store: "address:a", variant: "variant-a", quantity: "5", price: null, amount: null, source: null, priceAt: null, document: null, line: null }] };
detail.evidence.push({ kind: "sale", at: "2026-11-01 12:00:00", rawStore: "legal-key-a", store: "address:a", variant: "", quantity: "-2", price: "10", amount: "-20", source: "purchase-month", priceAt: "2026-12-02 12:00:00", document: "purchase-document", line: 7, priceKind: "Городской закупочный прайс", priceScope: "city" });
detail.daily = report.daily.map(day => ({ ...day, quantity: known("5") }));

test("filtered November opens the store/SKU split and keeps its scope and missing values through drilldown and Excel", async t => {
  const browser = await startTurnoverBrowser();
  t.after(() => browser.close());
  const session = await browser.session(t);
  const aggregateReport = { ...report, generation: "test-3865", filters: { ...filters, splitByStore: false }, storeSkus: [] };
  await session.context.route("**/api/reports/turnover/month/item?**", route => {
    const generation = new URL(route.request().url()).searchParams.get("generation");
    return route.fulfill({ json: generation === aggregateReport.generation
      ? { ...detail, generation, name: "Товар с неизвестной единицей · без разбивки" } : detail });
  });
  await session.goto();
  const page = session.page;
  await page.locator('.turnover-form input[type="date"]').nth(0).fill(report.from);
  await page.locator('.turnover-form input[type="date"]').nth(1).fill("2026-11-30");
  await page.locator(".turnover-store-filter summary").click();
  await page.getByRole("checkbox", { name: "Магазин А", exact: true }).check();
  await page.locator(".turnover-store-filter summary").click();
  await page.getByRole("searchbox", { name: "Товар", exact: true }).fill("Товар");
  await page.getByRole("checkbox", { name: "Разбить по магазинам", exact: true }).check();
  await page.getByText("Дополнительные настройки", { exact: true }).click();
  await page.locator(".turnover-advanced .turnover-selector summary").click();
  await page.getByRole("checkbox", { name: "Верхняя группа", exact: true }).check();
  await page.getByRole("combobox", { name: "Склад", exact: true }).selectOption("warehouse-a");
  await page.getByRole("combobox", { name: "Бренд", exact: true }).selectOption("brand-a");
  await page.getByRole("checkbox", { name: "Включать офисы и отделы", exact: true }).check();
  await page.getByRole("checkbox", { name: "Исключить нулевые товары", exact: true }).check();
  await page.getByRole("checkbox", { name: "Включить строки без полного расчёта", exact: true }).check();
  await page.getByRole("button", { name: "Загрузить отчёт", exact: true }).click();
  const request = await session.previews.at(0);
  const params = new URL(request.request().url()).searchParams;
  assert.equal(params.get("from"), report.from); assert.equal(params.get("to"), report.to);
  assert.deepEqual(params.getAll("store"), ["store-a"]);
  assert.deepEqual(params.getAll("category"), ["root"]);
  for (const [key, value] of Object.entries({
    profile: "summary", storeScope: "all", warehouse: "warehouse-a", brand: "brand-a", search: "Товар",
    excludeZero: "true", includeIncomplete: "true"
  })) assert.equal(params.get(key), value, key);
  await request.fulfill({ json: report });
  await page.getByText(/строк: 101/).waitFor();
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Полный период · есть неподтверждённые данные", { exact: false }).waitFor();
  const summary = dialog.locator('.turnover-month-summary');
  assert.match(await summary.locator("caption").textContent() ?? "", /по выбранным параметрам/);
  assert.equal(await summary.locator('tr').first().locator('td > span').textContent(), "—");
  assert.match(await summary.locator('tr').nth(1).textContent() ?? "", /25,5.*Неполная сумма.*расчётную оценку/);
  assert.match(await summary.textContent() ?? "", /236,75/);
  const split = dialog.getByRole("button", { name: "Товары по магазинам", exact: true });
  assert.equal(await dialog.getByRole("button", { name: "Магазины", exact: true }).getAttribute("aria-pressed"), "true");
  await split.click();
  assert.equal(await split.getAttribute("aria-pressed"), "true");
  const splitRows = dialog.locator(".turnover-month-table tbody tr");
  assert.equal(await splitRows.count(), 100);
  assert.match(await splitRows.first().textContent() ?? "", /Товар с неизвестной единицей.*Физическая точка.*Единица не указана/);
  const preciseCells = splitRows.nth(1).locator("td");
  assert.equal((await preciseCells.nth(5).locator("span").textContent())?.replace(/\s/g, ""), "9007199254740993,1");
  assert.equal((await preciseCells.nth(3).locator("small").last().textContent())?.replace(/\s/g, ""), "9007199254740993,125");
  assert.match(await preciseCells.nth(9).textContent() ?? "", /Неполная сумма.*пропусков цены/);
  await dialog.getByRole("button", { name: "Следующие строки", exact: true }).click();
  assert.equal(await splitRows.count(), 1);
  assert.match(await splitRows.first().textContent() ?? "", /Товар 101.*Физическая точка.*кг.*3,125.*1,25.*Неполное количество/);
  assert.ok(await dialog.getByRole("button", { name: "Следующие строки", exact: true }).isDisabled());
  await dialog.getByRole("button", { name: "Предыдущие строки", exact: true }).click();
  const itemUrl = /\/api\/reports\/turnover\/month\/item\?/;
  const [drilldown] = await Promise.all([page.waitForRequest(itemUrl), splitRows.first().getByRole("button").click()]);
  const itemParams = new URL(drilldown.url()).searchParams;
  assert.equal(itemParams.get("generation"), report.generation);
  assert.equal(itemParams.get("sku"), sku);
  assert.deepEqual(JSON.parse(itemParams.get("filters") ?? "null"), report.filters);
  await dialog.locator('.turnover-month-detail h3').waitFor();
  await dialog.getByRole('button', { name: 'Единицы', exact: true }).click();
  assert.deepEqual(await dialog.locator('.turnover-month-table').last().locator('tbody tr td').allTextContents(), ['0','5','5','0','0','5']);
  await dialog.getByRole('button', { name: 'По дням', exact: true }).click();
  const days = dialog.locator('.turnover-month-table').last().locator('tbody tr');
  assert.equal(await days.count(), 30);
  assert.match(await days.last().textContent() ?? '', /30\.11.*2026-12-01/);
  await dialog.getByRole('button', { name: 'SKU', exact: true }).click();
  await dialog.getByRole('searchbox', { name: 'Поиск SKU / товара' }).fill('неизвестной');
  assert.match(await summary.textContent() ?? '', /Неполная сумма/);
  await dialog.locator('.turnover-month-detail summary').click();
  await dialog.getByText('Нет подтверждённой цены', { exact: true }).waitFor();
  assert.match(await dialog.locator('.turnover-month-detail').textContent() ?? '', /legal-key-a.*variant-a.*5/s);
  assert.match(await dialog.locator('.turnover-month-detail').textContent() ?? '', /Расчётная: месячная закупочная цена.*Городской закупочный прайс.*Точка своего города.*purchase-document.*2026-12-02 12:00:00/s);
  assert.equal(await dialog.getByRole("columnheader", { name: "Остаток, единица не указана", exact: true }).count(), 1);
  assert.equal(await dialog.locator(".turnover-month-detail table").nth(2).locator("tbody tr").first().locator("td").nth(1).textContent(), "5");
  await dialog.getByRole('button', { name: 'Закрыть детализацию SKU', exact: true }).click();
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.getByRole('button', { name: 'Скачать Excel', exact: true }).click();
  const workbook = await session.workbooks.at(0);
  const workbookParams = new URL(workbook.request().url()).searchParams;
  assert.equal(workbookParams.get('generation'), report.generation);
  assert.equal(workbookParams.get('from'), report.from);
  assert.equal(workbookParams.get('to'), report.to);
  for (const key of ["store", "category", "profile", "storeScope", "warehouse", "brand", "search", "excludeZero", "includeIncomplete"]) {
    assert.deepEqual(workbookParams.getAll(key), params.getAll(key), key);
  }
  await workbook.fulfill({ body: 'transport fixture', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename=\"month.xlsx\"' } });
  await page.getByRole('button', { name: 'Открыть отчёт', exact: true }).click();
  assert.equal(session.previews.count, 1);
  assert.equal(await dialog.getByRole('searchbox', { name: 'Поиск SKU / товара' }).inputValue(), 'неизвестной');
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.getByRole("checkbox", { name: "Разбить по магазинам", exact: true }).uncheck();
  assert.ok(await page.getByRole("button", { name: "Открыть отчёт", exact: true }).isHidden());
  await page.getByRole("button", { name: "Загрузить отчёт", exact: true }).click();
  await (await session.previews.at(1)).fulfill({ json: aggregateReport });
  await page.getByText(/строк: 101/).waitFor();
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  assert.equal(await split.count(), 0);
  await dialog.getByRole("button", { name: "SKU", exact: true }).click();
  await dialog.getByRole("searchbox", { name: "Поиск SKU / товара" }).fill("неизвестной");
  const [nextDrilldown] = await Promise.all([page.waitForRequest(itemUrl), dialog.locator(".turnover-month-table button").click()]);
  const nextItemParams = new URL(nextDrilldown.url()).searchParams;
  assert.equal(nextItemParams.get("generation"), aggregateReport.generation);
  assert.deepEqual(JSON.parse(nextItemParams.get("filters") ?? "null"), aggregateReport.filters);
  await dialog.getByRole("heading", { name: "Товар с неизвестной единицей · без разбивки", exact: true }).waitFor();
});

test("hiding all incomplete November detail rows leaves selected-scope aggregates visible", async t => {
  const browser = await startTurnoverBrowser();
  t.after(() => browser.close());
  const session = await browser.session(t);
  await session.goto();
  const { page } = session;
  await page.locator('.turnover-form input[type="date"]').nth(0).fill(report.from);
  await page.locator('.turnover-form input[type="date"]').nth(1).fill("2026-11-30");
  await page.getByRole("checkbox", { name: "Разбить по магазинам", exact: true }).check();
  await page.getByRole("button", { name: "Загрузить отчёт", exact: true }).click();
  await (await session.previews.at(0)).fulfill({ json: {
    ...report, filters: { ...defaultFilters, splitByStore: true }, skus: [], storeSkus: []
  } });
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Товары по магазинам", exact: true }).click();
  await dialog.getByText("Нет видимых строк «магазин × товар».", { exact: true }).waitFor();
  assert.match(await dialog.locator(".turnover-month-summary").textContent() ?? "", /236,75.*Неполная сумма/);
  await dialog.getByRole("button", { name: "Магазины", exact: true }).click();
  assert.match(await dialog.getByRole("rowheader", { name: "Физическая точка", exact: true }).locator("..").textContent() ?? "",
    /25,5.*Неполная сумма/);
});

test("complete opening-only estimates remain visibly estimated", async t => {
  const browser = await startTurnoverBrowser();
  t.after(() => browser.close());
  const session = await browser.session(t);
  await session.goto();
  const page = session.page;
  await page.locator('.turnover-form input[type="date"]').nth(0).fill(report.from);
  await page.locator('.turnover-form input[type="date"]').nth(1).fill("2026-11-30");
  await page.getByRole("button", { name: "Загрузить отчёт", exact: true }).click();
  const request = await session.previews.at(0);
  await request.fulfill({ json: { ...report, status: "complete", filters: defaultFilters, storeSkus: [], metrics: { ...metrics,
    opening: { ...known("5"), estimated: 1 }, closing: known("5"), average: known("5"), netCost: known("5") } } });
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  assert.match(await page.locator(".turnover-month-status").textContent() ?? "", /Полный · содержит расчётную оценку/);
});

test("an unfiltered November report keeps its original wording and opens on the stores tab", async t => {
  const browser = await startTurnoverBrowser();
  t.after(() => browser.close());
  const session = await browser.session(t);
  await session.goto();
  const { page } = session;
  await page.locator('.turnover-form input[type="date"]').nth(0).fill(report.from);
  await page.locator('.turnover-form input[type="date"]').nth(1).fill("2026-11-30");
  await page.getByRole("button", { name: "Загрузить отчёт", exact: true }).click();
  await (await session.previews.at(0)).fulfill({ json: { ...report, filters: defaultFilters, storeSkus: [] } });
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  const dialog = page.getByRole("dialog");
  assert.equal(await dialog.locator(".turnover-month-summary caption").textContent(), "Сеть · ₸");
  assert.equal(await dialog.locator(".turnover-month-method summary").textContent(), "Методика и ограничения · видны для всей сети");
  assert.match(await dialog.textContent() ?? "", /Розница, чеки и поставки: 30\/30 дней · остатки: 31\/31 снимок\./);
  assert.equal(await dialog.getByRole("button", { name: "Магазины", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await dialog.getByRole("button", { name: "Товары по магазинам", exact: true }).count(), 0);
  assert.doesNotMatch(await dialog.textContent() ?? "", /Флажок «Включить строки без полного расчёта»/);
  await dialog.getByRole("button", { name: "SKU", exact: true }).click();
  assert.match(await dialog.textContent() ?? "", /Сетевая сводка и её пропуски не меняются при поиске\./);
  assert.match(await dialog.textContent() ?? "", /1 \/ 2/);
});
