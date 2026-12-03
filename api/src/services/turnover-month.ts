import { createHash } from "node:crypto";
import type { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { z } from "zod";
import ExcelJS from "exceljs";
import { ReportUnavailableError } from "../lib/http.js";
import type { TurnoverRequest } from "./turnover-types.js";
import type { MonthAmount, MonthMetrics, MonthRow, MonthFilters, TurnoverMonthItem, TurnoverMonthReport } from "./turnover-month-types.js";
import { calculateTurnoverMonth, MONTH_FROM as from, MONTH_TO as to, type MonthCalculation, type MonthRead, type MonthEvidenceSink, type MonthEvidenceBatch } from "./turnover-month-domain.js";

// A policy change invalidates a displayed preview even when raw DB rows are unchanged.
const policy = createHash("sha256").update(JSON.stringify({
  version: 3, source: "postgres-raw-verified-filtered-scopes", from, to, cutoff: "2026-12-03",
  currency: "user-confirmed-KZT", procurementKinds: "source-purchase-assignment-only",
  valuation: ["accounting-register", "accounting-local-document", "accounting-generic-document", "monthly-store-city-network", "historical-original-key"],
  packaging: "explicit-base-only", variants: "exact", stock: "31-certified-midnight-snapshots",
  average: "positive-network-closing-first-last-half-weight", precision: 28, returns: "signed", units: "identity-no-conversion"
})).digest("hex");
const filterKey = z.string().trim().min(1).max(256);
const filterKeys = z.array(filterKey).max(1000).default([]).transform(keys => [...new Set(keys)].sort());
const monthFiltersSchema = z.object({
  store: filterKeys, category: filterKeys, storeScope: z.enum(["retail", "all"]).default("retail"),
  excludeZero: z.boolean().default(false), includeIncomplete: z.boolean().default(false), splitByStore: z.boolean().default(false),
  warehouse: filterKey.optional(), brand: filterKey.optional(), sku: filterKey.optional(),
  search: z.string().trim().max(200).optional().transform(value => value?.toLocaleLowerCase("ru") || undefined)
}).strict();
const itemFilters = z.preprocess(value => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}, monthFiltersSchema).default({});
export const turnoverMonthItemQuery = z.object({ from: z.literal(from), to: z.literal(to), generation: z.string().min(1).max(1000),
  sku: z.union([z.string().uuid(), z.literal("__unknown__")]), filters: itemFilters }).strict();
function filtersFor(query: TurnoverRequest): MonthFilters {
  return monthFiltersSchema.parse({
    store: query.store, category: query.category, storeScope: query.storeScope, excludeZero: query.excludeZero,
    includeIncomplete: query.includeIncomplete, splitByStore: query.profile === "summary",
    warehouse: query.warehouse, brand: query.brand, sku: query.sku, search: query.search
  });
}

