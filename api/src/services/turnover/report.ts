import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { ReportUnavailableError } from "../../lib/http.js";
import { prisma } from "../../prisma.js";
import { isStandardTurnoverLayout } from "../turnover-domain.js";
import { buildPhysicalStoreIndex, isUsableWarehouse } from "../turnover-stores.js";
import { businessToday } from "../reload-readiness.js";
import { getHistoryReadiness, historyFor, readHistoryReadiness, type HistoryReadiness } from "../legacy-history.js";
import { certifyTurnoverPriceSources } from "../turnover-price-source.js";
import { buildTurnoverCatalogScope, EMPTY_GUID } from "../turnover-catalog.js";
import type { TurnoverPreview, TurnoverReport, TurnoverOptions, TurnoverPreviewRow, TurnoverRequest, TurnoverRow, TurnoverRowDetail } from "../turnover-types.js";
import { shiftDate, turnoverQuerySchema } from "./schema.js";
import { type NormalizedTurnoverRequest, type Output, type ReportWith } from "./types.js";
import { table, loadTurnoverCatalog, sortOptions, loadStoreDirectory, sourceStart } from "./sources.js";
import { resolveTurnoverPeriod } from "./certification.js";
import { buildTurnoverReport } from "./build.js";
import { TURNOVER_TIMEOUT_MS } from "./batches.js";

export async function getTurnoverReport(request: TurnoverRequest, reloadReader = getHistoryReadiness): Promise<TurnoverReport> {
  return loadTurnoverReport(request, reloadReader, { kind: "report", rows: [] as TurnoverRow[] });
}

export async function getTurnoverPreview(request: TurnoverRequest, reloadReader = getHistoryReadiness): Promise<TurnoverPreview> {
  return loadTurnoverReport(request, reloadReader, { kind: "preview", rows: [] as TurnoverPreviewRow[] });
}

export async function loadTurnoverReport<O extends Output>(request: TurnoverRequest, reloadReader: typeof getHistoryReadiness, output: O): Promise<ReportWith<O>> {
  const query = turnoverQuerySchema.parse(request);
  const readiness = await reloadReader();
  const { params, requestedTo } = resolveTurnoverPeriod(query, readiness);
  return buildBoundReport(params, requestedTo, readiness, output, reloadReader);
}

export async function buildBoundReport<O extends Output>(
  params: NormalizedTurnoverRequest, requestedTo: string | null, readiness: HistoryReadiness,
  output: O, reader: typeof getHistoryReadiness, scope = params
): Promise<ReportWith<O>> {
  const cutoff = `${shiftDate(businessToday(), 1)} 00:00:00`;
  const window = { from: params.from, to: params.to > params.comparisonTo ? params.to : params.comparisonTo, cutoff };
  const earliest = sourceStart(params).salesFrom;
  const priced = params.mode !== "quantity" || isStandardTurnoverLayout(params);
  const priceProof = (state: HistoryReadiness) => priced ? certifyTurnoverPriceSources(state, window, historyFor(state, earliest)) : null;
  const stale = () => Object.assign(new Error("Изменились данные или отбор отчёта. Загрузите отчёт заново."), { statusCode: 409 });
  const { generation: expected, auditGroup: _rowKey, ...selection } = scope;
  const { report, revision } = await prisma.$transaction(
    async db => {
      const snapshot = reader === getHistoryReadiness ? await readHistoryReadiness(db) : readiness;
      if (snapshot.binding !== readiness.binding) throw stale();
      const proof = priceProof(snapshot);
      const generation = createHash("sha256").update(JSON.stringify([
        "turnover-v1", snapshot.binding, proof, selection
      ], (_, value) => value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)).digest("hex");
      if (expected && expected !== generation) throw stale();
      const report = await buildTurnoverReport(params, requestedTo, snapshot, output, db, proof);
      report.generation = generation;
      return { report, revision: proof?.revision };
    },
    { isolationLevel: "RepeatableRead", timeout: TURNOVER_TIMEOUT_MS }
  ).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010"
      && ["42P01", "42703", "3F000"].includes(String(error.meta?.code))) {
      throw new ReportUnavailableError("Не найдена обязательная таблица или колонка источника оборачиваемости.", { cause: error });
    }
    throw error;
  });
  // A cached read can return the pre-query generation for a full second.
  const latest = await (reader === getHistoryReadiness ? readHistoryReadiness() : reader());
  if (latest.binding !== readiness.binding || priceProof(latest)?.revision !== revision) throw stale();
  return report;
}

