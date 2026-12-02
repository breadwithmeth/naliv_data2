import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { createTurnoverMonthReader } from "../src/services/turnover-month.js";
import type { MonthSource, MonthFacts, MonthPrice, MonthCard } from "../src/services/turnover-month-domain.js";

const from = "2026-11-01", to = "2026-12-01";
const sku = "11111111-1111-1111-1111-111111111111", other = "22222222-2222-2222-2222-222222222222";
const query = { from, to, storeScope: "retail" as const, mode: "quantity" as const, profile: "sample" as const, groupBy: "sku" as const, sort: "name" as const };
const snapshots = Array.from({ length: 31 }, (_, i) => i === 30 ? to : `2026-11-${String(i + 1).padStart(2, "0")}`);
const card = (key = sku, unitKey: string | null = "kg"): MonthCard => ({ key, name: key === sku ? "Товар" : "Другой", article: "A", group: "Группа", unit: unitKey === "kg" ? "кг" : unitKey, unitKey });
const price = (changes: Partial<MonthPrice> = {}): MonthPrice => ({ sku, variant: "", store: "a", priority: 0, at: "2026-10-01 00:00:00", price: "10", source: "accounting-register", document: "accounting", line: 1, ...changes });
function fixture(facts: Partial<MonthFacts> = {}, cards = [card()]) {
  const batch: MonthFacts = { stock: [], sales: [], purchases: [], prices: [], recounts: [], ...facts };
  const source: MonthSource = {
    generation: "db:1", cards, stores: [
      { key: "a", name: "г.Город ул. Первая", physical: "point", label: "г.Город ул. Первая", city: "г.Город", priceKind: "p" },
      { key: "b", name: "г.Город ул. Вторая", physical: "near", label: "г.Город ул. Вторая", city: "г.Город", priceKind: "q" },
      { key: "c", name: "г.Другой ул. Третья", physical: "far", label: "г.Другой ул. Третья", city: "г.Другой", priceKind: "r" }
    ], kinds: ["p", "q", "r"].map(key => ({ key, name: key, procurement: true, currency: "KZT" })), snapshots,
    coverage: { retailDays: 30, chequeDays: 30, receiptDays: 30, balanceDates: 31, outOfMonthShifts: 0, outOfMonthCheques: 0 },
    async *batches(selected) {
      yield { stock: batch.stock.filter(r => !selected || r.sku === selected), sales: batch.sales.filter(r => !selected || r.sku === selected),
        purchases: batch.purchases.filter(r => !selected || r.sku === selected), prices: batch.prices.filter(r => !selected || r.sku === selected), recounts: batch.recounts.filter(r => !selected || r.sku === selected) };
    }
  };
  const reader = createTurnoverMonthReader({ read: async consume => consume(source) });
  return { source, reader };
}
const stock = (quantity: string | null, at = "2026-11-01 00:00:00", key = sku, store = "a") => ({ at, store, sku: key, variant: "", quantity });
const sale = (saleQty: string | null, returnQty = "0", changes = {}) => ({ at: "2026-11-02 12:00:00", store: "a", sku, variant: "", saleQty, returnQty, gross: "30", refund: "0", ...changes });
const monthly = (kind = "p", changes: Partial<MonthPrice> = {}) => price({ source: "purchase-month", priority: null, store: null, kind, at: "2026-12-02 12:00:00", document: `price-${kind}`, package: "", currency: null, ...changes });

test("November calculates exact raw decimals, signed returns and net-zero without requiring prices", async () => {
  const f = fixture({ stock: [stock("1.25")], sales: [sale("0.3", "0.1", { gross: "0.03", refund: "0.01" }), sale("2", "2", { at: "2026-11-03 12:00:00", gross: "20", refund: "20" })], prices: [price({ price: "0.1" })] });
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.opening.value, "0.125");
  assert.equal(report.metrics.netRevenue.value, "0.02");
  assert.equal(report.metrics.netCost.value, "0.02");
  assert.equal(report.metrics.quantity?.saleQty.value, "2.3");
  assert.equal(report.metrics.quantity?.returnQty.value, "2.1");
  f.source.generation = "db:2";
  await assert.rejects(f.reader.item({ from, to, generation: report.generation, sku }), /поколен/i);
  await assert.rejects(f.reader.workbook(query, false, report.generation), /поколен/i);
  const noPrice = fixture({ sales: [sale("2", "2")] });
  assert.equal((await noPrice.reader.summary(query))!.metrics.netCost.value, "0");
});