function eligible(query: TurnoverRequest, customNorms: boolean) {
  return !customNorms && query.from === from && query.to === to && !query.comparisonFrom && !query.comparisonTo
    && !query.auditGroup && (query.groupBy ?? "sku") === "sku"
    && (query.profile === "sample" || query.profile === "summary") && (query.mode ?? "quantity") === "quantity"
    && (query.horizon ?? 14) === 14
    && (query.sort ?? "name") === "name" && (query.risk ?? "all") === "all";
}
function status(value: MonthAmount) {
  return (value.value === null ? value.known === null ? "Полная сумма недоступна" : `Неполная сумма; известно ${value.known}` : "Полная сумма")
    + (value.missing ? `; пропусков данных: ${value.missing}` : "")
    + (value.estimated ? "; содержит расчётную оценку" : "");
}
const moneyColumns = ["opening", "closing", "average", "grossRevenue", "refundRevenue", "netRevenue", "netCost", "purchases"] as const;
const quantityColumns = ["opening", "closing", "average", "saleQty", "returnQty", "purchaseQty"] as const;
const moneyHeaders = ["Показатель", "Начало 01.11, ₸", "Конец 01.12, ₸", "Средний запас, ₸", "Валовая выручка, ₸", "Возвраты и отриц. корректировки, ₸", "Выручка нетто, ₸", "Себестоимость нетто, ₸", "Поступления, ₸", "Дни оборота", "Статус начала", "Статус конца", "Статус среднего", "Статус себестоимости", "Статус валовой выручки", "Статус возвратов", "Статус выручки нетто", "Статус поступлений"];
const quantityHeaders = ["Единица", "Начало 01.11", "Конец 01.12", "Средний запас", "Продажи", "Возвраты", "Поступления"];
function excelDecimal(value: string | null | undefined): Cell {
  if (value == null) return null;
  // Excel numbers retain at most 15 significant digits; exact larger values stay text.
  const significant = value.replace(/[.+-]/g, "").replace(/^0+|0+$/g, "").length;
  const numeric = Number(value);
  return significant <= 15 && Number.isFinite(numeric) && (numeric !== 0 || significant === 0) ? numeric : value;
}
function metricRow(label: string, metrics: MonthMetrics) {
  return [label, ...moneyColumns.map(k => excelDecimal(metrics[k].value)), excelDecimal(metrics.turnoverDays),
    ...(["opening", "closing", "average", "netCost", "grossRevenue", "refundRevenue", "netRevenue", "purchases"] as const).map(k => status(metrics[k]))];
}
function quantityRow(row: MonthRow) {
  return [row.label, ...quantityColumns.map(k => {
    const value = row.metrics.quantity?.[k].value;
    return excelDecimal(value);
  })];
}
type StreamingSheet = ExcelJS.Worksheet & { commit(): void };
type StreamingWorkbook = ExcelJS.stream.xlsx.WorkbookWriter & { zip: EventEmitter & { abort(): void } };
type Cell = string | number | null;
function createMonthWorkbook() {
  const chunks: Buffer[] = [];
  let bytes = 0, failure: Error | null = null;
  const output = new Writable({ write(chunk: Buffer, _encoding, done) { chunks.push(chunk); bytes += chunk.length; done(); } });
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: false }) as StreamingWorkbook;
  book.zip.on("error", (error: Error) => { failure = error; });
  const parts = new Map<string, number>();
  async function finishSheet(sheet: StreamingSheet) {
    if (failure) throw failure;
    const entryName = `xl/worksheets/sheet${sheet.id}.xml`;
    let onEntry!: (entry: { name: string }) => void, onError!: (error: Error) => void;
    // ES2022 has no Promise.withResolvers; use the existing workbook archive gate.
    const processed = new Promise<void>((resolve, reject) => {
      onEntry = entry => { if (entry.name.replace(/^\/+/, "") === entryName) resolve(); };
      onError = reject;
      book.zip.on("entry", onEntry); book.zip.on("error", onError);
    });
    try { sheet.commit(); await processed; }
    finally { book.zip.off("entry", onEntry); book.zip.off("error", onError); }
  }
  async function rows<T>(name: string, headers: string[], values: Iterable<T>, cells: (row: T) => Cell[]) {
    function open() {
      const part = (parts.get(name) ?? 0) + 1;
      parts.set(name, part);
      const sheet = book.addWorksheet(part === 1 ? name : `${name} ${part}`, { views: [{ state: "frozen", ySplit: 1 }] }) as StreamingSheet;
      const header = sheet.addRow(headers); header.font = { bold: true }; header.commit();
      return sheet;
    }
    let sheet = open(), count = 0;
    for (const value of values) {
      if (count === 5000) { await finishSheet(sheet); sheet = open(); count = 0; }
      sheet.addRow(cells(value)).commit(); count++;
    }
    await finishSheet(sheet);
  }
  const missingHeaders = ["SKU", "Товар", "Единица", "Вид", "Время", "Исходный магазин", "Характеристика", "Количество"];
  const monthlyHeaders = ["SKU", "Товар", "Исходный магазин", "Магазин", "Характеристика", "Ед.", "Закупочная цена, ₸", "Фактическая дата цены", "Закупочный прайс", "Уровень подбора", "Документ", "Строка"];
  function buffered<T>(name: string, headers: string[], cells: (row: T) => Cell[]) {
    let pending: T[] = [];
    async function flush() {
      if (pending.length) { await rows(name, headers, pending, cells); pending = []; }
    }
    return {
      async append(values: Iterable<T>) {
        for (const value of values) { pending.push(value); if (pending.length === 5000) await flush(); }
      },
      async finish() { await flush(); if (!parts.has(name)) await rows(name, headers, [], cells); }
    };
  }
  const missing = buffered<MonthEvidenceBatch["missing"][number]>("Цена недоступна", missingHeaders,
    r => [r.sku, r.name, r.unit, r.kind, r.at, r.rawStore, r.variant, excelDecimal(r.quantity)]);
  const monthly = buffered<MonthEvidenceBatch["monthly"][number]>("Расчётные цены", monthlyHeaders,
    r => [r.sku, r.name, r.rawStore, r.storeLabel, r.variant, r.unit, excelDecimal(r.price), r.priceAt, r.priceKind ?? null, r.priceScope ?? null, r.document, r.line]);
  const evidence: MonthEvidenceSink = async batch => {
    await missing.append(batch.missing);
    await monthly.append(batch.monthly);
  };
  return {
    evidence,
    abort() { book.zip.abort(); output.destroy(); },
    async finish(report: TurnoverMonthReport): Promise<Buffer> {
      await missing.finish();
      await monthly.finish();
      await rows("Сеть", moneyHeaders, [report.metrics], m => metricRow("Выбранный отбор", m));
      await rows("Магазины", moneyHeaders, report.stores, r => metricRow(r.label, r.metrics));
      await rows("Единицы", quantityHeaders, report.units, quantityRow);
      await rows("SKU", ["SKU", "Товар", "Группа", "Единица", ...moneyHeaders.slice(1), ...quantityHeaders.slice(1)], report.skus,
        r => [r.key, r.label, r.group ?? null, r.unit ?? null, ...metricRow("", r.metrics).slice(1), ...quantityRow(r).slice(1)]);
      if (report.filters.splitByStore) await rows("SKU по магазинам", ["Магазин", "SKU", "Товар", "Группа", "Единица", ...moneyHeaders.slice(1), ...quantityHeaders.slice(1)], report.storeSkus,
        r => [r.storeLabel, r.sku, r.label, r.group ?? null, r.unit ?? null, ...metricRow("", r.metrics).slice(1), ...quantityRow(r).slice(1)]);
      await rows("Дни", ["Дата движения", "Снимок остатка", "Остаток, ₸", "Выручка брутто, ₸", "Возвраты, ₸", "Выручка нетто, ₸", "Себестоимость нетто, ₸", "Поступления, ₸", "Статус остатка", "Статус себестоимости", "Статус валовой выручки", "Статус возвратов", "Статус выручки нетто", "Статус поступлений"], report.daily,
        d => [d.date, d.stockDate, ...(["closing", "grossRevenue", "refundRevenue", "netRevenue", "netCost", "purchases"] as const).map(k => excelDecimal(d[k].value)),
          ...(["closing", "netCost", "grossRevenue", "refundRevenue", "netRevenue", "purchases"] as const).map(k => status(d[k]))]);
      const method: Cell[][] = [["Период", "01.11.2026–30.11.2026 включительно"], ["Снимок начала", from], ["Снимок конца", to], ["Поколение", report.generation],
        ["Статус", report.status === "complete" ? "Полный" : "Неполная стоимость"], ["Отбор", JSON.stringify(report.filters)], ["Формула", report.method],
        ["Точность Excel", "Значения длиннее 15 значащих цифр сохранены текстом без округления. При неполной сумме известная часть и число пропусков указаны в отдельном статусе."], ...report.warnings.map(w => ["Примечание", w])];
      await rows("Методика", ["Поле", "Значение"], method, r => r);
      await book.commit();
      if (failure) throw failure;
      return Buffer.concat(chunks, bytes);
    }
  };
}

