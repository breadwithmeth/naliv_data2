import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import ExcelJS from "exceljs";
import { ReportUnavailableError } from "../lib/http.js";
import type { TurnoverRequest } from "./turnover-types.js";
import type { TurnoverMonthItem, TurnoverMonthReport } from "./turnover-month-types.js";

const from = "2026-11-01", to = "2026-12-01";
const decimal = z.string().max(120).regex(/^-?\d+(?:\.\d+)?(?:E[+-]?\d+)?$/i).refine(value => Number.isFinite(Number(value)));
const nullableDecimal = decimal.nullable();
const amount = z.object({ value: nullableDecimal, known: nullableDecimal, missing: z.number().int().nonnegative(), estimated: z.number().int().nonnegative() })
  .refine(value => value.missing ? value.value === null : value.value !== null && value.known === value.value);
const quantity = z.object({ opening: amount, closing: amount, average: amount, saleQty: amount, returnQty: amount, purchaseQty: amount });
const metrics = z.object({ opening: amount, closing: amount, average: amount, grossRevenue: amount, refundRevenue: amount,
  netRevenue: amount, netCost: amount, purchases: amount, coefficient: nullableDecimal, turnoverDays: nullableDecimal, quantity: quantity.nullable() });
const row = z.object({ key: z.string().min(1).max(256), label: z.string().min(1), unit: z.string().nullable().optional(), group: z.string().nullable().optional(), metrics });
const day = z.object({ date: z.string(), stockDate: z.string(), closing: amount, quantity: amount.nullable(), grossRevenue: amount,
  refundRevenue: amount, netRevenue: amount, netCost: amount, purchases: amount });
const coverage = z.object({ retailDays: z.literal(30), chequeDays: z.literal(30), receiptDays: z.literal(30), balanceDates: z.literal(31),
  outOfMonthShifts: z.number().int().nonnegative(), outOfMonthCheques: z.number().int().nonnegative() });
const period = { from: z.literal(from), to: z.literal(to), generation: z.string().min(1) };
const summarySchema: z.ZodType<TurnoverMonthReport> = z.object({ ...period, kind: z.literal("month-close"), openingDate: z.literal(from), closingDate: z.literal(to),
  currency: z.literal("KZT"), status: z.enum(["complete", "partial"]), metrics, coverage, method: z.string().min(1), warnings: z.array(z.string()),
  stores: z.array(row).min(1), units: z.array(row), skus: z.array(row), daily: z.array(day).length(30) });
const itemSchema: z.ZodType<TurnoverMonthItem> = z.object({ ...period, kind: z.literal("month-item"), sku: z.string().min(1), name: z.string(),
  group: z.string().nullable(), article: z.string().nullable(), unit: z.string().nullable(), metrics, stores: z.array(row), daily: z.array(day).length(30),
  evidence: z.array(z.object({ kind: z.enum(["stock", "sale"]), at: z.string(), rawStore: z.string(), store: z.string(), variant: z.string().nullable(),
    quantity: nullableDecimal, amount: nullableDecimal, price: nullableDecimal, source: z.string().nullable(), priceAt: z.string().nullable(), document: z.string().nullable(), line: z.number().int().nullable(),
    priceKind: z.string().nullable().optional(), priceScope: z.enum(["store", "city", "network"]).nullable().optional() })) });
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const file = z.object({ name: z.string(), sha256: hash });
const manifestSchema = z.object({ ...period, version: z.literal(1), currency: z.literal("KZT"), coverage,
  summary: file.extend({ name: z.literal("report.json") }), workbook: file.extend({ name: z.literal("turnover.xlsx") }),
  items: z.record(file.extend({ name: z.string().regex(/^items\/[a-f0-9]{64}\.json$/) })) });
export const turnoverMonthItemQuery = z.object({ from: z.literal(from), to: z.literal(to), generation: z.string().min(1).max(1000),
  sku: z.union([z.string().uuid(), z.literal("__unknown__")]) }).strict();

function eligible(query: TurnoverRequest, customNorms: boolean) {
  return !customNorms && query.from === from && query.to === to && !query.comparisonFrom && !query.comparisonTo
    && (!query.store?.length) && (!query.category?.length) && !query.warehouse && !query.brand && !query.sku && !query.search && !query.auditGroup
    && (query.storeScope ?? "retail") === "retail" && !query.excludeZero && !query.includeIncomplete
    && (query.mode ?? "quantity") === "quantity" && (query.groupBy ?? "sku") === "sku" && query.sort === "name"
    && query.profile === "sample" && (query.risk ?? "all") === "all" && (query.horizon ?? 14) === 14;
}