export async function getTurnoverOptions(): Promise<TurnoverOptions> {
  const [directory, catalog] = await Promise.all([loadStoreDirectory(), loadTurnoverCatalog(prisma, false)]);
  const index = buildPhysicalStoreIndex(directory.stores, directory.active);
  const retailStores = index.stores.filter((store) => store.retailActive);
  const retailSources = new Set(retailStores.flatMap((store) => store.sourceKeys));
  const { categories } = buildTurnoverCatalogScope(catalog.items, catalog.groups);
  const rows = await prisma.$queryRaw<{ data: Pick<TurnoverOptions, "warehouses" | "brands"> }[]>`
    select jsonb_build_object(
      'warehouses', coalesce((
        select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key),
          'storeKey', nullif(nullif(max_key, ''), ${EMPTY_GUID})) order by coalesce(description, ref_key))
        from (
          select ref_key, max(description) as description, max(nullif(magazin_key, '')) as max_key
          from ${table("catalog_sklady")} where deletion_mark is not true group by ref_key
        ) w
      ), '[]'::jsonb),
      'brands', coalesce((
        select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key)) order by coalesce(description, ref_key))
        from (select ref_key, max(description) as description from ${table("catalog_marki")} group by ref_key) b
      ), '[]'::jsonb)
    ) as data
  `;
  if (!rows[0]?.data) throw new Error("Справочники оборачиваемости недоступны");
  const warehouses = rows[0].data.warehouses
    .filter((warehouse) => warehouse.storeKey && retailSources.has(warehouse.storeKey) && isUsableWarehouse(warehouse.name))
    .map((warehouse) => ({ ...warehouse, storeKey: index.bySource.get(warehouse.storeKey!) ?? warehouse.storeKey }))
    .sort((left, right) => left.name.localeCompare(right.name, "ru") || left.key.localeCompare(right.key));
  return {
    stores: retailStores.map(({ key, name }) => ({ key, name })),
    warehouses,
    categories: sortOptions([...categories.values()]),
    brands: rows[0].data.brands
  };
}

export async function getTurnoverRow(request: TurnoverRequest, reloadReader = getHistoryReadiness): Promise<TurnoverRowDetail> {
  const query = turnoverQuerySchema.parse(request);
  const auditGroup = query.auditGroup;
  if (!auditGroup) throw Object.assign(new Error("Укажите строку отчёта"), { statusCode: 400 });
  const readiness = await reloadReader();
  const { params, requestedTo } = resolveTurnoverPeriod(query, readiness);
  let requestedStores = new Set(params.store);
  if (params.groupBy === "sku" && params.profile !== "sample" && params.store.length) {
    const directory = await loadStoreDirectory(params.to, undefined, historyFor(readiness, params.from));
    const index = buildPhysicalStoreIndex(directory.stores, directory.active);
    requestedStores = new Set(params.store.map((key) => index.bySource.get(key) ?? key));
  }
  let scoped = params;
  if (params.groupBy === "sku") {
    const suffix = `/${params.from}/${params.to}`;
    if (params.generation && !auditGroup.endsWith(suffix)) {
      throw Object.assign(new Error("Период строки изменился. Загрузите отчёт заново."), { statusCode: 409 });
    }
    const [store, sku, extra] = auditGroup.endsWith(suffix)
      ? auditGroup.slice(0, -suffix.length).split("\u0000") : [];
    if (!store || !sku || extra !== undefined || (params.sku && params.sku !== sku)
      || (params.profile === "sample" ? store !== "sample" : requestedStores.size > 0 && !requestedStores.has(store))) {
      throw Object.assign(new Error("Строка не входит в выбранный отчёт"), { statusCode: 404 });
    }
    // Keep selected stores for transfer counterparts. An explicit SKU also
    // seeds unobserved shops, so consolidated details retain the original scope.
    if (params.profile !== "sample") scoped = { ...params, sku };
  }
  const report = await buildBoundReport(scoped, requestedTo, readiness, { kind: "detail", rows: [] as TurnoverRow[] }, reloadReader, params);
  const row = report.rows.find(candidate => candidate.key === auditGroup);
  if (!row) throw Object.assign(new Error("Строка не найдена. Сформируйте отчёт заново."), { statusCode: 404 });
  return { row, generatedAt: report.generatedAt };
}