test("stock average uses positive daily network sums and endpoint half-weights, excluding opening", async () => {
  const f = fixture({ stock: [stock("100"), stock("2", "2026-11-02 00:00:00"), stock("-1", "2026-11-02 00:00:00", sku, "b"), stock("3", "2026-11-03 00:00:00"), stock("-8", "2026-11-04 00:00:00"), stock("5", "2026-12-01 00:00:00")], prices: [price(), price({ store: "b" })] });
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.opening.value, "1000");
  assert.equal(report.metrics.average.value, "30");
  assert.equal(report.metrics.closing.value, "50");
  assert.equal(report.daily[29]!.stockDate, to);
  assert.equal(report.metrics.quantity?.average.value, "3");
});

test("missing quantities, missing prices and missing revenue remain separate unknown full totals", async () => {
  const f = fixture({ stock: [stock("2"), stock(null, "2026-11-02 00:00:00")], sales: [sale(null, "0", { gross: null }), sale("-2", "0", { at: "2026-11-03 00:00:00", gross: "-20" })] });
  const report = (await f.reader.summary(query))!;
  assert.equal(report.status, "partial");
  assert.deepEqual(report.metrics.opening, { value: null, known: "0", missing: 1, estimated: 0 });
  assert.equal(report.metrics.average.known, null);
  assert.equal(report.metrics.quantity?.opening.value, "2");
  assert.equal(report.metrics.quantity?.closing.value, "0");
  assert.equal(report.metrics.quantity?.saleQty.missing, 1);
  assert.equal(report.metrics.netRevenue.value, null);
  assert.equal(report.metrics.netRevenue.known, "-20");
  assert.equal(report.metrics.netRevenue.missing, 2);
  assert.equal(report.metrics.quantity?.returnQty.missing, 1);
});

test("unit identity prevents mixing different and unknown units without losing money or purchases", async () => {
  const f = fixture({ stock: [stock("1"), stock("2", "2026-11-01 00:00:00", other)], purchases: [{ at: "2026-11-02 00:00:00", store: "a", sku: other, quantity: "1.5", amount: "42.25" }], prices: [price(), price({ sku: other })] }, [card(), card(other, null)]);
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.quantity, null);
  assert.equal(report.metrics.opening.value, "30");
  assert.equal(report.metrics.purchases.value, "42.25");
  assert.equal(report.units.find(r => r.key === `unknown:${other}`)!.metrics.quantity, null);
  assert.equal(report.skus.find(r => r.key === other)!.metrics.quantity, null);
});

test("confirmed accounting uses raw store and exact variant before legal-store grouping", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly(), price({ store: "b", price: "100" }), price({ variant: "different", price: "200" }), price({ priority: 2, store: null, source: "accounting-document", price: "7" })] });
  f.source.stores[1]!.physical = "point";
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.opening.value, "14");
  const item = await f.reader.item({ from, to, generation: report.generation, sku });
  assert.equal(item.evidence[0]!.source, "accounting-document");
  assert.equal(item.evidence[0]!.rawStore, "a");
  assert.equal(item.evidence[0]!.store, "point");
});

test("accounting timestamp boundaries and invalid newer accounting do not reuse older accounting", async () => {
  const f = fixture({ stock: [stock("1")], sales: [sale("1", "0", { at: "2026-11-01 00:00:00" })], prices: [price(), price({ at: "2026-11-01 00:00:00", price: "0" }), monthly("p", { price: "3" })] });
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.opening.value, "10");
  assert.equal(report.metrics.netCost.value, "3");
  assert.equal(report.metrics.netCost.estimated, 1);
});

test("monthly procurement keeps actual December date/document and prefers assigned original point", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly("p", { price: "4", at: "2026-10-01 00:00:00", line: 7 }), monthly("q", { price: "5" }), monthly("r", { price: "6" })] });
  const report = (await f.reader.summary(query))!;
  const item = await f.reader.item({ from, to, generation: report.generation, sku });
  assert.equal(report.metrics.opening.value, "8");
  assert.equal(item.evidence[0]!.priceScope, "store");
  assert.equal(item.evidence[0]!.line, 7);
  f.source.stores[0]!.priceKind = null;
  const city = (await f.reader.summary(query))!;
  const detail = await f.reader.item({ from, to, generation: city.generation, sku });
  assert.equal(detail.evidence[0]!.priceScope, "city");
  assert.equal(detail.evidence[0]!.priceAt, "2026-12-02 12:00:00");
  assert.equal(detail.evidence[0]!.document, "price-q");
  assert.match(city.method, /02\.12\.2026/);
});