/** Immutable private files are accepted only for the exact full-month selection. */
export function createTurnoverMonthReader(options: { directory?: string; manifestSha256?: string; generation: () => Promise<string | null> }) {
  const unavailable = () => new ReportUnavailableError("Подготовленный ноябрьский отчёт недоступен: проверьте период, поколение и контрольные суммы.");
  const deliveryGeneration = (generation: string) => `${generation}@${options.manifestSha256}`;
  const inside = (root: string, file: string) => { const relative = path.relative(root, file); return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); };
  async function bytes(root: string, name: string, expected: string) {
    const address = await realpath(path.join(root, name));
    const attributes = await stat(address);
    if (!inside(root, address) || !attributes.isFile() || attributes.size > 32*1024*1024) throw unavailable();
    const data = await readFile(address);
    if (createHash("sha256").update(data).digest("hex") !== expected) throw unavailable();
    return data;
  }
  async function open() {
    if (!options.directory || !hash.safeParse(options.manifestSha256).success) throw unavailable();
    const root = await realpath(options.directory);
    if (inside(await realpath(process.cwd()), root)) throw unavailable();
    const data = await bytes(root, "manifest.json", options.manifestSha256!);
    const manifest = manifestSchema.parse(JSON.parse(data.toString("utf8")));
    if (await options.generation() !== manifest.generation) throw unavailable();
    return { root, manifest };
  }
  function checkDates(days: TurnoverMonthReport["daily"]) {
    for (let i=0; i<30; i++) {
      const date = `2026-11-${String(i+1).padStart(2,"0")}`, closing = i === 29 ? to : `2026-11-${String(i+2).padStart(2,"0")}`;
      if (days[i]?.date !== date || days[i]?.stockDate !== closing) throw unavailable();
    }
  }
  return {
    async summary(query: TurnoverRequest, customNorms = false): Promise<TurnoverMonthReport | null> {
      if (!eligible(query, customNorms) || (!options.directory && !options.manifestSha256)) return null;
      try {
        const { root, manifest } = await open();
        const report = summarySchema.parse(JSON.parse((await bytes(root, manifest.summary.name, manifest.summary.sha256)).toString("utf8")));
        if (report.generation !== manifest.generation || JSON.stringify(report.coverage) !== JSON.stringify(manifest.coverage)) throw unavailable();
        checkDates(report.daily);
        const complete = [report.metrics, ...report.stores.map(r=>r.metrics), ...report.units.map(r=>r.metrics), ...report.skus.map(r=>r.metrics)]
          .every(m => [m.opening,m.closing,m.average,m.netCost,m.netRevenue,m.purchases].every(a => a.value !== null));
        if (report.status === "complete" && !complete) throw unavailable();
        return { ...report, generation: deliveryGeneration(manifest.generation) };
      } catch { throw unavailable(); }
    },
    async workbook(query: TurnoverRequest, customNorms = false, expectedGeneration?: string): Promise<Buffer | null> {
      if (!eligible(query, customNorms) || (!options.directory && !options.manifestSha256)) {
        if (expectedGeneration) throw unavailable();
        return null;
      }
      try {
        const { root, manifest } = await open();
        if (expectedGeneration && expectedGeneration !== deliveryGeneration(manifest.generation)) throw unavailable();
        const payload = await bytes(root, manifest.workbook.name, manifest.workbook.sha256);
        const book = new ExcelJS.Workbook();
        // ExcelJS 4.4's Buffer declaration differs from Node's; its loader accepts Node buffers without copying.
        await book.xlsx.load(payload as unknown as Parameters<typeof book.xlsx.load>[0]);
        const method = book.getWorksheet("Методика");
        if (method?.getCell("B3").text !== from || method.getCell("B4").text !== to || method.getCell("B5").text !== manifest.generation) throw unavailable();
        return payload;
      } catch { throw unavailable(); }
    },
    async item(query: z.input<typeof turnoverMonthItemQuery>): Promise<TurnoverMonthItem> {
      try {
        const request = turnoverMonthItemQuery.parse(query);
        const { root, manifest } = await open();
        if (request.generation !== deliveryGeneration(manifest.generation)) throw unavailable();
        const entry = manifest.items[request.sku];
        if (!entry) throw unavailable();
        const result = itemSchema.parse(JSON.parse((await bytes(root, entry.name, entry.sha256)).toString("utf8")));
        if (result.sku !== request.sku || result.generation !== manifest.generation) throw unavailable();
        checkDates(result.daily);
        return { ...result, generation: deliveryGeneration(manifest.generation) };
      } catch { throw unavailable(); }
    }
  };
}