/** Full November reports share one source/valuation policy across preview, filters, detail and Excel. */
export function createTurnoverMonthReader(options: { read: MonthRead }) {
  const read = options.read;
  async function calculate(filters: MonthFilters, selected?: string, expectedGeneration?: string, excel = false) {
    return read(async source => {
      const scope = createHash("sha256").update(JSON.stringify(filters)).digest("hex");
      const generation = `${source.generation}@${policy}@${scope}`;
      if (expectedGeneration && generation !== expectedGeneration) throw new ReportUnavailableError("Изменилось поколение данных или методика ноября. Загрузите отчёт заново.");
      if (!excel) return calculateTurnoverMonth(source, generation, selected, undefined, filters);
      const writer = createMonthWorkbook();
      try {
        const result = await calculateTurnoverMonth(source, generation, selected, writer.evidence, filters);
        return await writer.finish(result.report);
      } catch (error) { writer.abort(); throw error; }
    }, filters);
  }
  return {
    async summary(query: TurnoverRequest, customNorms = false): Promise<TurnoverMonthReport | null> {
      if (!eligible(query, customNorms)) return null;
      return (await calculate(filtersFor(query)) as MonthCalculation).report;
    },
    async workbook(query: TurnoverRequest, customNorms = false, expectedGeneration?: string): Promise<Buffer | null> {
      if (!eligible(query, customNorms)) {
        if (expectedGeneration) throw new ReportUnavailableError("Показанный ноябрьский отчёт не соответствует выбранному периоду или отборам.");
        return null;
      }
      return await calculate(filtersFor(query), undefined, expectedGeneration, true) as Buffer;
    },
    async item(query: z.input<typeof turnoverMonthItemQuery>): Promise<TurnoverMonthItem> {
      const request = turnoverMonthItemQuery.parse(query);
      if (request.filters.sku && request.filters.sku !== request.sku) throw new ReportUnavailableError("Товар не входит в выбранный отбор.");
      const result = await calculate(request.filters, request.sku, request.generation) as MonthCalculation;
      if (!result.item) throw new ReportUnavailableError("Товар не входит в ноябрьский отчёт текущего поколения.");
      return result.item;
    }
  };
}