test("monthly selection excludes unassigned/sale kinds, unknown packaging/currency and cutoff", async () => {
  for (const changes of [{ kind: "unassigned" }, { package: "box" }, { package: null }, { currency: "USD" }, { price: "0" }, { price: "NaN" }, { at: "2026-12-03 00:00:00" }, { variant: "other" }]) {
    const f = fixture({ stock: [stock("1")], prices: [monthly("p", changes)] });
    assert.equal((await f.reader.summary(query))!.metrics.opening.value, null, JSON.stringify(changes));
  }
  const f = fixture({ stock: [stock("1")], prices: [monthly()] });
  f.source.kinds[0]!.procurement = false;
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
  f.source.kinds[0]!.procurement = true; f.source.kinds[0]!.currency = null;
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
});

test("latest invalid and same-timestamp conflicting prices cannot resurrect an older monthly point", async () => {
  for (const newer of [monthly("p", { price: "0" }), monthly("p", { price: "20" })]) {
    const f = fixture({ stock: [stock("1")], prices: [monthly("p", { at: newer.price === "0" ? "2026-11-01 00:00:00" : newer.at }), newer] });
    assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
  }
  const f = fixture({ stock: [stock("1")], prices: [monthly("q", { price: "20" }), monthly("r", { price: "30" })] });
  f.source.stores[0]!.city = null; f.source.stores[0]!.priceKind = null;
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
});

test("price-only SKUs never create population and incomplete snapshots fail closed", async () => {
  const f = fixture({ stock: [stock("0")], prices: [monthly("p", { sku: other })] }, [card(), card(other)]);
  assert.deepEqual((await f.reader.summary(query))!.skus.map(r => r.key), [sku]);
  f.source.snapshots = snapshots.slice(1);
  await assert.rejects(f.reader.summary(query), /сним|полн/i);
});

test("recount estimates require explicit base-unit price and both reconciled quantity/amount pairs", async () => {
  const recount = { ...price({ priority: null, source: "recount", price: "4" }), package: "", quantities: ["2", "3"] as [string | null, string | null], amounts: ["8", "12"] as [string | null, string | null] };
  const f = fixture({ stock: [stock("2")], recounts: [recount] });
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, "8");
  recount.amounts[1] = "12.01";
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
  recount.amounts[1] = "12"; recount.package = "box";
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
});

test("non-month filters retain ordinary report paths without reading the month source", async () => {
  const reader = createTurnoverMonthReader({ read: async () => { throw Error("must not read"); } });
  for (const changed of [{ to: "2026-11-30" }, { store: ["a"] }, { profile: "summary" as const }, { search: "Товар" }, { mode: "money" as const }]) {
    assert.equal(await reader.summary({ ...query, ...changed }), null);
    assert.equal(await reader.workbook({ ...query, ...changed }), null);
  }
  assert.equal(await reader.summary(query, true), null);
});

test("Excel retains quantity, missing-data and procurement provenance sheets with exact generation", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly()] });
  const report = (await f.reader.summary(query))!;
  const payload = (await f.reader.workbook(query, false, report.generation))!;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(payload as unknown as Parameters<typeof book.xlsx.load>[0]);
  assert.equal(book.getWorksheet("Методика")!.getCell("B5").text, report.generation);
  assert.equal(book.getWorksheet("Единицы")!.getCell("B2").value, 2);
  assert.equal(book.getWorksheet("Расчётные цены")!.getCell("H2").text, "2026-12-02 12:00:00");
  assert.equal(book.getWorksheet("Расчётные цены")!.getCell("J2").text, "store");
  assert.equal(book.getWorksheet("Расчётные цены")!.getCell("K2").text, "price-p");
});

test("unknown characteristic cannot borrow a base-variant cost, but signed numeric zero needs none", async () => {
  const f = fixture({ stock: [{ ...stock("2"), variant: null }], sales: [sale("0.000", "0.00")], prices: [price(), monthly()] });
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.opening.value, null);
  assert.equal(report.metrics.netCost.value, "0");
  const item = await f.reader.item({ from, to, generation: report.generation, sku });
  assert.equal(item.evidence[0]!.price, null);
  assert.equal(item.evidence[1]!.quantity, "0");
});

