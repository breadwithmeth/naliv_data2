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
const report: TurnoverMonthReport = { kind: "month-close", from: "2026-11-01", to: "2026-12-01", openingDate: "2026-11-01", closingDate: "2026-12-01", generation: "test-3864", currency: "KZT", status: "partial", metrics,
  coverage: { retailDays: 30, chequeDays: 30, receiptDays: 30, balanceDates: 31, outOfMonthShifts: 26, outOfMonthCheques: 365 }, method: "Daily network mean, not sum of SKU averages", warnings: ["Returns reduce net cost"],
  stores: [{ key: "address:a", label: "Физическая точка", metrics }], units: [{ key: "unknown:item", label: "Единица не указана", unit: null, metrics }],
  skus: [{ key: sku, label: "Товар с неизвестной единицей", unit: null, metrics }],
  daily: Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i+1).padStart(2,"0")}`, stockDate: i === 29 ? "2026-12-01" : `2026-11-${String(i+2).padStart(2,"0")}`, closing: partial, quantity: null, grossRevenue: known("0"), refundRevenue: known("0"), netRevenue: known("0"), netCost: missing, purchases: known("0") })) };
const detail: TurnoverMonthItem = { kind: "month-item", from: report.from, to: report.to, generation: report.generation, sku, name: "Товар с неизвестной единицей", group: null, article: null, unit: null, metrics,
  stores: report.stores, daily: report.daily, evidence: [{ kind: "stock", at: "2026-12-01 00:00:00", rawStore: "legal-key-a", store: "address:a", variant: "variant-a", quantity: "5", price: null, amount: null, source: null, priceAt: null, document: null, line: null }] };
detail.evidence.push({ kind: "sale", at: "2026-11-01 12:00:00", rawStore: "legal-key-a", store: "address:a", variant: "", quantity: "-2", price: "10", amount: "-20", source: "purchase-month", priceAt: "2026-12-02 12:00:00", document: "purchase-document", line: 7, priceKind: "Городской закупочный прайс", priceScope: "city" });
detail.daily = report.daily.map(day => ({ ...day, quantity: known("5") }));

test("full November keeps partial estimates visible, separates unknown units and drills down without recalculation", async t => {
  const browser = await startTurnoverBrowser();
  t.after(() => browser.close());
  const session = await browser.session(t);
  await session.context.route("**/api/reports/turnover/month/item?**", async route => {
    const params = new URL(route.request().url()).searchParams;
    assert.equal(params.get("generation"), "test-3864"); assert.equal(params.get("sku"), sku);
    return route.fulfill({ json: detail });
  });
  await session.goto();
  const page = session.page;
  await page.locator('.turnover-form input[type="date"]').nth(0).fill(report.from);
  await page.locator('.turnover-form input[type="date"]').nth(1).fill("2026-11-30");
  await page.getByRole("button", { name: "Загрузить отчёт", exact: true }).click();
  const request = await session.previews.at(0);
  const params = new URL(request.request().url()).searchParams;
  assert.equal(params.get("from"), report.from); assert.equal(params.get("to"), report.to);
  await request.fulfill({ json: report });
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Полный период · есть неподтверждённые данные", { exact: false }).waitFor();
  const summary = dialog.locator('.turnover-month-summary');
  assert.equal(await summary.locator('tr').first().locator('td > span').textContent(), "—");
  assert.match(await summary.locator('tr').nth(1).textContent() ?? "", /25,5.*Неполная сумма.*расчётную оценку/);
  assert.match(await summary.textContent() ?? "", /236,75/);
  await dialog.getByRole('button', { name: 'Единицы', exact: true }).click();
  assert.deepEqual(await dialog.locator('.turnover-month-table tbody tr td').allTextContents(), ['0','5','5','0','0','5']);
  await dialog.getByRole('button', { name: 'По дням', exact: true }).click();
  assert.equal(await dialog.locator('.turnover-month-table tbody tr').count(), 30);
  assert.match(await dialog.locator('.turnover-month-table tbody tr').last().textContent() ?? '', /30\.11.*2026-12-01/);
  await dialog.getByRole('button', { name: 'SKU', exact: true }).click();
  await dialog.getByRole('searchbox', { name: 'Поиск SKU / товара' }).fill('неизвестной');
  assert.match(await summary.textContent() ?? '', /Неполная сумма/);
  await dialog.locator('.turnover-month-table button').click();
  await dialog.locator('.turnover-month-detail h3').waitFor();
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
  await workbook.fulfill({ body: 'transport fixture', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename=\"month.xlsx\"' } });
  await page.getByRole('button', { name: 'Открыть отчёт', exact: true }).click();
  assert.equal(session.previews.count, 1);
  assert.equal(await dialog.getByRole('searchbox', { name: 'Поиск SKU / товара' }).inputValue(), 'неизвестной');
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
  await request.fulfill({ json: { ...report, status: "complete", metrics: { ...metrics,
    opening: { ...known("5"), estimated: 1 }, closing: known("5"), average: known("5"), netCost: known("5") } } });
  await page.getByRole("button", { name: "Открыть отчёт", exact: true }).click();
  assert.match(await page.locator(".turnover-month-status").textContent() ?? "", /Полный · содержит расчётную оценку/);
});
