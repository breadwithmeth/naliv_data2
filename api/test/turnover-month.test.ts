import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createTurnoverMonthReader } from "../src/services/turnover-month.js";
import type { TurnoverMonthReport } from "../src/services/turnover-month-types.js";
import ExcelJS from "exceljs";

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const from = "2026-11-01", to = "2026-12-01", generation = "generation:3864";
const query = { from, to, storeScope: "retail" as const, mode: "quantity" as const, profile: "sample" as const, groupBy: "sku" as const, sort: "name" as const };
const money = { value: "100.25", known: "100.25", missing: 0, estimated: 0 };
const metrics = { opening: money, closing: money, average: money, grossRevenue: money, refundRevenue: money, netRevenue: money, netCost: money, purchases: money, coefficient: "1", turnoverDays: "30", quantity: null };
const coverage = { retailDays: 30, chequeDays: 30, receiptDays: 30, balanceDates: 31, outOfMonthShifts: 26, outOfMonthCheques: 365 };
const report: TurnoverMonthReport = {
  kind: "month-close", from, to, openingDate: from, closingDate: to, generation, currency: "KZT", status: "complete", metrics, coverage,
  method: "test formula", warnings: [], stores: [{ key: "store", label: "Store", metrics }], units: [], skus: [],
  daily: Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i+1).padStart(2,"0")}`, stockDate: i === 29 ? to : `2026-11-${String(i+2).padStart(2,"0")}`, quantity: null, closing: money, grossRevenue: money, refundRevenue: money, netRevenue: money, netCost: money, purchases: money }))
};

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "turnover-month-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const json = JSON.stringify(report);
  await writeFile(path.join(dir, "report.json"), json);
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Сеть").getCell("B1").value = 100.25;
  const method = book.addWorksheet("Методика");
  method.getCell("B3").value = from; method.getCell("B4").value = to; method.getCell("B5").value = generation;
  const workbook = Buffer.from(await book.xlsx.writeBuffer());
  await writeFile(path.join(dir, "turnover.xlsx"), workbook);
  const manifest = { version: 1, from, to, generation, currency: "KZT", coverage: { ...coverage },
    summary: { name: "report.json", sha256: sha(json) }, workbook: { name: "turnover.xlsx", sha256: sha(workbook) }, items: {} as Record<string, { name: string; sha256: string }> };
  const save = async () => { const raw = JSON.stringify(manifest); await writeFile(path.join(dir, "manifest.json"), raw); return sha(raw); };
  let binding: string | null = generation;
  const make = async () => createTurnoverMonthReader({ directory: dir, manifestSha256: await save(), generation: async () => binding });
  return { dir, manifest, make, save, setBinding: (next: string | null) => { binding = next; } };
}

test("unfiltered November reads verified private bytes; filtered and other periods are never replaced", async t => {
  const f = await fixture(t), reader = await f.make();
  assert.equal((await reader.summary(query))?.metrics.netRevenue.value, "100.25");
  const workbook = await reader.workbook(query, false, (await reader.summary(query))!.generation);
  assert.ok(workbook);
  const decoded = new ExcelJS.Workbook(); await decoded.xlsx.load(workbook);
  assert.equal(decoded.getWorksheet("Сеть")?.getCell("B1").value, 100.25);
  for (const change of [{ to: "2026-11-30" }, { from: "2026-11-02" }, { search: "item" }, { store: ["store"] }, { category: ["category"] }, { mode: "money" as const }, { storeScope: "all" as const }, { excludeZero: true }, { includeIncomplete: true }, { risk: "overstock" as const }, { comparisonTo: from }]) {
    assert.equal(await reader.summary({ ...query, ...change }), null);
    assert.equal(await reader.workbook({ ...query, ...change }), null);
  }
  assert.equal(await reader.summary(query, true), null);
});

test("changed generation, changed bytes, and incomplete coverage fail closed", async t => {
  const f = await fixture(t), reader = await f.make();
  f.setBinding("generation:3865"); await assert.rejects(reader.summary(query), /поколение|подготовлен/i);
  f.setBinding(generation);
  await writeFile(path.join(f.dir, "report.json"), JSON.stringify({ ...report, metrics: { ...metrics, netRevenue: { ...money, value: "0" } } }));
  await assert.rejects(reader.summary(query), /подготовлен/i);
  await writeFile(path.join(f.dir, "report.json"), JSON.stringify(report));
  await writeFile(path.join(f.dir, "turnover.xlsx"), "forged-workbook");
  await assert.rejects(reader.workbook(query), /подготовлен/i);
  f.manifest.coverage.chequeDays = 29;
  await assert.rejects((await f.make()).summary(query), /подготовлен/i);
});

test("pinned manifest also validates period, format and summary completeness", async t => {
  const f = await fixture(t);
  f.manifest.to = "2026-11-30"; await assert.rejects((await f.make()).summary(query), /подготовлен/i);
  f.manifest.to = to; f.manifest.version = 2; await assert.rejects((await f.make()).summary(query), /подготовлен/i);
  f.manifest.version = 1;
  const raw = JSON.stringify({ ...report, metrics: { ...metrics, closing: { value: null, known: "25", missing: 1, estimated: 0 } } });
  await writeFile(path.join(f.dir, "report.json"), raw); f.manifest.summary.sha256 = sha(raw);
  await assert.rejects((await f.make()).summary(query), /подготовлен/i);
});

test("no path accepts a non-pinned manifest or escapes the private directory", async t => {
  const f = await fixture(t), reader = createTurnoverMonthReader({ directory: f.dir, manifestSha256: "0".repeat(64), generation: async () => generation });
  await f.save(); await assert.rejects(reader.summary(query), /подготовлен/i);
  const raw = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")); raw.summary.name = "../report.json";
  await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify(raw));
  await assert.rejects(createTurnoverMonthReader({ directory: f.dir, manifestSha256: sha(JSON.stringify(raw)), generation: async () => generation }).summary(query), /подготовлен/i);
  await assert.rejects(reader.item({ from, to, generation, sku: "../../secret" }), /SKU|подготовлен/i);
});

test("SKU detail preserves unavailable prices and cannot switch item or generation", async t => {
  const f = await fixture(t);
  const sku = "00000000-0000-0000-0000-000000000001";
  const name = `items/${sha(sku)}.json`;
  await mkdir(path.join(f.dir, "items"));
  const detail = { kind: "month-item", from, to, generation, sku, name: "Product", group: null, article: null, unit: null,
    metrics, stores: report.stores, daily: report.daily, evidence: [{ kind: "stock", at: "2026-12-01 00:00:00", rawStore: "legal-store-a",
      store: "physical-store", variant: "variant-a", quantity: "5", amount: null, price: null, source: null, priceAt: null, document: null, line: null },
      { kind: "sale", at: "2026-11-01 12:00:00", rawStore: "legal-store-a", store: "physical-store", variant: "", quantity: "-2", amount: "-20", price: "10", source: "purchase-month", priceAt: "2026-12-02 12:00:00", document: "purchase-document", line: 7, priceKind: "City purchase", priceScope: "city" }] };
  const raw = JSON.stringify(detail);
  await writeFile(path.join(f.dir, name), raw);
  f.manifest.items[sku] = { name, sha256: sha(raw) };
  const reader = await f.make();
  const preview = (await reader.summary(query))!;
  const result = await reader.item({ from, to, generation: preview.generation, sku });
  assert.equal(result.evidence[0]?.price, null);
  assert.equal(result.evidence[0]?.quantity, "5");
  assert.equal(result.evidence[0]?.variant, "variant-a");
  assert.equal(result.evidence[1]?.priceKind, "City purchase");
  assert.equal(result.evidence[1]?.priceScope, "city");
  assert.equal(result.evidence[1]?.priceAt, "2026-12-02 12:00:00");
  assert.equal(result.evidence[1]?.amount, "-20");
  assert.equal(result.generation, preview.generation);
  const changed = JSON.stringify({ ...report, method: "Revalued with the same database generation" });
  await writeFile(path.join(f.dir, "report.json"), changed);
  f.manifest.summary.sha256 = sha(changed);
  const replacement = await f.make();
  assert.notEqual((await replacement.summary(query))!.generation, preview.generation);
  await assert.rejects(replacement.item({ from, to, generation: preview.generation, sku }), /подготовлен/i);
  await assert.rejects(replacement.workbook(query, false, preview.generation), /подготовлен/i);
  await assert.rejects(reader.item({ from, to, generation: "other", sku }), /подготовлен/i);
  await assert.rejects(reader.item({ from, to, generation, sku: "00000000-0000-0000-0000-000000000002" }), /подготовлен/i);
});

test("store breakdown is not replaced by the network bundle", async t => {
  const f = await fixture(t), reader = await f.make();
  assert.equal(await reader.summary({ ...query, profile: "summary" }), null);
});

test("workbook cannot advance from the displayed preview generation", async t => {
  const f = await fixture(t), reader = await f.make();
  await assert.rejects(reader.workbook(query, false, "old-generation"), /подготовлен/i);
});

test("correctly pinned non-XLSX bytes are not a successful Excel download", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.dir, "turnover.xlsx"), "not-an-xlsx");
  f.manifest.workbook.sha256 = sha("not-an-xlsx");
  const reader = await f.make();
  await assert.rejects(reader.workbook(query), /подготовлен/i);
});