test("a local historical recount cannot override a monthly procurement estimate", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly("p", { price: "3" })], recounts: [{
    ...price({ priority: null, source: "recount", price: "4" }), package: "", quantities: ["2", "3"], amounts: ["8", "12"]
  }] });
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, "6");
});

test("accounting register outranks a newer document and equal-time accounting follows line/recorder precedence", async () => {
  const f = fixture({ stock: [stock("2")], prices: [
    price({ priority: 1, source: "accounting-document", at: "2026-10-31 00:00:00", price: "99" }),
    price({ price: "7", line: 1 }), price({ price: "8", line: 2, document: "a" }),
    price({ price: "9", line: 2, document: "b" })
  ] });
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, "18");
});

test("same labels do not merge different unit references and negative-only net cost has no ratio", async () => {
  const second = card(other, "different"); second.unit = "кг";
  const f = fixture({ stock: [stock("1"), stock("1", "2026-11-01 00:00:00", other)], sales: [sale("0", "2", { gross: "0", refund: "20" })], prices: [price(), price({ sku: other })] }, [card(), second]);
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.quantity, null);
  assert.equal(report.units.length, 2);
  assert.equal(report.metrics.netCost.value, "-20");
  assert.equal(report.metrics.coefficient, null);
  assert.equal(report.metrics.turnoverDays, null);
});

test("SKU detail cannot be fetched for a price-only SKU in the current generation", async () => {
  const f = fixture({ stock: [stock("0")], prices: [monthly("p", { sku: other })] }, [card(), card(other)]);
  const report = (await f.reader.summary(query))!;
  await assert.rejects(f.reader.item({ from, to, generation: report.generation, sku: other }), /товар/i);
});

test("latest original-key invalid recount blocks an older historical price without inferring price from amounts", async () => {
  const f = fixture({ stock: [stock("2")], recounts: [
    { ...price({ priority: null, source: "recount", price: "4" }), package: "", quantities: ["2", "3"], amounts: ["8", "12"] },
    { ...price({ priority: null, source: "recount", price: null, at: "2026-10-31 12:00:00" }), package: "", quantities: ["2", "3"], amounts: ["8", "12"] }
  ] });
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
});

test("known non-base procurement packages do not veto a valid historical base-unit price", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly("p", { at: "2026-10-01 00:00:00", price: "4" }), monthly("p", { at: "2026-10-31 00:00:00", package: "box", price: "40" })] });
  const report = (await f.reader.summary(query))!;
  assert.equal(report.metrics.opening.value, "8");
  const item = await f.reader.item({ from, to, generation: report.generation, sku });
  assert.equal(item.evidence[0]!.source, "purchase-list");
});

test("explicit retained header currency cannot be overwritten by the confirmed KZT default", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly("p", { currencyEvidence: ["KZT", "USD"] })] });
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, null);
});

test("Excel coalesces small source batches without losing missing-price or procurement evidence", async () => {
  for (const priced of [false, true]) {
    const f = fixture({}, [card(), card(other)]);
    f.source.batches = async function* () {
      yield { stock: [stock("2")], sales: [], purchases: [], prices: priced ? [monthly()] : [], recounts: [] };
      yield { stock: [stock("3", "2026-11-01 00:00:00", other)], sales: [], purchases: [], prices: priced ? [monthly("p", { sku: other })] : [], recounts: [] };
    };
    const report = (await f.reader.summary(query))!;
    const payload = (await f.reader.workbook(query, false, report.generation))!;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(payload as unknown as Parameters<typeof book.xlsx.load>[0]);
    const evidence: unknown[][] = [];
    book.getWorksheet(priced ? "Расчётные цены" : "Цена недоступна")!
      .eachRow((row, index) => { if (index > 1) evidence.push([row.getCell(1).value, row.getCell(priced ? 7 : 8).value]); });
    assert.deepEqual(evidence, [[sku, priced ? 10 : 2], [other, priced ? 10 : 3]]);
    assert.equal(book.getWorksheet("Сеть")!.getCell("B2").value, priced ? 50 : null);
  }
});

test("a known packaged recount does not mask an earlier historical base-unit price", async () => {
  const f = fixture({ stock: [stock("2")], prices: [monthly("p", { at: "2026-10-01 00:00:00", price: "4" }), monthly("p", { price: "0" })],
    recounts: [{ ...price({ source: "recount", priority: null, at: "2026-10-31 00:00:00", price: "40" }), package: "box", quantities: ["2", "3"], amounts: ["80", "120"] }] });
  assert.equal((await f.reader.summary(query))!.metrics.opening.value, "8");
});
