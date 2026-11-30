import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import {
  chronologicalStock, evaluateTurnoverRisks, includeTurnoverRow, isStandardTurnoverLayout, planTurnoverTransfers, salesChange,
  sumNullable, turnoverRatios, turnoverSales
} from "./turnover-domain.js";
import {
  buildPhysicalStoreIndex, isUsableWarehouse, type StoreDirectoryEntry
} from "./turnover-stores.js";
import { businessToday, evaluateCoverage, getReloadReadiness, readReloadReadiness, type ReloadReadinessState } from "./reload-readiness.js";
import { isExcludedTurnoverItem } from "./turnover-exclusions.js";
import { AtomicTurnoverCalendar } from "./turnover-history.js";
import { buildTurnoverRootGroups, compareTurnoverPresentationRows, turnoverUnitLabels } from "./turnover-presentation.js";
import type {
  TurnoverDailyRow, TurnoverNorms, TurnoverOption, TurnoverPolicy, TurnoverPreview, TurnoverReport,
  TurnoverOptions, TurnoverPreviewRow, TurnoverRequest, TurnoverRow, TurnoverRowDetail, TurnoverSales, TurnoverTotal, TurnoverTotals, TurnoverWindow
} from "./turnover-types.js";

const DAY = 86_400_000;
const UNKNOWN = "__unknown__";
const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";
const DEFAULT_NORMS: TurnoverNorms = {
  minDays: 3, staleDays: 30, criticalStaleDays: 60, excessDays: 45, stopDays: 60,
  changePct: 20, targetDays: 30, highStockCost: null, leadTimeDays: null
};
const daysField = z.number().finite().min(0).max(3650);
const normShape = {
  minDays: daysField, staleDays: daysField, criticalStaleDays: daysField,
  excessDays: daysField, stopDays: daysField, changePct: z.number().finite().min(0).max(1000),
  targetDays: daysField.positive(), highStockCost: z.number().finite().min(0).max(1e15).nullable(),
  leadTimeDays: daysField.nullable()
};
const normsSchema = z.object(normShape).strict();
const policySchema = z.object({
  defaults: normsSchema,
  categories: z.record(z.object(normShape).partial().strict())
}).strict().superRefine((policy, context) => {
  if (Object.keys(policy.categories).length > 2000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["categories"], message: "Слишком много нормативов категорий" });
  }
  for (const [key, norms] of [["defaults", policy.defaults], ...Object.entries(policy.categories)] as [string, Partial<TurnoverNorms>][]) {
    if ((norms.staleDays !== undefined && norms.criticalStaleDays !== undefined && norms.staleDays > norms.criticalStaleDays)
      || (norms.excessDays !== undefined && norms.stopDays !== undefined && norms.excessDays > norms.stopDays)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: key === "defaults" ? ["defaults"] : ["categories", key],
        message: "Порог критического отсутствия движения и остановки закупок не может быть ниже обычного порога" });
    }
  }
});
const jsonPolicySchema = z.string().max(250_000).transform((value, context) => {
  try { return JSON.parse(value) as unknown; }
  catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Нормативы должны быть корректным JSON" });
    return z.NEVER;
  }
}).pipe(policySchema);
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 2) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function dayNumber(value: string) { return Date.parse(`${value}T00:00:00Z`); }
function shiftDate(value: string, days: number) { return new Date(dayNumber(value) + days * DAY).toISOString().slice(0, 10); }
function dayCount(from: string, to: string) { return (dayNumber(to) - dayNumber(from)) / DAY; }
function datesBetween(from: string, to: string) {
  const dates: string[] = [];
  for (let at = dayNumber(from), end = dayNumber(to); at < end; at += DAY) dates.push(new Date(at).toISOString().slice(0, 10));
  return dates;
}
const dateField = z.string().refine(validDate, "Ожидается существующая дата YYYY-MM-DD (год от 0002)");
const keyField = z.string().trim().min(1).max(256);
export const turnoverQuerySchema = z.object({
  from: dateField, to: dateField, comparisonFrom: dateField.optional(), comparisonTo: dateField.optional(),
  store: z.union([keyField, z.array(keyField).max(1000)]).optional()
    .transform((value) => [...new Set(typeof value === "string" ? [value] : value ?? [])].sort()),
  storeScope: z.enum(["retail", "all"]).default("retail"),
  excludeZero: z.union([z.boolean(), z.enum(["true", "false"])]).default(false)
    .transform((value) => value === true || value === "true"),
  includeIncomplete: z.union([z.boolean(), z.enum(["true", "false"])]).default(false)
    .transform((value) => value === true || value === "true"),
  category: z.union([keyField, z.array(keyField).max(1000)]).optional()
    .transform((value) => [...new Set(typeof value === "string" ? [value] : value ?? [])].sort()),
  warehouse: keyField.optional(), brand: keyField.optional(), sku: keyField.optional(),
  search: z.string().trim().max(200).optional(), mode: z.enum(["quantity", "money", "both"]).default("both"),
  groupBy: z.enum(["sku", "store", "category", "brand", "day"]).default("sku"),
  horizon: z.coerce.number().pipe(z.union([z.literal(7), z.literal(14), z.literal(30)])).default(14),
  risk: z.enum(["all", "no-sales", "overstock", "deficit", "stagnant"]).default("all"),
  sort: z.enum(["turnover", "stock-cost", "no-movement", "sales-decline", "name"]).default("turnover"),
  profile: z.enum(["summary", "full", "sample"]).default("full"),
  auditGroup: z.string().min(1).max(1000).optional(),
  norms: z.union([jsonPolicySchema, policySchema]).optional()
}).superRefine((value, context) => {
  if (value.profile === "sample" && value.groupBy !== "sku") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["groupBy"], message: "Сводный отчёт формируется по товарам (SKU)" });
  }
  if ((value.profile === "sample" || (value.profile === "summary" && value.groupBy === "sku" && value.sort === "name"))
    && dayCount(value.from, value.to) < 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "Сводный отчёт требует период не менее 2 календарных дней" });
  }
  const days = dayCount(value.from, value.to);
  if (!(days >= 1 && days <= 366)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "Период [from,to) должен содержать от 1 до 366 дней" });
  if (Boolean(value.comparisonFrom) !== Boolean(value.comparisonTo)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparisonFrom"], message: "Укажите обе границы периода сравнения" });
  }
  if (value.comparisonFrom && value.comparisonTo) {
    if (dayCount(value.comparisonFrom, value.comparisonTo) !== days) context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparisonTo"], message: "Продолжительность сравниваемых периодов должна совпадать" });
    if (value.from < value.comparisonTo && value.comparisonFrom < value.to) context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparisonFrom"], message: "Периоды сравнения не должны пересекаться" });
  }
}).transform((value) => ({
  ...value,
  sort: value.profile === "sample" ? "name" as const : value.sort,
  norms: value.norms ? {
    defaults: value.norms.defaults,
    categories: Object.fromEntries(Object.entries(value.norms.categories).sort(([a], [b]) => a.localeCompare(b)))
  } : { defaults: { ...DEFAULT_NORMS }, categories: {} }
}));

type Item = {
  key: string; name: string; parent: string | null; folder: boolean; article: string | null;
  code: string | null; group: string | null; brand: string | null; unit: string | null;
  minimums: Record<string, number | null>;
};
type Warehouse = TurnoverOption & { storeKey: string | null };
type StockFact = [store: string, sku: string, characteristic: string, days: [date: string, quantity: number | null][]];
type StockEntryFact = [store: string, sku: string, characteristic: string,
  transitions: [date: string, fromZero: boolean, entryPrice: string | null][]];
type SaleFact = [store: string, sku: string, characteristic: string, days: [date: string, quantity: number | null, revenue: number | null, positive: boolean][]];
type CostFact = [priority: number, store: string, sku: string, characteristic: string, at: string, price: number | null];
type OrderFact = [store: string, sku: string, at: string, key: string, quantity: number | null, delivery: string | null];
type ReceiptFact = [order: string, sku: string, at: string, quantity: number | null];
type SourceContext = {
  items: Item[]; warehouses: Warehouse[]; brands: TurnoverOption[];
  units: TurnoverOption[]; groups: TurnoverOption[]; snapshots: string[];
  selectedSkus: string[];
  batchSkus: string[];
  idleStockActivity: [sku: string | null, headerStore: string | null, warehouseStore: string | null][];
  salesDays: [store: string, date: string][]; receiptDays: [store: string, date: string][];
  bounds: { firstStock: string | null; lastStock: string | null; firstSales: string | null; lastSales: string | null };
};
type FactBatch = {
  stock: StockFact[]; sales: SaleFact[]; costs: CostFact[]; orders: OrderFact[]; receipts: ReceiptFact[];
  stockEntryEvidence: StockEntryFact[];
  lastSales: [store: string, sku: string, date: string | null][];
  firstStock: [store: string, sku: string, date: string][];
  barcodes: [sku: string, codes: string[]][];
};
type SourceClient = Pick<Prisma.TransactionClient, "$queryRaw">;
const FACT_BATCH_SKUS = 32;
function table(name: string) { return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`); }
function cleanKey(value: string | null | undefined) { return value && value !== EMPTY_GUID && value !== UNKNOWN ? value : null; }
function pairKey(store: string, sku: string) { return `${store}\u0000${sku}`; }
function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// PostgreSQL in this deployment uses the C collation, so ILIKE does not fold
// Cyrillic case. Resolve name/article/code/SKU against the small catalog once
// in Node, then let source queries use an exact key set. Observed barcodes are
// not part of this pre-filter; the UI labels the search fields accordingly.
async function searchItemKeys(search: string, db: SourceClient): Promise<string[]> {
  const needle = search.toLocaleLowerCase("ru");
  const rows = await db.$queryRaw<{ ref_key: string; description: string | null; artikul: string | null; code: string | null }[]>`
    select ref_key, description, artikul, code
    from ${table("catalog_nomenklatura")}
    where is_folder is not true
  `;
  return rows.filter((row) => [row.description, row.artikul, row.code, row.ref_key]
    .some((value) => value?.toLocaleLowerCase("ru").includes(needle))).map((row) => row.ref_key);
}

type StoreDirectory = { stores: StoreDirectoryEntry[]; active: Set<string> };

// The retail network is a physical-outlet view of catalog_magaziny, not a
// legal-entity view. Activity is the only reliable retail signal in this source.
async function loadStoreDirectory(to?: string, db: SourceClient = prisma): Promise<StoreDirectory> {
  const [stores, active] = await Promise.all([
    db.$queryRaw<{ key: string; name: string | null }[]>`
      select ref_key as key, max(description) as name
      from ${table("catalog_magaziny")}
      where deletion_mark is not true
      group by ref_key
    `,
    db.$queryRaw<{ key: string }[]>`
      select distinct magazin_key as key
      from ${table("document_otchet_o_roznichnyh_prodazhah")}
      where posted = true and deletion_mark is not true
        and nullif(nullif(magazin_key, ''), ${EMPTY_GUID}) is not null
        ${to ? Prisma.sql`and date < ${to}::timestamp` : Prisma.empty}
    `
  ]);
  return {
    stores: stores.map((store) => ({ key: store.key, name: store.name ?? store.key })),
    active: new Set(active.map((store) => store.key))
  };
}

// Read the catalog, coverage and candidate keys once. Fact queries never fetch
// history for more than one SKU batch, even for an unfiltered network report.
function turnoverSourceQuery(
  params: NormalizedTurnoverRequest, searchKeys: string[] | undefined, sourceStoreKeys: string[],
  certifyIdleStock: boolean, includeCosts: boolean, includeStockEntry: boolean,
  stockEntryCoverage: ReloadReadinessState["stockEntryCostCoverage"], batch: string[] | null
): Prisma.Sql {
  const balances = table("accumulation_register_tovary_na_skladah_balance");
  const reports = table("document_otchet_o_roznichnyh_prodazhah");
  const saleLines = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const itemTable = table("catalog_nomenklatura");
  const warehouseTable = table("catalog_sklady");
  const registry = table("information_register_sebestoimost_nomenklatury_record_type");
  const costDocuments = table("document_ustanovka_sebestoimosti");
  const costLines = table("document_ustanovka_sebestoimosti_tovary");
  const orders = table("document_zakaz_postavschiku");
  const orderLines = table("document_zakaz_postavschiku_tovary");
  const receipts = table("document_postuplenie_tovarov");
  const receiptLines = table("document_postuplenie_tovarov_tovary");
  const earliestOperational = shiftDate(params.groupBy === "day" ? params.from : params.to, -60);
  const stockFrom = params.from < earliestOperational ? params.from : earliestOperational;
  const salesFrom = [stockFrom, params.comparisonFrom].sort()[0]!;
  const sourceTo = params.to > params.comparisonTo ? params.to : params.comparisonTo;
  const storeCondition = (expression: Prisma.Sql) => sourceStoreKeys.length
    ? Prisma.sql`${expression} in (${Prisma.join(sourceStoreKeys)})` : Prisma.sql`false`;
  const storeOf = (header: Prisma.Sql, warehouse: Prisma.Sql) => Prisma.sql`coalesce(nullif(nullif(${header}, ''), ${EMPTY_GUID}), nullif(nullif(${warehouse}, ''), ${EMPTY_GUID}), ${UNKNOWN})`;
  const movementStore = storeOf(Prisma.sql`r.magazin_key`, Prisma.sql`w.store_key`);
  const stockStore = storeOf(Prisma.sql`w.store_key`, Prisma.sql`null::text`);
  const orderStore = storeOf(Prisma.sql`d.magazin_key`, Prisma.sql`w.store_key`);
  const scopeWarehouse = (expression: Prisma.Sql) => params.warehouse ? Prisma.sql`${expression} = ${params.warehouse}` : Prisma.sql`true`;
  const categoryKeys = params.category.length ? Prisma.join(params.category) : null;
  const itemCondition = (expression: Prisma.Sql) => {
    if (batch) return Prisma.sql`${expression} in (select ref_key from batch_items)`;
    if (params.sku) {
      // Exact keys may have source facts before their catalog card arrives.
      // Category/brand filters still require their original catalog eligibility.
      const eligible = params.category.length > 0 || params.brand
        ? Prisma.sql`exists (select 1 from selected_items)`
        : Prisma.sql`not exists (select 1 from catalog where ref_key = ${params.sku} and is_folder is true)`;
      return Prisma.sql`${expression} = ${params.sku} and ${eligible}`;
    }
    return params.category.length > 0 || params.brand || searchKeys !== undefined
      ? Prisma.sql`${expression} in (select ref_key from selected_items)` : Prisma.sql`${expression} is not null`;
  };
  const unknownKey = (expression: Prisma.Sql) => Prisma.sql`(${expression} is null or ${expression} in ('', ${EMPTY_GUID}, ${UNKNOWN}))`;
  const activityRetailLines = (lines: Prisma.Sql) => Prisma.sql`
    select l.nomenklatura_key as sku, r.magazin_key as header_store, l.sklad_key as warehouse
    from report_headers r join ${lines} l on l."_parent_ref_key" = r.ref_key
    where r.date >= ${params.from}::timestamp and r.date < ${params.to}::timestamp`;
  // Independent of the open-order receipt arithmetic; evidence is line
  // presence, including unattributed lines and a missing or zero quantity.
  // Retained KKM goods have no warehouse column. A cheque line vetoes
  // inactivity at its outlet even if an unrelated shift already reported sales.
  const idleStockActivity = certifyIdleStock && sourceStoreKeys.length ? Prisma.sql`
    coalesce((select jsonb_agg(jsonb_build_array(sku, header_store, store_key)) from (
      select distinct a.sku, a.header_store, w.store_key
      from (
        ${activityRetailLines(saleLines)}
        union all ${activityRetailLines(returnLines)}
        union all
        select l.nomenklatura_key, d.magazin_key, d.sklad_key
        from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key
        where d.posted = true and d.deletion_mark is not true
          and d.date >= ${params.from}::timestamp and d.date < ${params.to}::timestamp
        union all
        select l.nomenklatura_key, d.magazin_key, null::text
        from ${table("document_chek_kkm")} d join ${table("document_chek_kkm_tovary")} l on l."_parent_ref_key" = d.ref_key
        where d.posted = true and d.deletion_mark is not true
          and d.date >= ${params.from}::timestamp and d.date < ${params.to}::timestamp
      ) a left join warehouse_map w on w.ref_key = a.warehouse
      where (${itemCondition(Prisma.sql`a.sku`)} or ${unknownKey(Prisma.sql`a.sku`)})
        ${params.warehouse ? Prisma.sql`and (${scopeWarehouse(Prisma.sql`a.warehouse`)} or ${unknownKey(Prisma.sql`a.warehouse`)})` : Prisma.empty}
    ) activity), '[]'::jsonb)` : Prisma.sql`'[]'::jsonb`;
  const headerCtes = Prisma.sql`
    warehouse_map as materialized (
      select ref_key, max(nullif(nullif(magazin_key, ''), ${EMPTY_GUID})) as store_key,
        max(description) as description from ${warehouseTable} group by ref_key
    ),
    report_headers as not materialized (
      select r.ref_key, r.date, r.magazin_key from ${reports} r
      where r.posted = true and r.deletion_mark is not true and r.date < ${sourceTo}::timestamp
    )`;
  if (!batch) {
    // An unfiltered report is defined by observed facts, not catalog membership.
    // A cost, barcode or receipt by itself never creates an assortment row.
    const candidates = params.sku
      ? Prisma.sql`select ${params.sku}::text as sku where ${itemCondition(Prisma.sql`${params.sku}::text`)}`
      : params.category.length || params.brand || searchKeys !== undefined
        ? Prisma.sql`select ref_key as sku from selected_items`
        : Prisma.sql`
      select b.nomenklatura_key as sku from ${balances} b
      left join warehouse_map w on w.ref_key = b.sklad_key
      where b.balance_period <= ${params.to}::timestamp
        and (b.kolichestvo_balance > 0 or b.balance_period >= ${stockFrom}::timestamp)
        and ${storeCondition(stockStore)} and ${scopeWarehouse(Prisma.sql`b.sklad_key`)}
      union
      select l.nomenklatura_key from report_headers r
      join ${saleLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      union
      select l.nomenklatura_key from report_headers r
      join ${returnLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
        ${params.profile === "full" ? Prisma.empty : Prisma.sql`and r.date >= ${salesFrom}::timestamp`}
      union
      select l.nomenklatura_key from ${orders} d join ${orderLines} l on l."_parent_ref_key" = d.ref_key
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted = true and d.deletion_mark is not true and d.zakryt is not true
        and d.date < ${params.to}::timestamp and ${storeCondition(orderStore)} and ${scopeWarehouse(Prisma.sql`d.sklad_key`)}
    `;
    return Prisma.sql`
    with recursive ${headerCtes},
    catalog_source as materialized (
      select distinct on (n.ref_key) n.ref_key, n.description, n.parent_key, n.is_folder,
        n.artikul, n.code, n.tovarnaya_gruppa_key, n.marka_key, n.edinitsa_izmereniya_key,
        to_jsonb(n) as fields
      from ${itemTable} n where n.ref_key is not null
      order by n.ref_key, n.description desc nulls last, n.code desc nulls last
    ),
    catalog as materialized (
      select n.ref_key, n.description, n.parent_key, n.is_folder,
        n.artikul, n.code, n.tovarnaya_gruppa_key, n.marka_key, n.edinitsa_izmereniya_key,
        jsonb_build_object(
          'usolka', n.fields->'normativnyy_zapas_usolka', 'satpaeva', n.fields->'normativnyy_zapas_satpaeva',
          'gorkogo', n.fields->'normativnyy_zapas_gorkogo', 'karaganda', n.fields->'normativnyy_zapas_karaganda',
          'shahter', n.fields->'normativnyy_zapas_karaganda_shahter', 'pivzavod', n.fields->'normativnyy_zapas_karagandinskiy_pivzavod',
          'buhar', n.fields->'normativnyy_zapas_karaganda_buhar_zhyrau', 'tolstogo', n.fields->'normativnyy_zapas_tolstogo',
          'astana', n.fields->'normativnyy_zapas_astana', 'mira104', n.fields->'normativnyy_zapas_temirtau_mira104',
          'mira86', n.fields->'normativnyy_zapas_temirtau_mira86'
        ) as minimums
      from catalog_source n
    ),
    category_scope(ref_key) as (
      select ref_key from catalog where ${categoryKeys ? Prisma.sql`ref_key in (${categoryKeys})` : Prisma.sql`false`}
      union select n.ref_key from catalog n join category_scope s on s.ref_key = n.parent_key
    ),
    selected_items as materialized (
      select c.ref_key from catalog c where c.is_folder is not true
        and ${params.sku ? Prisma.sql`c.ref_key = ${params.sku}` : Prisma.sql`true`}
        and (${params.brand ?? null}::text is null or coalesce(nullif(nullif(c.marka_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) = ${params.brand ?? ""})
        and (${params.category.length === 0} or ${categoryKeys ? Prisma.sql`c.tovarnaya_gruppa_key in (${categoryKeys})` : Prisma.sql`false`}
          or c.ref_key in (select ref_key from category_scope)
          or (${params.category.includes(UNKNOWN)} and coalesce(nullif(nullif(c.tovarnaya_gruppa_key, ''), ${EMPTY_GUID}), nullif(nullif(c.parent_key, ''), ${EMPTY_GUID})) is null))
        and (${searchKeys === undefined ? Prisma.sql`true`
          : searchKeys.length ? Prisma.sql`c.ref_key in (${Prisma.join(searchKeys)})` : Prisma.sql`false`})
    ),
    sales_coverage as (
      select coalesce(nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) as store_key,
        r.date::date as day from report_headers r
      union
      select ${movementStore}, r.date::date
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}) is null
        and ${scopeWarehouse(Prisma.sql`l.sklad_key`)} and ${storeCondition(movementStore)}
      union
      select ${movementStore}, r.date::date
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}) is null
        and ${scopeWarehouse(Prisma.sql`l.sklad_key`)} and ${storeCondition(movementStore)}
    ),
    receipt_days as (
      select distinct coalesce(nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) as store_key,
        d.date::date as day
      from ${table("document_chek_kkm")} d
      where d.posted = true and d.deletion_mark is not true
        and d.date >= ${salesFrom}::timestamp and d.date < ${sourceTo}::timestamp
        and ${storeCondition(Prisma.sql`coalesce(nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN})`)}
    ),
    candidate_skus as (${candidates})
    select jsonb_build_object(
      'batchSkus', coalesce((select jsonb_agg(sku order by sku) from candidate_skus where sku is not null), '[]'::jsonb),
      'selectedSkus', coalesce((select jsonb_agg(ref_key) from selected_items where ref_key = ${params.sku ?? null}::text), '[]'::jsonb),
      'items', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key),
        'parent', parent_key, 'folder', coalesce(is_folder, false), 'article', artikul, 'code', code,
        'group', tovarnaya_gruppa_key, 'brand', marka_key, 'unit', edinitsa_izmereniya_key, 'minimums', minimums)) from catalog), '[]'::jsonb),
      'warehouses', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key), 'storeKey', store_key)) from warehouse_map), '[]'::jsonb),
      'brands', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key))) from (select ref_key, max(description) as description from ${table("catalog_marki")} group by ref_key) b), '[]'::jsonb),
      'units', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, naimenovanie_polnoe, ref_key))) from (select ref_key, max(nullif(description, '')) as description, max(nullif(naimenovanie_polnoe, '')) as naimenovanie_polnoe from ${table("catalog_bazovye_edinitsy_izmereniya")} group by ref_key) u), '[]'::jsonb),
      'groups', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key))) from (select ref_key, max(description) as description from ${table("catalog_tovarnye_gruppy")} group by ref_key) g), '[]'::jsonb),
      'snapshots', coalesce((select jsonb_agg(to_char(day, 'YYYY-MM-DD') order by day)
        from generate_series(${stockFrom}::timestamp, ${params.to}::timestamp, interval '1 day') day
        where exists (select 1 from ${balances} b where b.balance_period = day)), '[]'::jsonb),
      'idleStockActivity', ${idleStockActivity},
      'salesDays', coalesce((select jsonb_agg(jsonb_build_array(store_key, to_char(day, 'YYYY-MM-DD'))) from sales_coverage where day >= ${salesFrom}::date), '[]'::jsonb),
      'receiptDays', coalesce((select jsonb_agg(jsonb_build_array(store_key, to_char(day, 'YYYY-MM-DD'))) from receipt_days), '[]'::jsonb),
      'bounds', jsonb_build_object(
        'firstStock', (select to_char(min(balance_period)::date - 1, 'YYYY-MM-DD') from ${balances}),
        'lastStock', (select to_char(max(balance_period)::date - 1, 'YYYY-MM-DD') from ${balances}),
        'firstSales', (select to_char(min(date), 'YYYY-MM-DD') from ${reports} where posted = true and deletion_mark is not true),
        'lastSales', (select to_char(max(date), 'YYYY-MM-DD') from ${reports} where posted = true and deletion_mark is not true)
      )
    ) as data`;
  }
  const includeBarcodes = params.profile === "full";
  // Full reports keep SKUs whose only recorded movement is a prior return.
  // Summary files do not need that historic seed and avoid the extra scan.
  const priorReturnSeed = params.profile === "full" ? Prisma.sql`
      union all
      select ${movementStore}, l.nomenklatura_key, null::date
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date < ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      group by 1, 2` : Prisma.empty;
  // Load accounting prices for financial measures or the standard workbook's sales sheet.
  const costCtes = includeCosts ? Prisma.sql`
    cost_events as (
      select 0 as priority, coalesce(nullif(nullif(c.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) as store_key,
        c.nomenklatura_key as sku, coalesce(nullif(nullif(c.harakteristika_key, ''), ${EMPTY_GUID}), '') as characteristic,
        c.period as at, c.tsena::float8 as price, coalesce(c.line_number, 0) as line, '' as doc
      from ${registry} c where c.active is not false and c.period < ${sourceTo}::timestamp
        and ${itemCondition(Prisma.sql`c.nomenklatura_key`)}
        and ${storeCondition(Prisma.sql`coalesce(nullif(nullif(c.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN})`)}
      union all
      select case when nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}) is null then 2 else 1 end,
        coalesce(nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}), l.nomenklatura_key,
        coalesce(nullif(nullif(l.harakteristika_key, ''), ${EMPTY_GUID}), ''), d.date, l.tsena::float8,
        coalesce(l."_parent_line_index", 0), d.ref_key
      from ${costDocuments} d join ${costLines} l on l."_parent_ref_key" = d.ref_key
      where d.posted = true and d.deletion_mark is not true and d.date < ${sourceTo}::timestamp
        and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and (${storeCondition(Prisma.sql`d.magazin_key`)} or nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}) is null)
    ),
    costs as (
      select distinct on (priority, store_key, sku, characteristic, at) * from cost_events
      order by priority, store_key, sku, characteristic, at, line desc, doc desc, price desc
    ),` : Prisma.sql`
    costs as (
      select 0::int as priority, null::text as store_key, null::text as sku, null::text as characteristic,
        null::timestamp as at, null::float8 as price where false
    ),`;
  // A NULL characteristic is not an explicit blank/zero-guid variant. It can
  // veto an estimate but can never supply positive evidence to one.
  const explicitCharacteristic = (key: Prisma.Sql) => Prisma.sql`case when ${key} = ${EMPTY_GUID} then '' else ${key} end`;
  const possibleSku = (sku: Prisma.Sql) => Prisma.sql`(${sku} = k.sku or ${unknownKey(sku)})`;
  const possibleCharacteristic = (key: Prisma.Sql) => Prisma.sql`(${explicitCharacteristic(key)} = k.characteristic or ${key} is null or ${key} = ${UNKNOWN})`;
  const exactRetailLocation = Prisma.sql`(
    (r.magazin_key = k.store_key or ${unknownKey(Prisma.sql`r.magazin_key`)})
    and (w.store_key = k.store_key or ${unknownKey(Prisma.sql`w.store_key`)})
    and (r.magazin_key = k.store_key or w.store_key = k.store_key))`;
  // Conflicting location evidence vetoes both plausible raw stores.
  const possibleMovementStore = (header: Prisma.Sql) => Prisma.sql`
    (${header} = k.store_key or w.store_key = k.store_key
      or (${unknownKey(header)} and ${unknownKey(Prisma.sql`w.store_key`)}))`;
  const retailMovement = (lines: Prisma.Sql, outflow: Prisma.Sql) => Prisma.sql`
    select r.date::date + 1 as day, k.store_key, k.sku, k.characteristic, ${outflow} as outflow
    from entry_keys k
    join ${lines} l on ${possibleSku(Prisma.sql`l.nomenklatura_key`)}
      and ${possibleCharacteristic(Prisma.sql`l.harakteristika_key`)}
    join report_headers r on r.ref_key = coalesce(l.ref_key, l."_parent_ref_key")
      and r.date >= (k.first_day - 1)::timestamp and r.date < k.last_day::timestamp
    left join warehouse_map w on w.ref_key = l.sklad_key
    where (l.kolichestvo is null or l.kolichestvo <> 0) and ${possibleMovementStore(Prisma.sql`r.magazin_key`)}`;
  // Once an official event exists, even an invalid event is authoritative.
  // Narrow candidate tuples before visiting any history past the report.
  const stockEntryCtes = includeStockEntry && sourceStoreKeys.length ? Prisma.sql`
    first_official_costs as materialized (
      select case when priority = 2 then null else store_key end as store_key, sku, characteristic, min(at) as first_at
      from costs group by 1, 2, 3
    ),
    stock_without_official_cost as (
      select s.store_key, s.sku, s.characteristic, min(s.day) as first_day, max(s.day) as last_day
      from stock s where s.qty > 0 and s.day >= ${params.from}::date and not ${unknownKey(Prisma.sql`s.store_key`)}
        and not ${unknownKey(Prisma.sql`s.sku`)}
        and s.characteristic <> ${UNKNOWN}
      group by 1, 2, 3
    ),
    entry_needed as materialized (
      select s.store_key, s.sku, s.characteristic,
        least(s.last_day, local_cost.first_at::date, generic.first_at::date, ${stockEntryCoverage?.toExclusive ?? null}::date) as last_day
      from stock_without_official_cost s
      left join first_official_costs local_cost using (store_key, sku, characteristic)
      left join first_official_costs generic on generic.store_key is null
        and generic.sku = s.sku and generic.characteristic = s.characteristic
      where least(local_cost.first_at, generic.first_at) is null or least(local_cost.first_at, generic.first_at) >= s.first_day::timestamp
    ),
    entry_events as materialized (
      select d.date::date + 1 as day, k.store_key, k.sku, k.characteristic, k.last_day,
        sum(l.kolichestvo::numeric) as qty,
        case when bool_and(coalesce(d.magazin_key = k.store_key and l.nomenklatura_key = k.sku
            and ${explicitCharacteristic(Prisma.sql`l.harakteristika_key`)} = k.characteristic
            and l.kolichestvo > 0 and l.kolichestvo < 'Infinity'::numeric
            and l.tsena > 0 and l.tsena < 'Infinity'::numeric, false))
            and min(l.tsena) = max(l.tsena) then trim_scale(min(l.tsena)::numeric)::text end as price
      from ${table("document_oprihodovanie_tovarov")} d
      join ${table("document_oprihodovanie_tovarov_tovary")} l on coalesce(l.ref_key, l."_parent_ref_key") = d.ref_key
      join entry_needed k on (k.store_key = d.magazin_key or ${unknownKey(Prisma.sql`d.magazin_key`)})
        and ${possibleSku(Prisma.sql`l.nomenklatura_key`)} and ${possibleCharacteristic(Prisma.sql`l.harakteristika_key`)}
      where d.posted = true and d.deletion_mark is not true and d.date < k.last_day::timestamp
        ${stockEntryCoverage ? Prisma.sql`and d.date >= ${stockEntryCoverage.from}::timestamp` : Prisma.empty}
      group by 1, 2, 3, 4, 5
    ),
    entry_keys as (
      select store_key, sku, characteristic, last_day, min(day) filter (where price is not null) as first_day
      from entry_events group by 1, 2, 3, 4
      having bool_or(price is not null)
    ),
    entry_cheques as (
      select d.date::date + 1 as day, k.store_key, k.sku, k.characteristic,
        d.otchet_o_roznichnyh_prodazhah_key as shift_key,
        case when bool_and(coalesce(d.vid_operatsii = 'Продажа' and d.magazin_key = k.store_key
            and l.nomenklatura_key = k.sku and l.kolichestvo > 0 and l.kolichestvo < 'Infinity'::numeric, false))
          then sum(l.kolichestvo::numeric) end as qty
      from entry_keys k join ${table("document_chek_kkm_tovary")} l on ${possibleSku(Prisma.sql`l.nomenklatura_key`)}
      join ${table("document_chek_kkm")} d on d.ref_key = coalesce(l.ref_key, l."_parent_ref_key")
        and d.date >= (k.first_day - 1)::timestamp and d.date < k.last_day::timestamp
      where d.posted = true and d.deletion_mark is not true and (l.kolichestvo is null or l.kolichestvo <> 0)
        and (d.magazin_key = k.store_key or ${unknownKey(Prisma.sql`d.magazin_key`)})
      group by 1, 2, 3, 4, 5
    ),
    entry_movements as (
      ${retailMovement(saleLines, Prisma.sql`case when l.nomenklatura_key = k.sku
        and ${explicitCharacteristic(Prisma.sql`l.harakteristika_key`)} = k.characteristic
        and ${exactRetailLocation} and l.kolichestvo > 0 and l.kolichestvo < 'Infinity'::numeric
        then l.kolichestvo::numeric end`)}
      union all
      ${retailMovement(returnLines, Prisma.sql`null::numeric`)}
      union all
      -- Supplier lines retain SKU but not characteristic.
      select d.date::date + 1, k.store_key, k.sku, k.characteristic, null::numeric
      from entry_keys k join ${receiptLines} l on ${possibleSku(Prisma.sql`l.nomenklatura_key`)}
      join ${receipts} d on d.ref_key = coalesce(l.ref_key, l."_parent_ref_key")
        and d.date >= (k.first_day - 1)::timestamp and d.date < k.last_day::timestamp
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted = true and d.deletion_mark is not true and (l.kolichestvo is null or l.kolichestvo <> 0)
        and ${possibleMovementStore(Prisma.sql`d.magazin_key`)}
      union all
      -- KKM is not a second sale. Its exact shift must account for at least
      -- the recorded positive SKU quantity. Unlinked shifts, returns and
      -- unidentifiable lines veto rather than guessing a missing movement.
      select c.day, c.store_key, c.sku, c.characteristic, null::numeric
      from entry_cheques c
      where c.qty is null or c.qty > coalesce((
        select sum(sold.kolichestvo::numeric) from report_headers r
        join ${saleLines} sold on coalesce(sold.ref_key, sold."_parent_ref_key") = r.ref_key
        left join warehouse_map w on w.ref_key = sold.sklad_key
        where r.ref_key = c.shift_key and r.magazin_key = c.store_key
          and (w.store_key = c.store_key or ${unknownKey(Prisma.sql`w.store_key`)})
          and r.date::date = c.day - 1 and sold.nomenklatura_key = c.sku
          and sold.harakteristika_key is not null and sold.harakteristika_key <> ${UNKNOWN}
          and sold.kolichestvo > 0 and sold.kolichestvo < 'Infinity'::numeric
      ), 0)
    ),
    entry_movement_summary as (
      select day, store_key, sku, characteristic, bool_or(outflow is null) as veto, sum(outflow) as sold
      from entry_movements group by 1, 2, 3, 4
    ),
    entry_stock_history as (
      -- The entry names the store, not a warehouse. Check every warehouse
      -- for signed or unknown components, including in warehouse reports.
      select b.balance_period::date as day, k.store_key, k.sku, k.characteristic,
        case when bool_and(coalesce(b.kolichestvo_balance >= 0 and b.kolichestvo_balance < 'Infinity'::numeric
            and ${explicitCharacteristic(Prisma.sql`b.harakteristika_key`)} = k.characteristic, false))
          then sum(b.kolichestvo_balance::numeric) end as qty
      from entry_keys k join ${balances} b on b.nomenklatura_key = k.sku
        and b.balance_period >= (k.first_day - 1)::timestamp and b.balance_period <= k.last_day::timestamp
        and b.balance_period = date_trunc('day', b.balance_period)
        and ${possibleCharacteristic(Prisma.sql`b.harakteristika_key`)}
      join warehouse_map w on w.ref_key = b.sklad_key and w.store_key = k.store_key
      group by 1, 2, 3, 4
    ),
    entry_stock_predecessors as (
      select h.*, lag(day) over days as previous_day, lag(qty) over days as previous_qty
      from entry_stock_history h
      window days as (partition by store_key, sku, characteristic order by day)
    ),
    entry_transitions as (
      select h.*, case when h.previous_day = h.day - 1 then h.previous_qty else 0 end as prior_qty
      from entry_stock_predecessors h
      where h.qty > 0 and (h.previous_day = h.day - 1 or exists (
        select 1 from ${balances} snapshot where snapshot.balance_period = (h.day - 1)::timestamp
      ))
    ),
    stock_entry_evidence as (
      select h.store_key, h.sku, h.characteristic,
        jsonb_agg(jsonb_build_array(to_char(h.day, 'YYYY-MM-DD'), h.prior_qty = 0, e.price) order by h.day) as transitions
      from entry_transitions h left join entry_events e using (day, store_key, sku, characteristic)
      left join entry_movement_summary m using (day, store_key, sku, characteristic)
      where (e.day is null or e.price is not null)
        and m.veto is not true
        and (case when h.prior_qty = 0 then h.qty = e.qty - coalesce(m.sold, 0)
          else h.qty <= h.prior_qty + coalesce(e.qty, 0) - coalesce(m.sold, 0) end)
      group by 1, 2, 3
    ),` : Prisma.sql`
    stock_entry_evidence as (
      select null::text as store_key, null::text as sku, null::text as characteristic, null::jsonb as transitions where false
    ),`;
  const barcodeCte = includeBarcodes ? Prisma.sql`
    recorded_barcodes as (
      select sku, array_agg(code order by code) as codes from (
        select l.nomenklatura_key as sku, trim(l.shtrihkod) as code
        from ${table("document_chek_kkm")} d join ${table("document_chek_kkm_tovary")} l on l."_parent_ref_key" = d.ref_key
        where d.posted = true and d.deletion_mark is not true and d.date < ${params.to}::timestamp
          and nullif(trim(l.shtrihkod), '') is not null and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        group by l.nomenklatura_key, trim(l.shtrihkod)
      ) distinct_codes group by sku
    )` : Prisma.sql`
    recorded_barcodes as (select null::text as sku, '{}'::text[] as codes where false)`;
  return Prisma.sql`
    with ${headerCtes}, batch_items as materialized (select unnest(${batch}::text[]) as ref_key),
    movements as materialized (
      select r.date::date as day, ${movementStore} as store_key, l.nomenklatura_key as sku,
        coalesce(nullif(nullif(l.harakteristika_key, ''), ${EMPTY_GUID}), '') as characteristic,
        l.kolichestvo::float8 as qty, l.summa::float8 as revenue, coalesce(l.kolichestvo, 0) > 0 as positive
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date >= ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      union all
      select r.date::date, ${movementStore}, l.nomenklatura_key,
        coalesce(nullif(nullif(l.harakteristika_key, ''), ${EMPTY_GUID}), ''),
        -abs(l.kolichestvo)::float8, -abs(l.summa)::float8, false
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date >= ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
    ),
    daily_sales as (
      select day, store_key, sku, characteristic,
        case when bool_or(qty is null) then null else sum(qty) end::float8 as qty,
        case when bool_or(revenue is null) then null else sum(revenue) end::float8 as revenue,
        bool_or(positive) as positive
      from movements group by day, store_key, sku, characteristic
    ),
    sales_series as (
      select store_key, sku, characteristic,
        jsonb_agg(jsonb_build_array(to_char(day, 'YYYY-MM-DD'), qty, revenue, positive) order by day) as days
      from daily_sales group by store_key, sku, characteristic
    ),
    stock as (
      select b.balance_period::date as day, ${stockStore} as store_key, b.nomenklatura_key as sku,
        coalesce(nullif(nullif(b.harakteristika_key, ''), ${EMPTY_GUID}), '') as characteristic,
        case when bool_or(b.kolichestvo_balance is null) then null else sum(b.kolichestvo_balance) end::float8 as qty
      from ${balances} b left join warehouse_map w on w.ref_key = b.sklad_key
      where b.balance_period >= ${stockFrom}::timestamp and b.balance_period <= ${params.to}::timestamp
        and b.balance_period = date_trunc('day', b.balance_period)
        and ${itemCondition(Prisma.sql`b.nomenklatura_key`)}
        and ${storeCondition(stockStore)} and ${scopeWarehouse(Prisma.sql`b.sklad_key`)}
      group by 1, 2, 3, 4
      having sum(b.kolichestvo_balance) <> 0 or bool_or(b.kolichestvo_balance is null)
    ),
    stock_series as (
      select store_key, sku, characteristic,
        jsonb_agg(jsonb_build_array(to_char(day, 'YYYY-MM-DD'), qty) order by day) as days
      from stock group by store_key, sku, characteristic
    ),
    prior_movements as (
      select ${movementStore} as store_key, l.nomenklatura_key as sku,
        max(r.date::date) filter (where l.kolichestvo > 0) as day
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date < ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      group by 1, 2
      ${priorReturnSeed}
    ),
    last_sales as (
      select store_key, sku, max(day) as day from prior_movements group by store_key, sku
    ),
    first_stock as (
      select ${stockStore} as store_key, b.nomenklatura_key as sku, min(b.balance_period)::date as day
      from ${balances} b left join warehouse_map w on w.ref_key = b.sklad_key
      where b.balance_period <= ${params.to}::timestamp and b.kolichestvo_balance > 0
        and ${itemCondition(Prisma.sql`b.nomenklatura_key`)}
        and ${storeCondition(stockStore)} and ${scopeWarehouse(Prisma.sql`b.sklad_key`)}
      group by 1, 2
    ),
    ${costCtes}
    ${stockEntryCtes}
    ordered as (
      select ${orderStore} as store_key, l.nomenklatura_key as sku, d.date as at, d.ref_key,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo) end::float8 as qty,
        d.data_postupleniya::date as delivery
      from ${orders} d join ${orderLines} l on l."_parent_ref_key" = d.ref_key
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted = true and d.deletion_mark is not true and d.zakryt is not true
        and d.date < ${params.to}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(orderStore)} and ${scopeWarehouse(Prisma.sql`d.sklad_key`)}
      group by 1, 2, 3, 4, 6
    ),
    received as (
      select d.zakaz_postavschiku_key as order_key, l.nomenklatura_key as sku, d.date as at,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo) end::float8 as qty
      from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key
      where d.posted = true and d.deletion_mark is not true and d.date < ${params.to}::timestamp
        and d.zakaz_postavschiku_key in (select ref_key from ordered)
        and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
      group by 1, 2, 3
    ),
    ${barcodeCte}
    select jsonb_build_object(
      'stock', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, days)) from stock_series), '[]'::jsonb),
      'sales', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, days)) from sales_series), '[]'::jsonb),
      'costs', coalesce((select jsonb_agg(jsonb_build_array(priority, store_key, sku, characteristic, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), price) order by priority, store_key, sku, characteristic, at) from costs), '[]'::jsonb),
      'stockEntryEvidence', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, transitions)) from stock_entry_evidence), '[]'::jsonb),
      'orders', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), ref_key, qty, to_char(delivery, 'YYYY-MM-DD'))) from ordered), '[]'::jsonb),
      'receipts', coalesce((select jsonb_agg(jsonb_build_array(order_key, sku, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), qty)) from received), '[]'::jsonb),
      'lastSales', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(day, 'YYYY-MM-DD'))) from last_sales), '[]'::jsonb),
      'firstStock', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(day, 'YYYY-MM-DD'))) from first_stock), '[]'::jsonb),
      'barcodes', coalesce((select jsonb_agg(jsonb_build_array(sku, codes)) from recorded_barcodes), '[]'::jsonb)
    ) as data
  `;
}

async function queryPacket<T>(db: SourceClient, query: Prisma.Sql): Promise<T> {
  const rows = await db.$queryRaw<{ data: T }[]>(query);
  if (!rows[0]?.data) throw new Error("Источник отчёта оборачиваемости не вернул данные");
  return rows[0].data;
}

type NormalizedTurnoverRequest = TurnoverRequest & {
  comparisonFrom: string; comparisonTo: string; store: string[]; storeScope: "retail" | "all"; excludeZero: boolean; includeIncomplete: boolean; category: string[]; mode: "quantity" | "money" | "both";
  groupBy: "sku" | "store" | "category" | "brand" | "day"; horizon: 7 | 14 | 30;
  risk: "all" | "no-sales" | "overstock" | "deficit" | "stagnant";
  sort: "turnover" | "stock-cost" | "no-movement" | "sales-decline" | "name";
  profile: "summary" | "full" | "sample"; norms: TurnoverPolicy;
};
type DailyFact = { quantity: number | null; cost: number | null; revenue: number | null; positive: boolean };
type StockValue = { quantity: number | null; cost: number | null; stockCostFromEntry?: true };
type CostPoint = { at: number; price: number | null };
type Pair = {
  key: string; store: string; sku: string; item: Item; unit: string; unitToken: string;
  category: string | null; categoryName: string; brand: string | null; brandName: string;
  rootGroupKey: string | null; rootGroupName: string;
  storeName: string; norms: TurnoverNorms; minimum: number | null;
  stock: Map<string, StockValue>; sales: Map<string, DailyFact>; positiveDates: string[];
  firstStock: string | null; orders: OrderFact[]; barcodes: string[];
};

function categoryAncestors(item: Item, items: Map<string, Item>) {
  const ancestors: string[] = [];
  const seen = new Set<string>([item.key]);
  let parent = cleanKey(item.parent);
  while (parent && !seen.has(parent) && ancestors.length < 64) {
    ancestors.push(parent);
    seen.add(parent);
    parent = cleanKey(items.get(parent)?.parent);
  }
  return ancestors;
}

function minimumForStore(item: Item, storeName: string): number | null {
  const name = storeName.toLocaleLowerCase("ru");
  let key: string | null = null;
  if (name.includes("усол")) key = "usolka";
  else if (name.includes("сатпа")) key = "satpaeva";
  else if (name.includes("горьк")) key = "gorkogo";
  else if (name.includes("шахт")) key = "shahter";
  else if (name.includes("пивовар") || name.includes("пивзавод")) key = "pivzavod";
  else if (name.includes("бухар")) key = "buhar";
  else if (name.includes("толст")) key = "tolstogo";
  else if (name.includes("астан")) key = "astana";
  else if (/мира\s*104/.test(name)) key = "mira104";
  else if (/мира\s*86/.test(name)) key = "mira86";
  // Only a confirmed numeric norm for a mapped store is a quantity.
  const value = numberOrNull(key ? item.minimums[key] : null);
  return value !== null && value >= 0 ? value : null;
}

function mergeDaily(target: Map<string, TurnoverDailyRow>, days: TurnoverDailyRow[]) {
  for (const day of days) {
    const key = `${day.date}\u0000${day.unitKey ?? day.unit}`;
    const existing = target.get(key);
    if (!existing) { target.set(key, { ...day }); continue; }
    existing.quantity = existing.quantity === null || day.quantity === null ? null : existing.quantity + day.quantity;
    existing.stockCost = existing.stockCost === null || day.stockCost === null ? null : existing.stockCost + day.stockCost;
    if (day.stockCostFromEntry) existing.stockCostFromEntry = true;
    existing.salesQty = existing.salesQty === null || day.salesQty === null ? null : existing.salesQty + day.salesQty;
    existing.salesCost = existing.salesCost === null || day.salesCost === null ? null : existing.salesCost + day.salesCost;
    existing.revenue = existing.revenue === null || day.revenue === null ? null : existing.revenue + day.revenue;
  }
}

function aggregateDaily(rows: TurnoverRow[]): TurnoverDailyRow[] {
  const days = new Map<string, TurnoverDailyRow>();
  for (const row of rows) mergeDaily(days, row.daily);
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date) || a.unit.localeCompare(b.unit, "ru"));
}

function isZeroTurnoverRow(row: TurnoverRow, mode: "quantity" | "money" | "both"): boolean {
  if (!row.daily.length) return false;
  const checkQuantity = mode !== "money";
  const checkMoney = mode !== "quantity";
  return row.daily.every((day) =>
    (!checkQuantity || (day.quantity === 0 && day.salesQty === 0))
    && (!checkMoney || (day.stockCost === 0 && day.salesCost === 0 && day.revenue === 0)));
}

function aggregateRows(rows: TurnoverRow[], key: string, name: string, days: number, params: NormalizedTurnoverRequest, idleMembers: boolean, dailyOverride?: TurnoverDailyRow[], retainAudit = false): TurnoverRow {
  const first = rows[0]!;
  const same = <K extends keyof TurnoverRow>(property: K) => rows.every((row) => row[property] === first[property]);
  const sum = (property: "openingQty" | "closingQty" | "openingCost" | "closingCost" | "excessQty" | "deficitQty" | "recommendedOrderQty" | "openOrderQty") =>
    sumNullable(rows.map((row) => row[property]));
  const sales = (values: TurnoverSales[], denominator: number) => turnoverSales(
    sumNullable(values.map((value) => value.quantity)), sumNullable(values.map((value) => value.cost)),
    sumNullable(values.map((value) => value.revenue)), denominator
  );
  const daily = dailyOverride ?? aggregateDaily(rows);
  const averageQty = chronologicalStock(daily, day => day.quantity).average;
  const averageCost = chronologicalStock(daily, day => day.stockCost).average;
  const periodSales = sales(rows.map((row) => row.periodSales), Math.max(1, days - 1));
  const comparisonSales = sales(rows.map((row) => row.comparisonSales), Math.max(1, days - 1));
  const qtyRatio = turnoverRatios(periodSales.quantity, averageQty, days);
  const costRatio = turnoverRatios(periodSales.cost, averageCost, days);
  const windows = first.windows.map((window, index): TurnoverWindow => {
    const current = sales(rows.map((row) => row.windows[index]!.sales), window.days);
    const previous = sales(rows.map((row) => row.windows[index]!.previousSales), window.days);
    return { ...window, sales: current, previousSales: previous,
      quantityChange: salesChange(current.quantity, previous.quantity), costChange: salesChange(current.cost, previous.cost) };
  });
  const closingQty = sum("closingQty");
  const velocity = windows.find((window) => window.days === params.horizon)!.sales.averageDailyQty;
  const recommendationGroups = new Map<string, { count: number; action: string }>();
  for (const row of rows) for (const recommendation of row.recommendations) {
    const group = recommendationGroups.get(recommendation.code);
    if (group) group.count++; else recommendationGroups.set(recommendation.code, { count: 1, action: recommendation.action });
  }
  const lastDates = rows.map((row) => row.lastSaleDate).filter((date): date is string => date !== null).sort();
  const costs = rows.map((row) => row.costCoveragePct);
  const deliveries = rows.map((row) => row.nextDeliveryDate).filter((date): date is string => date !== null).sort();
  const openingCost = sum("openingCost");
  const closingCost = sum("closingCost");
  return {
    key, name, sku: same("sku") ? first.sku : null, article: same("article") ? first.article : null,
    barcodes: rows.length === 1 ? first.barcodes : [],
    storeKey: same("storeKey") ? first.storeKey : null, storeName: same("storeName") ? first.storeName : "Все выбранные магазины",
    warehouseKey: same("warehouseKey") ? first.warehouseKey : null, warehouseName: same("warehouseName") ? first.warehouseName : "Все выбранные склады",
    categoryKey: same("categoryKey") ? first.categoryKey : null, categoryName: same("categoryName") ? first.categoryName : "Несколько категорий",
    rootGroupKey: same("rootGroupKey") ? first.rootGroupKey : null,
    rootGroupName: same("rootGroupKey") ? first.rootGroupName : "Несколько групп",
    brandKey: same("brandKey") ? first.brandKey : null, brandName: same("brandName") ? first.brandName : "Несколько брендов", unit: first.unit,
    openingQty: sum("openingQty"), closingQty, averageQty, openingCost, closingCost, averageCost,
    ...(averageUsesEntry(averageCost, daily) ? { stockCostFromEntry: true } : {}),
    ...(openingCost !== null && rows.some(row => row.openingCostFromEntry) ? { openingCostFromEntry: true } : {}),
    ...(closingCost !== null && rows.some(row => row.closingCostFromEntry) ? { closingCostFromEntry: true } : {}),
    ...(idleMembers && closingQty !== null && closingQty > 0 ? { idleStock: true as const } : {}),
    periodSales, comparisonSales, quantityChange: salesChange(periodSales.quantity, comparisonSales.quantity),
    costChange: salesChange(periodSales.cost, comparisonSales.cost), windows,
    turnoverQty: qtyRatio.coefficient, turnoverQtyDays: qtyRatio.days,
    turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days,
    stockDays: closingQty !== null && velocity !== null && velocity > 0 ? closingQty / velocity : null,
    lastSaleDate: lastDates.at(-1) ?? null, daysWithoutMovement: rows.length === 1 ? first.daysWithoutMovement : null,
    noSalesHistory: rows.every((row) => row.noSalesHistory), observedDays: daily.filter((day) => day.quantity !== null).length,
    expectedDays: days, outOfStockDays: daily.every((day) => day.quantity !== null) ? daily.filter((day) => day.quantity! <= 0).length : null,
    costCoveragePct: costs.some((cost) => cost === null) ? null : costs.reduce<number>((total, cost) => total + cost!, 0) / rows.length,
    excessQty: sum("excessQty"), deficitQty: sum("deficitQty"), recommendedOrderQty: sum("recommendedOrderQty"), openOrderQty: sum("openOrderQty"),
    nextDeliveryDate: deliveries[0] ?? null,
    stagnantCost: {
      d30: sumNullable(rows.map((row) => row.stagnantCost.d30)),
      d60: sumNullable(rows.map((row) => row.stagnantCost.d60)),
      d90: sumNullable(rows.map((row) => row.stagnantCost.d90))
    },
    risks: [...new Set(rows.flatMap((row) => row.risks))],
    recommendations: [
      { code: "aggregate-advisory", action: "Рассматривать решения по отдельным SKU и магазинам",
        reason: `${rows.length} строк SKU/магазин. Риски — объединение признаков, количества заказа и излишка — суммы в одной учётной единице; нормативы не применяются повторно к общему запасу.` },
      ...[...recommendationGroups].map(([code, value]) => ({ code, action: value.action, reason: `Правило сработало у ${value.count} из ${rows.length} строк SKU/магазин; причины доступны в детализации по SKU.` }))
    ], daily: retainAudit ? daily : []
  };
}

const PIECE_TOTAL_KEY = "unit:pieces";

type Atom = TurnoverRow | TurnoverPreviewRow;
type TotalInputs = Pick<TurnoverRow, "comparisonSales" | "excessQty" | "deficitQty" | "recommendedOrderQty" |
  "openOrderQty" | "stagnantCost" | "costCoveragePct">;
type PreviewInputs = TotalInputs & { velocity: number | null };

function buildTurnoverTotals(
  visibleAtomic: Atom[], unitByRow: ReadonlyMap<string, string>, dailyByUnit: ReadonlyMap<string, TurnoverDailyRow>,
  pieceUnitKeys: ReadonlySet<string>, params: NormalizedTurnoverRequest, inputs: (row: Atom) => TurnoverRow | PreviewInputs
): TurnoverTotals {
  const addDay = (target: Map<string, TurnoverDailyRow>, day: TurnoverDailyRow, quantityCompatible: boolean, label: string, key?: string) => {
    const existing = target.get(day.date);
    if (!existing) {
      target.set(day.date, {
        ...day, unit: label, unitKey: key,
        quantity: quantityCompatible ? sumNullable([day.quantity]) : null,
        stockCost: sumNullable([day.stockCost]), salesQty: quantityCompatible ? sumNullable([day.salesQty]) : null,
        salesCost: sumNullable([day.salesCost]), revenue: sumNullable([day.revenue])
      });
      return;
    }
    existing.quantity = quantityCompatible ? sumNullable([existing.quantity, day.quantity]) : null;
    existing.stockCost = sumNullable([existing.stockCost, day.stockCost]);
    if (day.stockCostFromEntry) existing.stockCostFromEntry = true;
    existing.salesQty = quantityCompatible ? sumNullable([existing.salesQty, day.salesQty]) : null;
    existing.salesCost = sumNullable([existing.salesCost, day.salesCost]);
    existing.revenue = sumNullable([existing.revenue, day.revenue]);
  };
  const splitStores = params.profile === "summary" && params.groupBy === "sku" && params.sort === "name";
  const retainDaily = params.profile === "sample" || splitStores;
  const days = dayCount(params.from, params.to);
  const denominator = Math.max(1, days - 1);
  const total = (members: Atom[], quantityCompatible: boolean, label: string | null, daily: TurnoverDailyRow[]): TurnoverTotal => {
    daily.sort((left, right) => left.date.localeCompare(right.date));
    const sum = (get: (row: Atom) => number | null) => members.length ? sumNullable(members.map(get)) : null;
    const quantity = (get: (row: Atom) => number | null) => quantityCompatible ? sum(get) : null;
    const sales = (get: (row: Atom) => TurnoverSales) => turnoverSales(
      quantity((row) => get(row).quantity), sum((row) => get(row).cost), sum((row) => get(row).revenue), denominator
    );
    const periodSales = sales(row => row.periodSales);
    const comparisonSales = sales(row => inputs(row).comparisonSales);
    const averageQty = quantityCompatible ? chronologicalStock(daily, day => day.quantity).average : null;
    const averageCost = chronologicalStock(daily, day => day.stockCost).average;
    const quantityRatio = turnoverRatios(periodSales.quantity, averageQty, days);
    const costRatio = turnoverRatios(periodSales.cost, averageCost, days);
    const closingQty = quantity((row) => row.closingQty);
    const velocity = quantity(row => {
      const data = inputs(row);
      return "velocity" in data ? data.velocity : data.windows.find(window => window.days === params.horizon)?.sales.averageDailyQty ?? null;
    });
    const stockDays = closingQty !== null && velocity !== null && velocity > 0 ? closingQty / velocity : null;
    const openingCost = sum((row) => row.openingCost);
    const closingCost = sum((row) => row.closingCost);
    return {
      unit: label, daily: retainDaily ? daily : [],
      openingQty: quantity((row) => row.openingQty), closingQty, averageQty,
      openingCost, closingCost, averageCost,
      ...(averageUsesEntry(averageCost, daily) ? { stockCostFromEntry: true } : {}),
      ...(openingCost !== null && members.some(row => row.openingCostFromEntry) ? { openingCostFromEntry: true } : {}),
      ...(closingCost !== null && members.some(row => row.closingCostFromEntry) ? { closingCostFromEntry: true } : {}),
      periodSales, comparisonSales, quantityChange: salesChange(periodSales.quantity, comparisonSales.quantity),
      costChange: salesChange(periodSales.cost, comparisonSales.cost),
      turnoverQty: quantityRatio.coefficient, turnoverQtyDays: quantityRatio.days,
      turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days,
      stockDays: stockDays !== null && Number.isFinite(stockDays) ? stockDays : null,
      excessQty: quantity((row) => inputs(row).excessQty), deficitQty: quantity((row) => inputs(row).deficitQty),
      recommendedOrderQty: quantity((row) => inputs(row).recommendedOrderQty), openOrderQty: quantity((row) => inputs(row).openOrderQty),
      stagnantCost: {
        d30: sum((row) => inputs(row).stagnantCost.d30), d60: sum((row) => inputs(row).stagnantCost.d60), d90: sum((row) => inputs(row).stagnantCost.d90)
      }
    };
  };
  function scope(members: Atom[], sourceDays: ReadonlyMap<string, TurnoverDailyRow>) {
    const groups = new Map<string, { unit: string; rows: Atom[]; daily: TurnoverDailyRow[] }>();
    let unknownUnit = false;
    for (const row of members) {
      const token = unitByRow.get(row.key)!;
      if (token.startsWith("unknown:")) { unknownUnit = true; continue; }
      const key = pieceUnitKeys.has(token) ? PIECE_TOTAL_KEY : token;
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else groups.set(key, { unit: key === PIECE_TOTAL_KEY ? "шт" : row.unit, rows: [row], daily: [] });
    }
    const unitKey = !unknownUnit && groups.size === 1 ? groups.keys().next().value : undefined;
    const label = unitKey === undefined ? null : groups.get(unitKey)!.unit;
    const daily = new Map<string, TurnoverDailyRow>();
    const pieces = label === null ? groups.get(PIECE_TOTAL_KEY) : undefined;
    const pieceDaily = pieces ? new Map<string, TurnoverDailyRow>() : undefined;
    for (const day of sourceDays.values()) {
      addDay(daily, day, label !== null, label ?? "Разные или неизвестные единицы", unitKey);
      if (label === null && day.unitKey) {
        if (pieceDaily && pieceUnitKeys.has(day.unitKey)) addDay(pieceDaily, day, true, "шт", PIECE_TOTAL_KEY);
        else groups.get(day.unitKey)?.daily.push(day);
      }
    }
    if (pieces && pieceDaily) pieces.daily = [...pieceDaily.values()];
    return {
      overall: total(members, label !== null, label, [...daily.values()]),
      byUnit: label !== null ? [] : [...groups].map(([key, group]) => ({
        ...total(group.rows, true, group.unit, group.daily), unitKey: key
      })).sort((left, right) => left.unit!.localeCompare(right.unit!, "ru") || left.unitKey.localeCompare(right.unitKey))
    };
  }
  const reportTotals = scope(visibleAtomic, dailyByUnit);
  const byStore: TurnoverTotals["byStore"] = [];
  if (splitStores) {
    const storeRows = new Map<string | null, Atom[]>();
    for (const row of visibleAtomic) {
      const members = storeRows.get(row.storeKey);
      if (members) members.push(row); else storeRows.set(row.storeKey, [row]);
    }
    for (const [storeKey, members] of storeRows) {
      const daily = new Map<string, TurnoverDailyRow>();
      for (const row of members) mergeDaily(daily, row.daily);
      const { overall: total, byUnit } = scope(members, daily);
      byStore.push({ storeKey, total, byUnit });
    }
  }
  return { ...reportTotals, byStore };
}

/** Every turnover input that needs a certified day: retail sales, receipts and the daily closing stock. */
const CERTIFIED_TURNOVER_TABLES = [
  "document_otchet_o_roznichnyh_prodazhah", "document_chek_kkm", "accumulation_register_tovary_na_skladah_balance"
] as const;

/**
 * Exclusive end of the contiguous history certified for every turnover input, or
 * null without a ready ledger. Stock certified through D means closing snapshots
 * up to Balance(D), which is exactly the snapshot an exclusive end D needs.
 */
export function certifiedTurnoverEnd(readiness: Awaited<ReturnType<typeof getReloadReadiness>>): string | null {
  if (readiness.status !== "ready") return null;
  const ends = CERTIFIED_TURNOVER_TABLES.map((table) => readiness.sources.find((source) => source.table === table)?.verifiedThrough ?? null);
  return ends.some((end) => end === null) ? null : ends.sort()[0]!;
}

// Require coverage of the retained goods parts, not just the document
// headers. The supplier receipt ledger uses its table name as the source key.
const IDLE_STOCK_SOURCES = [
  { key: "retail", entity: "Document_ОтчетОРозничныхПродажах", tables: [
    "document_otchet_o_roznichnyh_prodazhah", "document_otchet_o_roznichnyh_prodazhah_tovary",
    "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"
  ] },
  { key: "receipts", entity: "Document_ЧекККМ", tables: ["document_chek_kkm", "document_chek_kkm_tovary"] },
  { key: "document_postuplenie_tovarov", entity: "Document_ПоступлениеТоваров",
    tables: ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"] }
] as const;

type DateInterval = { from: string; to: string };

function verifiedEntryIntervals(
  readiness: ReloadReadinessState, spec: { key: string; entity: string; tables: readonly string[] }, kind: "dated" | "balance"
): DateInterval[] {
  const entry = readiness.coverageSources.find(({ source }) => source.key === spec.key);
  if (!entry || entry.source.entity !== spec.entity || entry.source.kind !== kind || entry.source.unavailable
    || !entry.source.floor || !spec.tables.every(table => entry.source.tables.includes(table))) return [];
  const ranges: DateInterval[] = [];
  for (const interval of entry.intervals) {
    const from = interval.from < entry.source.floor ? entry.source.floor : interval.from;
    if (from >= interval.to) continue;
    const last = ranges.at(-1);
    if (!last || from > last.to) ranges.push({ from, to: interval.to });
    else if (interval.to > last.to) last.to = interval.to;
  }
  return ranges;
}

function dateIsVerified(date: string, ranges: readonly DateInterval[]) {
  return ranges.some(interval => interval.from <= date && date < interval.to);
}

function averageUsesEntry(average: number | null, days: readonly TurnoverDailyRow[]) {
  return average !== null && days.some(day => day.stockCostFromEntry && day.stockCost !== null && day.stockCost > 0);
}

function resolveTurnoverPeriod(
  query: z.output<typeof turnoverQuerySchema>, readiness: ReloadReadinessState
): { params: NormalizedTurnoverRequest; requestedTo: string | null } {
  // Only an automatically derived comparison can follow a shortened period.
  const certifiedEnd = certifiedTurnoverEnd(readiness);
  const standardLayout = isStandardTurnoverLayout(query);
  const to = certifiedEnd && query.to > certifiedEnd && !query.comparisonTo
    && dayCount(query.from, certifiedEnd) >= (standardLayout ? 2 : 1) ? certifiedEnd : query.to;
  return {
    params: {
      ...query, to,
      comparisonFrom: query.comparisonFrom ?? shiftDate(query.from, -dayCount(query.from, to)),
      comparisonTo: query.comparisonTo ?? query.from
    },
    requestedTo: to === query.to ? null : query.to
  };
}

type Output = { kind: "report" | "detail"; rows: TurnoverRow[] } | { kind: "preview"; rows: TurnoverPreviewRow[] };
type ReportWith<O extends Output> = Omit<TurnoverReport, "rows"> & { rows: O["rows"] };

export async function getTurnoverReport(request: TurnoverRequest, reloadReader = getReloadReadiness): Promise<TurnoverReport> {
  return loadTurnoverReport(request, reloadReader, { kind: "report", rows: [] as TurnoverRow[] });
}

export async function getTurnoverPreview(request: TurnoverRequest, reloadReader = getReloadReadiness): Promise<TurnoverPreview> {
  return loadTurnoverReport(request, reloadReader, { kind: "preview", rows: [] as TurnoverPreviewRow[] });
}

function previewRow(row: TurnoverRow): TurnoverPreviewRow {
  // Copy the compact accessor itself, not the expanded days or a closure over
  // the full row (which would keep all windows and recommendation text alive).
  const daily = Object.getOwnPropertyDescriptor(row, "daily")!;
  const result: TurnoverPreviewRow = {
      key: row.key, name: row.name, sku: row.sku, article: row.article,
      storeKey: row.storeKey, storeName: row.storeName, categoryName: row.categoryName, unit: row.unit,
      rootGroupKey: row.rootGroupKey, rootGroupName: row.rootGroupName,
      noSalesHistory: row.noSalesHistory, idleStock: row.idleStock, openingQty: row.openingQty, closingQty: row.closingQty,
      averageQty: row.averageQty, openingCost: row.openingCost, closingCost: row.closingCost,
      averageCost: row.averageCost, periodSales: row.periodSales, turnoverQty: row.turnoverQty,
      ...(row.stockCostFromEntry ? { stockCostFromEntry: true } : {}),
      ...(row.openingCostFromEntry ? { openingCostFromEntry: true } : {}),
      ...(row.closingCostFromEntry ? { closingCostFromEntry: true } : {}),
      turnoverQtyDays: row.turnoverQtyDays, turnoverCost: row.turnoverCost,
      turnoverCostDays: row.turnoverCostDays, stockDays: row.stockDays, risks: row.risks,
      daily: daily.value,
      primaryAction: row.recommendations[0]?.action ?? null
  };
  if (daily.get) Object.defineProperty(result, "daily", daily);
  return result;
}

async function loadTurnoverReport<O extends Output>(request: TurnoverRequest, reloadReader: typeof getReloadReadiness, output: O): Promise<ReportWith<O>> {
  const query = turnoverQuerySchema.parse(request);
  const readiness = await reloadReader();
  const { params, requestedTo } = resolveTurnoverPeriod(query, readiness);
  return buildBoundReport(params, requestedTo, readiness, output, reloadReader);
}

async function buildBoundReport<O extends Output>(
  params: NormalizedTurnoverRequest, requestedTo: string | null, readiness: ReloadReadinessState,
  output: O, reader: typeof getReloadReadiness
): Promise<ReportWith<O>> {
  const report = await prisma.$transaction(
    db => buildTurnoverReport(params, requestedTo, readiness, output, db),
    { isolationLevel: "RepeatableRead", timeout: 600_000 }
  ).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010"
      && ["42P01", "42703", "3F000"].includes(String(error.meta?.code))) {
      const detail = String(error.meta?.message ?? "Отсутствует обязательная таблица или колонка источника").slice(0, 500);
      throw Object.assign(new Error(`Источник отчёта оборачиваемости недоступен: ${detail}`, { cause: error }), { statusCode: 503 });
    }
    throw error;
  });
  // A cached read can return the pre-query generation for a full second.
  const latest = await (reader === getReloadReadiness ? readReloadReadiness() : reader());
  if (latest.binding !== readiness.binding) {
    throw Object.assign(new Error("Во время формирования отчёта изменилось поколение данных. Сформируйте отчёт заново."), { statusCode: 409 });
  }
  return report;
}

async function buildTurnoverReport<O extends Output>(
  params: NormalizedTurnoverRequest, requestedTo: string | null, readiness: ReloadReadinessState, output: O, db: SourceClient
): Promise<ReportWith<O>> {
  const sourceTo = params.to > params.comparisonTo ? params.to : params.comparisonTo;
  const period = { from: new Date(params.from), to: new Date(params.to) };
  const certifyIdleStock = IDLE_STOCK_SOURCES.every(({ key, entity, tables }) => {
    const ledger = readiness.coverageSources.find(({ source }) => source.key === key)?.source;
    return ledger?.entity === entity && ledger.kind === "dated" && !ledger.unavailable
      && tables.every((table) => ledger.tables.includes(table))
      && evaluateCoverage(readiness, key, period).status === "verified";
  });
  const standardQuantity = params.mode === "quantity" && isStandardTurnoverLayout(params);
  // The web preview adds valuation to the quantity population. Standard
  // quantity workbooks only need sales cost for their existing sales sheet.
  const includeStockCosts = params.mode !== "quantity";
  const includePreviewStockCosts = output.kind !== "report" && standardQuantity;
  const includeSalesCosts = params.mode !== "quantity" || standardQuantity;
  // A compatible predecessor ledger can lack the four retained columns.
  const includeStockEntry = (includeStockCosts || includePreviewStockCosts)
    && readiness.stockEntryCostAvailable === true && readiness.stockEntryCostBackfillVerified === true;
  const directory = await loadStoreDirectory(sourceTo, db);
  const storeIndex = buildPhysicalStoreIndex(directory.stores, directory.active);
  const requested = new Set(params.store.map((key) => storeIndex.bySource.get(key) ?? key));
  const selectedPhysical = params.store.length
    ? storeIndex.stores.filter((store) => requested.has(store.key))
    : params.storeScope === "all" ? storeIndex.stores : storeIndex.stores.filter((store) => store.retailActive);
  // A physical shop includes every source legal entity at its address, so
  // stock recorded under a non-selling duplicate is still counted.
  const sourceStoreKeys = selectedPhysical.flatMap((store) => store.sourceKeys);
  const searchKeys = params.search ? await searchItemKeys(params.search, db) : undefined;
  const sourceSql = (batch: string[] | null) => turnoverSourceQuery(params, searchKeys, sourceStoreKeys,
    certifyIdleStock, includeSalesCosts, includeStockEntry, readiness.stockEntryCostCoverage, batch);
  const source = await queryPacket<SourceContext>(db, sourceSql(null));
  const items = new Map(source.items.map((item) => [item.key, item]));
  const rootGroups = buildTurnoverRootGroups(items);
  const physicalWarehouses = source.warehouses
    .filter((warehouse) => warehouse.storeKey && sourceStoreKeys.includes(warehouse.storeKey)
      && isUsableWarehouse(warehouse.name))
    .map((warehouse) => ({ ...warehouse, storeKey: storeIndex.bySource.get(warehouse.storeKey!) ?? warehouse.storeKey }))
    .sort((left, right) => left.name.localeCompare(right.name, "ru") || left.key.localeCompare(right.key));
  const groups = new Map(source.groups.map((group) => [group.key, group.name]));
  const brands = new Map(source.brands.map((brand) => [brand.key, brand.name]));
  const units = turnoverUnitLabels(source.units.filter(({ key, name }) => name.trim() && name.trim() !== key)
    .map(({ key, name }) => ({ unitKey: key, unit: name })));
  // Only report totals treat duplicate piece references as interchangeable.
  const pieceUnitKeys = new Set<string>();
  for (const [key, name] of units) if (/^шт\.?$/iu.test(name.trim())) pieceUnitKeys.add(key);
  const snapshots = new Set(source.snapshots);
  const salesDays = new Map<string, Set<string>>();
  for (const [sourceStore, date] of source.salesDays) {
    const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
    const days = salesDays.get(store);
    if (days) days.add(date); else salesDays.set(store, new Set([date]));
  }
  const receiptDays = new Map<string, Set<string>>();
  for (const [sourceStore, date] of source.receiptDays) {
    const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
    const days = receiptDays.get(store);
    if (days) days.add(date); else receiptDays.set(store, new Set([date]));
  }
  const activityByStore = new Map<string | null, Set<string | null>>();
  const activityInNetwork = new Set<string | null>();
  if (certifyIdleStock) {
    const selectedStoreKeys = new Set(selectedPhysical.map(({ key }) => key));
    const recordActivity = (store: string | null, sku: string | null) => {
      if (store !== null && !selectedStoreKeys.has(store)) return;
      const recorded = activityByStore.get(store);
      if (recorded) recorded.add(sku); else activityByStore.set(store, new Set([sku]));
      activityInNetwork.add(sku);
    };
    for (const [rawSku, header, warehouse] of source.idleStockActivity) {
      const sku = cleanKey(rawSku);
      const headerStore = storeIndex.bySource.get(cleanKey(header) ?? UNKNOWN);
      const warehouseStore = storeIndex.bySource.get(cleanKey(warehouse) ?? UNKNOWN);
      // Conflicting store/warehouse references never pick one outlet and
      // manufacture a zero at the other. A wholly unresolved location may
      // belong to any selected store; an unresolved SKU may match any item.
      recordActivity(headerStore ?? warehouseStore ?? null, sku);
      if (headerStore && warehouseStore && headerStore !== warehouseStore) recordActivity(warehouseStore, sku);
    }
  }
  source.salesDays.length = source.receiptDays.length = source.idleStockActivity.length = 0;
  const unassignedActivity = activityByStore.get(null);
  const certifiedEmptyDays = new Map<string, boolean>();
  let receiptsWithoutRetailReport = false;
  const dateInstants = new Map<string, number>();
  const instantFor = (date: string) => {
    let at = dateInstants.get(date);
    if (at === undefined) { at = dayNumber(date); dateInstants.set(date, at); }
    return at;
  };
  let stockEntryMovementGap = false;
  const today = includeStockEntry ? businessToday() : "";
  const snapshotProof = includeStockEntry ? verifiedEntryIntervals(readiness, {
    key: "stock", entity: "AccumulationRegister_ТоварыНаСкладах",
    tables: ["accumulation_register_tovary_na_skladah_balance"]
  }, "balance") : [];
  const [retailProof, chequeProof, supplierProof] = IDLE_STOCK_SOURCES.map(spec =>
    includeStockEntry ? verifiedEntryIntervals(readiness, spec, "dated") : []);
  const historicalSupplierProof = new Map<string, DateInterval[]>();
  if (includeStockEntry) for (const { sku, from, toExclusive } of readiness.stockEntryHistoricalReceiptCoverage ?? []) {
    const interval = { from, to: toExclusive };
    const ranges = historicalSupplierProof.get(sku);
    if (ranges) ranges.push(interval); else historicalSupplierProof.set(sku, [interval]);
  }
  const coverageByClosingDate = new Map<string, { day: string; core: boolean; supplier: boolean }>();
  const calendarCache = new Map<string, string[]>();
  const followingDates = new Map<string, string>();
  const calendar = (from: string, to: string) => {
    const key = `${from}/${to}`;
    const cached = calendarCache.get(key);
    if (cached) return cached;
    const days = datesBetween(from, to);
    calendarCache.set(key, days);
    for (let index = 0; index < days.length; index++) followingDates.set(days[index]!, days[index + 1] ?? to);
    return days;
  };
  const stockAt = (pair: Pair, date: string): StockValue => snapshots.has(date)
    ? pair.stock.get(date) ?? { quantity: 0, cost: includeStockCosts || includePreviewStockCosts ? 0 : null }
    : { quantity: null, cost: null };
  const salesAt = (pair: Pair, date: string): DailyFact => {
    if (!salesDays.get(pair.store)?.has(date)) {
      // A closed-source zero needs both complete sources: a receipt without a
      // retail report may belong to an unclosed shift and is never a zero sale.
      if (receiptDays.get(pair.store)?.has(date)) receiptsWithoutRetailReport = true;
      else {
        let certified = certifiedEmptyDays.get(date);
        if (certified === undefined) {
          const window = { from: new Date(date), to: new Date(shiftDate(date, 1)) };
          certified = evaluateCoverage(readiness, "retail", window).status === "verified"
            && evaluateCoverage(readiness, "receipts", window).status === "verified";
          certifiedEmptyDays.set(date, certified);
        }
        if (certified) return { quantity: 0, cost: 0, revenue: 0, positive: false };
      }
      return { quantity: null, cost: null, revenue: null, positive: false };
    }
    return pair.sales.get(date) ?? { quantity: 0, cost: 0, revenue: 0, positive: false };
  };
  const rangeSales = (pair: Pair, from: string, to: string, denominator: number): TurnoverSales => {
    let quantity: number | null = 0, cost: number | null = 0, revenue: number | null = 0;
    for (const date of calendar(from, to)) {
      const day = salesAt(pair, date);
      quantity = quantity === null || day.quantity === null ? null : quantity + day.quantity;
      cost = cost === null || day.cost === null ? null : cost + day.cost;
      revenue = revenue === null || day.revenue === null ? null : revenue + day.revenue;
      if (quantity === null && cost === null && revenue === null) break;
    }
    return turnoverSales(quantity, cost, revenue, denominator);
  };
  // Only known catalog items are classified. Source-only keys keep their
  // existing fallback rows, and store/date coverage stays SKU-independent.
  const excludedSkus = new Set<string>();
  for (const item of source.items) {
    if (!item.folder && isExcludedTurnoverItem(item.name)) excludedSkus.add(item.key);
  }
  const search = params.search?.toLocaleLowerCase("ru");
  const consolidateStores = params.profile === "sample";
  const retainSkuAudit = Boolean(params.sku && items.get(params.sku)?.folder !== true);
  const retainReportDaily = params.profile === "full" || params.groupBy === "day";
  const reportDaily = new Map<string, TurnoverDailyRow>();
  const groupedDaily = new Map<string, Map<string, TurnoverDailyRow>>();
  const atomicRows: TurnoverRow[] = [];
  const standardHistory = params.profile === "summary" && params.groupBy === "sku" && params.sort === "name"
    ? new AtomicTurnoverCalendar(calendar(params.from, params.to)) : undefined;
  const compactPreview = standardHistory && output.kind === "preview"
    ? { rows: output.rows, inputs: new Map<TurnoverPreviewRow, PreviewInputs>() } : undefined;
  const inputs = (row: Atom) => "windows" in row ? row : compactPreview!.inputs.get(row)!;
  const transfers: TurnoverReport["transfers"] = [];
  let excludedIncompleteRows = 0;
  let missingPeriodSales = false, missingWindowSales = false, missingMoney = false;
  const idleNetworkSkus = new Set<string>();
  const categoryOptions = new Map<string, string>(source.items.filter((item) => item.folder).map((item) => [item.key, item.name]));
  for (const group of source.groups) categoryOptions.set(group.key, group.name);
  const brandOptions = new Map(source.brands.map((brand) => [brand.key, brand.name]));
  let missingBrand = false, missingUnit = false, unknownStore = false;
  const unitByRow = new Map<string, string>();
  const rollupKey = (row: TurnoverRow, token: string) => {
    if (consolidateStores) return row.sku!;
    const group = params.groupBy === "store" ? row.storeKey : params.groupBy === "category" ? row.categoryKey : row.brandKey;
    return `${params.groupBy}/${group ?? UNKNOWN}/${token}`;
  };

  function processBatch(factsBatch: FactBatch) {
    const costIndex = new Map<string, CostPoint[]>();
    for (const [priority, store, sku, characteristic, at, price] of factsBatch.costs) {
      const key = `${priority}\u0000${store}\u0000${sku}\u0000${characteristic}`;
      const parsedPrice = numberOrNull(price);
      const point = { at: Date.parse(`${at}Z`), price: parsedPrice !== null && parsedPrice > 0 ? parsedPrice : null };
      const history = costIndex.get(key);
      if (history) history.push(point); else costIndex.set(key, [point]);
    }
    factsBatch.costs.length = 0;
    const costAt = (store: string, sku: string, characteristic: string, at: number, inclusive: boolean): number | null | undefined => {
      for (let priority = 0; priority < 3; priority++) {
        const history = costIndex.get(`${priority}\u0000${priority === 2 ? UNKNOWN : store}\u0000${sku}\u0000${characteristic}`);
        if (!history) continue;
        let low = 0, high = history.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (history[middle]!.at < at || (inclusive && history[middle]!.at === at)) low = middle + 1;
          else high = middle;
        }
        // A newer unknown/zero price blocks reuse of an older positive price.
        if (low > 0) return history[low - 1]!.price;
      }
      return undefined;
    };
    const barcodeIndex = new Map(factsBatch.barcodes);
    const pairs = new Map<string, Pair>();
    const getPair = (store: string, sku: string): Pair => {
      const physicalKey = storeIndex.bySource.get(store) ?? store;
      const physical = storeIndex.byKey.get(physicalKey);
      const key = pairKey(physicalKey, sku);
      const existing = pairs.get(key);
      if (existing) return existing;
      const item = items.get(sku) ?? { key: sku, name: `Номенклатура ${sku}`, parent: null, folder: false,
        article: null, code: null, group: null, brand: null, unit: null, minimums: {} };
      const ancestors = categoryAncestors(item, items);
      const category = cleanKey(item.group) ?? ancestors[0] ?? null;
      const brand = cleanKey(item.brand);
      const unitKey = cleanKey(item.unit);
      const unitName = unitKey ? units.get(unitKey) : null;
      const unit = unitName ?? "Единица не указана";
      let norms = { ...params.norms.defaults };
      for (const ancestor of [...ancestors].reverse()) norms = { ...norms, ...params.norms.categories[ancestor] };
      if (category) norms = { ...norms, ...params.norms.categories[category] };
      else norms = { ...norms, ...params.norms.categories[UNKNOWN] };
      if (norms.staleDays > norms.criticalStaleDays || norms.excessDays > norms.stopDays) {
        throw new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["norms", "categories", category ?? UNKNOWN],
          message: "Унаследованные нормативы противоречат друг другу: критический порог ниже обычного" }]);
      }
      const storeName = physical?.name ?? (physicalKey === UNKNOWN ? "Магазин не указан" : `Магазин ${physicalKey}`);
      const rootGroup = rootGroups.get(sku);
      const pair: Pair = { key, store: physicalKey, sku, item, unit, unitToken: unitName ? unitKey! : `unknown:${sku}`,
        category, categoryName: category ? groups.get(category) ?? items.get(category)?.name ?? `Категория ${category}` : "Категория не указана",
        rootGroupKey: rootGroup?.key ?? null, rootGroupName: rootGroup?.name ?? "Без группы",
        brand, brandName: brand ? brands.get(brand) ?? `Бренд не найден (${brand})` : "Бренд не указан",
        storeName, norms, minimum: minimumForStore(item, storeName), stock: new Map(), sales: new Map(),
        positiveDates: [], firstStock: null, orders: [], barcodes: barcodeIndex.get(sku) ?? [] };
      pairs.set(key, pair);
      return pair;
    };
    // An explicitly selected SKU still has a meaningful unknown row before the
    // first source day. Seed only when facts are absent, so an exact SKU and a
    // text search over the same retail network use the same population.
    if (params.sku && source.selectedSkus.includes(params.sku) && !items.get(params.sku)?.folder && pairs.size === 0) {
      const selectedWarehouse = params.warehouse ? source.warehouses.find((warehouse) => warehouse.key === params.warehouse) : undefined;
      const warehousePhysical = selectedWarehouse
        ? storeIndex.byKey.get(storeIndex.bySource.get(selectedWarehouse.storeKey ?? UNKNOWN) ?? selectedWarehouse.storeKey ?? UNKNOWN)
        : undefined;
      const seedStores = params.store.length ? selectedPhysical : warehousePhysical ? [warehousePhysical] : selectedPhysical;
      for (const physical of seedStores) getPair(physical.sourceKeys[0] ?? UNKNOWN, params.sku);
      if (!seedStores.length) getPair(UNKNOWN, params.sku);
    }
    const entryPrices = new Map<string, Map<string, number>>();
    for (const [store, sku, characteristic, transitions] of factsBatch.stockEntryEvidence) {
      const prices = new Map<string, number>();
      let preceding = -Infinity;
      let entryPrice: string | null = null;
      let unitCost: number | null = null;
      for (const [date, fromZero, price] of transitions) {
        let coverage = coverageByClosingDate.get(date);
        if (!coverage) {
          const day = shiftDate(date, -1);
          coverage = { day, supplier: dateIsVerified(day, supplierProof!), core: day < today
            && dateIsVerified(day, snapshotProof) && dateIsVerified(date, snapshotProof)
            && dateIsVerified(day, retailProof!) && dateIsVerified(day, chequeProof!) };
          coverageByClosingDate.set(date, coverage);
        }
        if (!coverage.core || (!coverage.supplier && !dateIsVerified(coverage.day, historicalSupplierProof.get(sku) ?? []))) {
          stockEntryMovementGap = true;
          continue;
        }
        const at = instantFor(date);
        // A sparse omission is a break: missing snapshot, unknown or negative
        // component, invalid entry, or quantity not supported by the documents.
        if (fromZero) {
          entryPrice = price;
          unitCost = numberOrNull(price);
        } else if (at - preceding !== DAY || (price !== null && price !== entryPrice)) {
          entryPrice = null;
          unitCost = null;
        }
        preceding = at;
        if (unitCost !== null && unitCost > 0 && date >= params.from) prices.set(date, unitCost);
      }
      if (prices.size) entryPrices.set(`${store}\u0000${sku}\u0000${characteristic}`, prices);
    }
    factsBatch.stockEntryEvidence.length = 0;
    const valuedSalesAmount = (store: string, sku: string, characteristic: string, date: string, quantity: number | null) => {
      if (quantity === null || quantity === 0) return quantity;
      const unitCost = costAt(store, sku, characteristic, instantFor(date), true);
      if (unitCost === null || unitCost === undefined) return null;
      const amount = quantity * unitCost;
      return Number.isFinite(amount) ? amount : null;
    };
    for (const [store, sku, characteristic, facts] of factsBatch.stock) {
      const pair = getPair(store, sku);
      const entryPriceByDay = entryPrices.size ? entryPrices.get(`${store}\u0000${sku}\u0000${characteristic}`) : undefined;
      for (const [date, rawQuantity] of facts) {
        const quantity = numberOrNull(rawQuantity);
        // The preview only uses earlier stock snapshots for physical availability.
        let cost: number | null = null;
        let stockCostFromEntry = false;
        if (includeStockCosts || (includePreviewStockCosts && date >= params.from)) {
          if (quantity === null || quantity === 0) cost = quantity;
          else {
            const official = costAt(store, sku, characteristic, instantFor(date), false);
            const fallback = official === undefined && quantity > 0 ? entryPriceByDay?.get(date) : undefined;
            const price = official === undefined ? fallback : official;
            const amount = price === null || price === undefined ? null : quantity * price;
            if (amount !== null && Number.isFinite(amount)) {
              cost = amount;
              stockCostFromEntry = fallback !== undefined;
            }
          }
        }
        const existing = pair.stock.get(date);
        if (existing) {
          existing.quantity = sumNullable([existing.quantity, quantity]);
          existing.cost = sumNullable([existing.cost, cost]);
          if (stockCostFromEntry) existing.stockCostFromEntry = true;
        } else {
          pair.stock.set(date, { quantity, cost, ...(stockCostFromEntry ? { stockCostFromEntry: true as const } : {}) });
        }
      }
    }
    factsBatch.stock.length = 0;
    entryPrices.clear();
    for (const [store, sku, characteristic, facts] of factsBatch.sales) {
      const pair = getPair(store, sku);
      let days = salesDays.get(store);
      if (!days) { days = new Set(); salesDays.set(store, days); }
      for (const [date, rawQuantity, rawRevenue, positive] of facts) {
        const quantity = numberOrNull(rawQuantity);
        const revenue = numberOrNull(rawRevenue);
        const cost = includeSalesCosts ? valuedSalesAmount(store, sku, characteristic, date, quantity) : null;
        const existing = pair.sales.get(date);
        pair.sales.set(date, existing ? { quantity: sumNullable([existing.quantity, quantity]), cost: sumNullable([existing.cost, cost]),
          revenue: sumNullable([existing.revenue, revenue]), positive: existing.positive || positive } : { quantity, cost, revenue, positive });
        days.add(date);
      }
    }
    factsBatch.sales.length = 0;
    costIndex.clear();
    for (const order of factsBatch.orders) getPair(order[0], order[1]).orders.push(order);
    factsBatch.orders.length = 0;
    // Full prior history seeds the observed assortment, even when a SKU is now
    // absent from every sparse snapshot. Grouping never changes this population.
    for (const [store, sku, date] of factsBatch.lastSales) {
      const pair = getPair(store, sku);
      if (date) pair.positiveDates.push(date);
    }
    for (const [store, sku, date] of factsBatch.firstStock) getPair(store, sku).firstStock = shiftDate(date, -1);
    factsBatch.lastSales.length = 0;
    factsBatch.firstStock.length = 0;
    for (const pair of pairs.values()) {
      for (const [date, sale] of pair.sales) if (sale.positive) pair.positiveDates.push(date);
      pair.positiveDates.sort();
    }
    const received = new Map<string, ReceiptFact[]>();
    for (const receipt of factsBatch.receipts) {
      const key = pairKey(receipt[0], receipt[1]);
      const group = received.get(key);
      if (group) group.push(receipt); else received.set(key, [receipt]);
    }
    const uncertifiedIdleSkus = new Set<string>();
    const makeRow = (pair: Pair, from: string, to: string, comparisonFrom: string, comparisonTo: string): TurnoverRow => {
      const dates = calendar(from, to);
      const days = dates.length;
      const opening = stockAt(pair, from);
      const closing = stockAt(pair, to);
      const periodRow = from === params.from && to === params.to;
      const storeActivity = activityByStore.get(pair.store);
      let idleMember = certifyIdleStock && periodRow && closing.quantity !== null
        && !unassignedActivity?.has(null) && !unassignedActivity?.has(pair.sku)
        && !storeActivity?.has(null) && !storeActivity?.has(pair.sku);
      const daily: TurnoverDailyRow[] = [];
      let exposure = 0, valued = 0, unknownExposure = false;
      for (let index = 0; index < dates.length; index++) {
        const date = dates[index]!;
        const stock = stockAt(pair, followingDates.get(date)!);
        const sale = salesAt(pair, date);
        if (idleMember && (sale.quantity !== 0 || pair.sales.has(date))) idleMember = false;
        daily.push({ date, unit: pair.unit, unitKey: pair.unitToken, quantity: stock.quantity, stockCost: stock.cost,
          ...(stock.stockCostFromEntry ? { stockCostFromEntry: true } : {}),
          salesQty: sale.quantity, salesCost: sale.cost, revenue: sale.revenue,
          weight: days === 1 ? 1 : index === 0 || index === days - 1 ? 0.5 : 1 });
        for (const [quantity, cost] of [[stock.quantity, stock.cost], [sale.quantity, sale.cost]]) {
          if (quantity === null) unknownExposure = true;
          else { exposure += Math.abs(quantity!); if (cost !== null) valued += Math.abs(quantity!); }
        }
      }
      if (params.profile === "sample" && certifyIdleStock && periodRow && !idleMember) uncertifiedIdleSkus.add(pair.sku);
      const averageQty = chronologicalStock(daily, day => day.quantity).average;
      const averageCost = chronologicalStock(daily, day => day.stockCost).average;
      const periodSales = rangeSales(pair, from, to, Math.max(1, days - 1));
      const comparisonSales = rangeSales(pair, comparisonFrom, comparisonTo, Math.max(1, days - 1));
      // A summary file has no 7/14/30 sheet; risks still need 14 days and the
      // selected horizon. Full exports retain all three comparable windows.
      const windowLengths = params.profile === "summary" || params.profile === "sample"
        ? [...new Set<7 | 14 | 30>([14, params.horizon])].sort((a, b) => a - b)
        : [7, 14, 30] as const;
      const windows = windowLengths.map((length): TurnoverWindow => {
        const current = { from: shiftDate(to, -length), to };
        const previous = { from: shiftDate(to, -2 * length), to: current.from };
        const sales = rangeSales(pair, current.from, current.to, length);
        const previousSales = rangeSales(pair, previous.from, previous.to, length);
        return { days: length, current, previous, sales, previousSales,
          quantityChange: salesChange(sales.quantity, previousSales.quantity), costChange: salesChange(sales.cost, previousSales.cost) };
      });
      const horizon = windows.find((window) => window.days === params.horizon)!;
      const dailyQuantity = horizon.sales.averageDailyQty;
      const stockDays = closing.quantity !== null && dailyQuantity !== null && dailyQuantity > 0 ? closing.quantity / dailyQuantity : null;
      const positiveDates = pair.positiveDates;
      let lastSaleDate: string | null = null;
      for (let index = positiveDates.length - 1; index >= 0; index--) if (positiveDates[index]! < to) { lastSaleDate = positiveDates[index]!; break; }
      const daysWithoutMovement = lastSaleDate ? Math.max(0, dayCount(lastSaleDate, shiftDate(to, -1))) : null;
      const stockAgeDays = pair.firstStock && pair.firstStock < to ? Math.max(0, dayCount(pair.firstStock, shiftDate(to, -1))) : null;
      let openOrderQty: number | null = 0;
      let nextDeliveryDate: string | null = null;
      for (const order of pair.orders) {
        if (order[2].slice(0, 10) >= to) continue;
        const receiptValues = (received.get(pairKey(order[3], pair.sku)) ?? []).filter((receipt) => receipt[2].slice(0, 10) < to).map((receipt) => numberOrNull(receipt[3]));
        const receiptQty = sumNullable(receiptValues);
        const orderedQty = numberOrNull(order[4]);
        const remaining = orderedQty === null || receiptQty === null ? null : Math.max(0, orderedQty - receiptQty);
        openOrderQty = sumNullable([openOrderQty, remaining]);
        const delivery = order[5] && order[5] >= "0002-01-01" ? order[5] : null;
        if (remaining !== null && remaining > 0 && delivery && (!nextDeliveryDate || delivery < nextDeliveryDate)) nextDeliveryDate = delivery;
      }
      const availabilityComplete = calendar(horizon.previous.from, horizon.current.to)
        .every((date) => { const stock = stockAt(pair, shiftDate(date, 1)); return stock.quantity !== null && stock.quantity > 0; });
      const risk = evaluateTurnoverRisks({
        closingQty: closing.quantity, closingCost: closing.cost, stockDays, periodQuantity: periodSales.quantity,
        recentQuantity: horizon.sales.quantity,
        sales14Quantity: windows.find((window) => window.days === 14)?.sales.quantity ?? null, dailyQuantity,
        change: horizon.quantityChange, availabilityComplete, daysWithoutMovement, noSalesHistory: lastSaleDate === null,
        stockAgeDays, openOrderQty, nextDeliveryDate, minimumStock: pair.minimum, asOf: shiftDate(to, -1)
      }, pair.norms);
      const quantityRatio = turnoverRatios(periodSales.quantity, averageQty, days);
      const costRatio = turnoverRatios(periodSales.cost, averageCost, days);
      const observedDays = daily.filter((day) => day.quantity !== null).length;
      const warehouse = params.warehouse ? source.warehouses.find((value) => value.key === params.warehouse) : null;
      return {
        key: `${pair.key}/${from}/${to}`, name: pair.item.name, sku: pair.sku, article: pair.item.article,
        barcodes: pair.barcodes, storeKey: pair.store === UNKNOWN ? null : pair.store, storeName: pair.storeName,
        warehouseKey: params.warehouse ?? null, warehouseName: warehouse?.name ?? (params.warehouse ? `Склад ${params.warehouse}` : "Все склады"),
        categoryKey: pair.category, categoryName: pair.categoryName, brandKey: pair.brand, brandName: pair.brandName, unit: pair.unit,
        rootGroupKey: pair.rootGroupKey, rootGroupName: pair.rootGroupName,
        openingQty: opening.quantity, closingQty: closing.quantity, averageQty, openingCost: opening.cost, closingCost: closing.cost, averageCost,
        ...(averageUsesEntry(averageCost, daily) ? { stockCostFromEntry: true } : {}),
        ...(opening.cost !== null && opening.stockCostFromEntry ? { openingCostFromEntry: true } : {}),
        ...(closing.cost !== null && closing.stockCostFromEntry ? { closingCostFromEntry: true } : {}),
        ...(idleMember && closing.quantity !== null && closing.quantity > 0 ? { idleStock: true as const } : {}),
        periodSales, comparisonSales, quantityChange: salesChange(periodSales.quantity, comparisonSales.quantity),
        costChange: salesChange(periodSales.cost, comparisonSales.cost), windows,
        turnoverQty: quantityRatio.coefficient, turnoverQtyDays: quantityRatio.days,
        turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days, stockDays, lastSaleDate, daysWithoutMovement,
        noSalesHistory: lastSaleDate === null, observedDays, expectedDays: days,
        outOfStockDays: observedDays === days ? daily.filter((day) => day.quantity! <= 0).length : null,
        costCoveragePct: unknownExposure ? null : exposure > 0 ? Math.min(100, valued / exposure * 100) : 100,
        openOrderQty, nextDeliveryDate, ...risk, daily
      };
    };
    const selectedPairs = [...pairs.values()].filter((pair) => !excludedSkus.has(pair.sku)
      && (!search || [pair.item.name, pair.item.article ?? "", pair.item.code ?? "", pair.sku, ...pair.barcodes]
        .some((value) => value.toLocaleLowerCase("ru").includes(search))));
    for (const pair of selectedPairs) {
      if (pair.category) categoryOptions.set(pair.category, pair.categoryName);
      if (pair.brand) brandOptions.set(pair.brand, pair.brandName); else missingBrand = true;
      missingUnit ||= pair.unit.startsWith("Единица не указана");
      unknownStore ||= pair.store === UNKNOWN;
    }
    const batchRows: TurnoverRow[] = [];
    const collect = (pair: Pair, row: TurnoverRow, eligible: boolean, networkIdle: boolean) => {
      if (params.excludeZero && !row.idleStock && !(networkIdle && row.closingQty !== 0) && isZeroTurnoverRow(row, params.mode)) return;
      missingPeriodSales ||= row.periodSales.quantity === null;
      missingWindowSales ||= row.windows.some(window => window.sales.quantity === null || window.previousSales.quantity === null);
      if (!standardQuantity) missingMoney ||= row.periodSales.cost === null || row.averageCost === null;
      if (!params.includeIncomplete && !eligible) {
        if (params.risk === "all" || row.risks.includes(params.risk)) excludedIncompleteRows++;
        return;
      }
      if (params.risk === "all" || row.risks.includes(params.risk)) {
        mergeDaily(reportDaily, row.daily);
        if (consolidateStores || params.groupBy === "store" || params.groupBy === "category" || params.groupBy === "brand") {
          const key = rollupKey(row, pair.unitToken);
          let days = groupedDaily.get(key);
          if (!days) { days = new Map(); groupedDaily.set(key, days); }
          mergeDaily(days, row.daily);
        }
      }
      const keepDaily = !consolidateStores && (params.auditGroup === row.key
        || (params.profile === "full" && retainSkuAudit)
        || Boolean(standardHistory));
      if (!keepDaily) row.daily = [];
      else if (standardHistory) standardHistory.retain(row, row.daily);
      unitByRow.set(row.key, pair.unitToken);
      batchRows.push(row);
    };
    if (!consolidateStores) {
      for (const pair of selectedPairs) {
        const row = makeRow(pair, params.from, params.to, params.comparisonFrom, params.comparisonTo);
        collect(pair, row, includeTurnoverRow(row, params), false);
      }
    } else {
      // Certify and admit a network SKU before committing any of its stores to totals.
      // Buffer daily rows for just one SKU, including offsets at stores with negative stock.
      const members = new Map<string, Pair[]>();
      for (const pair of selectedPairs) {
        const group = members.get(pair.sku);
        if (group) group.push(pair); else members.set(pair.sku, [pair]);
      }
      for (const [sku, pairs] of members) {
        const rows = pairs.map(pair => makeRow(pair, params.from, params.to, params.comparisonFrom, params.comparisonTo));
        const idle = certifyIdleStock && !uncertifiedIdleSkus.has(sku) && !activityInNetwork.has(null)
          && !activityInNetwork.has(sku) && rows.reduce((n, row) => n + (row.closingQty ?? 0), 0) > 0;
        if (idle) idleNetworkSkus.add(sku);
        const eligible = rows.map(row => includeTurnoverRow(row, params));
        const active = rows.some((row, i) => !row.idleStock && eligible[i]
          && (params.risk === "all" || row.risks.includes(params.risk)));
        rows.forEach((row, i) => collect(pairs[i]!, row, idle || (active && eligible[i]!), idle));
      }
    }
    // SKU partitions are disjoint and contain all stores of each item. Resolve
    // transfers before dropping the workbook-only fields of preview rows.
    if (params.profile !== "sample") {
      const planned = planTurnoverTransfers(params.includeIncomplete ? batchRows : riskFiltered(batchRows));
      if (planned.length) {
        const transferRows = new Map<string, TurnoverRow>();
        for (const row of batchRows) transferRows.set(`${row.storeKey}\u0000${row.sku}\u0000${row.unit}`, row);
        for (const transfer of planned) {
          transfers.push(transfer);
          for (const store of [transfer.fromStoreKey, transfer.toStoreKey]) {
            const row = transferRows.get(`${store}\u0000${transfer.sku}\u0000${transfer.unit}`);
            if (row) row.recommendations.push({ code: "transfer", action: "Рассмотреть межфилиальное перемещение",
              reason: `${transfer.fromStoreName} → ${transfer.toStoreName}: ${transfer.quantity.toFixed(3)} ${transfer.unit}; альтернатива закупке, ограничена излишком отправителя и потребностью получателя с учётом открытых заказов.` });
          }
        }
      }
    }
    for (const row of batchRows) {
      if (!compactPreview) { atomicRows.push(row); continue; }
      const preview = previewRow(row);
      compactPreview.rows.push(preview);
      compactPreview.inputs.set(preview, {
        comparisonSales: row.comparisonSales, excessQty: row.excessQty, deficitQty: row.deficitQty,
        recommendedOrderQty: row.recommendedOrderQty, openOrderQty: row.openOrderQty, costCoveragePct: row.costCoveragePct,
        stagnantCost: row.stagnantCost, velocity: row.windows.find(window => window.days === params.horizon)!.sales.averageDailyQty
      });
    }
  }

  function riskFiltered<R extends Atom>(rows: R[]): R[] {
    const risk = params.risk;
    return risk === "all" ? rows : rows.filter(row => row.risks.includes(risk));
  }
  for (let offset = 0; offset < source.batchSkus.length; offset += FACT_BATCH_SKUS) {
    const keys = source.batchSkus.slice(offset, offset + FACT_BATCH_SKUS);
    processBatch(await queryPacket<FactBatch>(db, sourceSql(keys)));
  }
  const visibleFull = riskFiltered(atomicRows);
  let rows: TurnoverRow[];
  if (params.groupBy === "sku" && !consolidateStores) rows = visibleFull;
  else if (params.groupBy === "day") {
    rows = [];
  } else {
    const grouped = new Map<string, { name: string; rows: TurnoverRow[] }>();
    for (const row of visibleFull) {
      const name = consolidateStores ? row.name : params.groupBy === "store" ? row.storeName : params.groupBy === "category" ? row.categoryName : row.brandName;
      const key = rollupKey(row, unitByRow.get(row.key)!);
      const group = grouped.get(key);
      if (group) group.rows.push(row); else grouped.set(key, { name, rows: [row] });
    }
    rows = [...grouped].map(([key, group]) => {
      const row = aggregateRows(group.rows, consolidateStores ? `sample\u0000${key}/${params.from}/${params.to}` : key,
        group.name, dayCount(params.from, params.to), params,
        consolidateStores && idleNetworkSkus.has(key),
        [...groupedDaily.get(key)!.values()].sort((a, b) => a.date.localeCompare(b.date)),
        consolidateStores || retainSkuAudit || params.auditGroup === key);
      if (consolidateStores && !params.warehouse) row.warehouseName = "Все склады";
      return row;
    });
  }
  const sortValue = (row: TurnoverRow): number | null => params.sort === "stock-cost" ? row.closingCost
    : params.sort === "no-movement" ? row.daysWithoutMovement
    : params.sort === "sales-decline" ? row.quantityChange.pct
    : params.mode === "money" ? row.turnoverCost : row.turnoverQty;
  rows.sort((a, b) => {
    if (params.sort === "name") return params.groupBy === "sku"
      ? compareTurnoverPresentationRows(a, b, params.profile !== "sample")
      : a.name.localeCompare(b.name, "ru") || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    const left = sortValue(a), right = sortValue(b);
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    if (left !== null && right !== null && left !== right) return (params.sort === "stock-cost" || params.sort === "no-movement") ? right - left : left - right;
    return a.name.localeCompare(b.name, "ru") || a.key.localeCompare(b.key);
  });
  const allAtoms: Atom[] = compactPreview?.rows ?? atomicRows;
  // Name sorting used to sort the visible atomic array in place. Keep that
  // order for additions (also in the unfiltered summary) down to the last bit.
  const visiblePreview = compactPreview && riskFiltered(compactPreview.rows)
    .sort((a, b) => compareTurnoverPresentationRows(a, b, true));
  const visibleAtomic = visiblePreview ?? visibleFull;
  const displayRows = visiblePreview ?? rows;
  const totals = buildTurnoverTotals(visibleAtomic, unitByRow, reportDaily, pieceUnitKeys, params, inputs);
  if (includePreviewStockCosts) missingMoney = visibleAtomic.some(row => row.averageCost === null || row.periodSales.cost === null);
  const expectedDates = calendar(params.from, params.to);
  const missingStockDates = expectedDates.filter((date) => !snapshots.has(shiftDate(date, 1)));
  const observedDays = expectedDates.length - missingStockDates.length;
  const warningSet = new Set<string>();
  if (!certifyIdleStock) warningSet.add("Нельзя подтвердить отсутствие продаж, возвратов и закупок: за выбранный период загрузка розничных отчётов, чеков или поступлений не полностью проверена.");
  if (!params.includeIncomplete) {
    if (!standardQuantity) warningSet.add("Итоги рассчитаны по включённым товарам и магазинам. В выборку входят и остатки без продаж и закупок. Нерассчитанные значения не заменены нулями.");
    if (excludedIncompleteRows) warningSet.add(`Исключено строк без полного расчёта: ${excludedIncompleteRows}. Включите строки без полного расчёта, чтобы проверить исходные данные.`);
  }
  if (!allAtoms.length) warningSet.add("Фильтрам не соответствуют наблюдаемые остатки, продажи или открытые заказы; отсутствие строк не доказывает нулевые продажи до начала доступной истории.");
  if (params.auditGroup && !displayRows.some((row) => row.key === params.auditGroup)) warningSet.add("Строка запрошенного дневного аудита не найдена в текущем составе отчёта; сформируйте отчёт заново.");
  if (requestedTo) {
    const day = (value: string) => value.split("-").reverse().join(".");
    warningSet.add(`Период сокращён до последнего загруженного и проверенного дня ${day(shiftDate(params.to, -1))}: дни ${day(params.to)}–${day(shiftDate(requestedTo, -1))} ещё не завершены или не загружены, по ним нет отчётов о продажах и снимков остатков.`);
  }
  if (missingStockDates.length) warningSet.add(`Нет обязательных дневных снимков: ${missingStockDates.length} из ${expectedDates.length}. Средние остатки и зависимые коэффициенты недоступны, снимки не переносятся вперёд.`);
  if (!snapshots.has(params.from)) warningSet.add("Нет снимка точно на начало периода; начальные остатки неизвестны.");
  if (missingPeriodSales) warningSet.add("Не во все дни выбранного периода есть проведённый розничный отчёт магазина либо подтверждение пустого дня по отчётам и чекам; продажи соответствующих строк — н/д, а не ноль.");
  if (!standardQuantity && missingWindowSales) warningSet.add("Часть окон 7/14/30 дней не покрыта историей розничных отчётов; сравнение этих окон недоступно.");
  if (receiptsWithoutRetailReport) warningSet.add("В части дней есть проведённые чеки, но нет розничного отчёта магазина (возможна незакрытая смена); продажи этих дней неизвестны, не заменены нулём и не смешаны с чеками.");
  if (missingMoney) warningSet.add("Часть денежных показателей недоступна из-за пропусков снимков или учётных цен. Нулевая, отрицательная или пустая цена не считается бесплатным товаром и не заменяется более старой ценой.");
  if (stockEntryMovementGap) warningSet.add("Оценка по оприходованию ограничена: для части связанных остатков не подтверждена полнота снимков, розничных отчётов, чеков ККМ или поступлений.");
  const entryCoverage = readiness.stockEntryCostCoverage;
  if (includeStockEntry && entryCoverage && (params.from < entryCoverage.from || params.to > entryCoverage.toExclusive)) {
    warningSet.add(`Проверенная история оприходования ограничена периодом [${entryCoverage.from}, ${entryCoverage.toExclusive}); за его пределами резервная оценка запаса не применяется.`);
  }
  if (!standardQuantity && (!source.brands.length || missingBrand)) warningSet.add("Справочник брендов не заполнен или привязки отсутствуют. Бренд по названию товара не угадывается.");
  if (missingUnit) warningSet.add("У части SKU нет подтверждённой базовой единицы. Такие SKU не суммируются между собой и не участвуют в перемещениях.");
  if (visibleAtomic.length && totals.overall.unit === null) warningSet.add("Общее количество, количественные коэффициенты и дни запаса не рассчитаны: в отборе разные или неизвестные базовые единицы. Денежные суммы не зависят от единиц.");
  if (!standardQuantity) {
    if (params.norms.defaults.highStockCost === null) warningSet.add("Денежный порог высокого запаса по умолчанию не задан; правило замораживания средств применимо только к категориям с явно заданным порогом.");
    warningSet.add("Себестоимость продаж — оценка количества по учётной цене на начало дня, а не подтверждённый бухгалтерский COGS; розничная выручка не участвует в коэффициенте.");
    warningSet.add("Исторические статусы заказов не версионируются: учтены текущие незакрытые проведённые заказы, созданные до даты отчёта, за вычетом проведённых к той дате поступлений.");
    warningSet.add("Штрихкоды получены из проведённых чеков до конца периода; это наблюдаемые значения, не полный справочник карточек товара.");
  }
  const optionSort = (values: TurnoverOption[]) => values.sort((a, b) => a.name.localeCompare(b.name, "ru") || a.key.localeCompare(b.key));
  categoryOptions.set(UNKNOWN, "Категория не указана");
  brandOptions.set(UNKNOWN, "Бренд не указан");
  const stockCost = allAtoms.length ? sumNullable(allAtoms.map(row => row.closingCost))
    : !excludedIncompleteRows && snapshots.has(params.to) ? 0 : null;
  const costCoverages = allAtoms.map(row => inputs(row).costCoveragePct);
  const sumFrozen = (threshold: "d30" | "d60" | "d90") => allAtoms.length
    ? sumNullable(allAtoms.map((row) => inputs(row).stagnantCost[threshold])) : !excludedIncompleteRows && snapshots.has(params.to) ? 0 : null;
  if (output.kind === "preview") output.rows = visiblePreview ?? rows.map(previewRow);
  else output.rows = rows;
  return {
    params, comparison: { from: params.comparisonFrom, to: params.comparisonTo, days: expectedDates.length }, norms: params.norms,
    rows: output.rows, daily: retainReportDaily ? [...reportDaily.values()].sort((a, b) => a.date.localeCompare(b.date) || a.unit.localeCompare(b.unit, "ru")) : [], transfers,
    totals, excludedIncompleteRows, populationFiltered: params.includeIncomplete ? undefined : true,
    summary: {
      rowCount: params.groupBy === "day" ? reportDaily.size : output.rows.length,
      totalRowCount: allAtoms.length, skuCount: new Set(allAtoms.map((row) => row.sku)).size,
      stockCost,
      ...(stockCost !== null && allAtoms.some(row => row.closingCostFromEntry) ? { stockCostFromEntry: true } : {}),
      noSalesCount: allAtoms.filter((row) => row.risks.includes("no-sales")).length,
      overstockCount: allAtoms.filter((row) => row.risks.includes("overstock")).length,
      deficitCount: allAtoms.filter((row) => row.risks.includes("deficit")).length,
      stagnantCount: allAtoms.filter((row) => row.risks.includes("stagnant")).length,
      frozen30Cost: sumFrozen("d30"), frozen60Cost: sumFrozen("d60"), frozen90Cost: sumFrozen("d90"),
      costCoveragePct: !costCoverages.length ? null : costCoverages.some((value) => value === null) ? null
        : costCoverages.reduce<number>((total, value) => total + value!, 0) / costCoverages.length,
      stockCoveragePct: observedDays / expectedDates.length * 100
    },
    options: {
      stores: optionSort([
        ...storeIndex.stores.filter((store) => params.storeScope === "all" || store.retailActive
          || selectedPhysical.some((selected) => selected.key === store.key)).map(({ key, name }) => ({ key, name })),
        ...(unknownStore ? [{ key: UNKNOWN, name: "Магазин не указан" }] : [])
      ]),
      warehouses: physicalWarehouses,
      categories: optionSort([...categoryOptions].map(([key, name]) => ({ key, name }))),
      brands: optionSort([...brandOptions].map(([key, name]) => ({ key, name }))),
      skus: optionSort(source.items.filter((item) => !item.folder && !excludedSkus.has(item.key))
        .map((item) => ({ key: item.key, name: `${item.name}${item.article ? ` · ${item.article}` : ""}` })))
    },
    coverage: {
      firstStockDate: source.bounds.firstStock, lastStockDate: source.bounds.lastStock,
      firstSalesDate: source.bounds.firstSales, lastSalesDate: source.bounds.lastSales,
      missingStockDates, observedDays, expectedDays: expectedDates.length, requestedTo
    },
    methodology: [
      "Период API [from,to), правая граница исключена; даты — сохранённые календарные даты 1С без пересчёта часового пояса. Текущий остаток означает конец выбранного периода, не сегодняшний остаток.",
      "Снимок на следующую полночь — конец предыдущего рабочего дня. Начало и конец периода — точные снимки from и to. Средний остаток — взвешенное среднее только положительных дневных закрытий: крайние даты имеют вес ½, остальные — 1. При единственном закрытии вес 1. Пропуск делает результат неизвестным. SKU, отсутствующий в существующем сетевом снимке, имеет нулевой остаток.",
      "Продажи и возвраты — строки проведённых неудалённых отчётов о розничных продажах. Возвраты уменьшают количество и розничную сумму один раз, независимо от записанного знака. Перемещения, списания и корректировки не считаются продажами, но уже отражены в остатках.",
      "День без розничного отчёта считается нулевым только при проверенной полной загрузке розничных отчётов и чеков за этот день и отсутствии проведённых чеков физического магазина. Чеки при отсутствии отчёта могут означать незакрытую смену: такой день остаётся н/д. Непроверенные, текущие и будущие дни не превращаются в нули.",
      "Среднедневные продажи за произвольный период делятся на max(1,N−1). Оперативные окна делятся на настоящие 7/14/30 календарных дней; предыдущее окно той же длины непосредственно предшествует текущему. Процент при нулевой/отрицательной базе не рассчитывается.",
      "Учётная стоимость: исторический активный регистр точного магазина/SKU/характеристики → документ установки этого магазина → явно общий документ без магазина. Цена выбирается отдельно для каждой даты; другие магазины, будущие цены и закупочные оценки не используются. Последняя неположительная/пустая цена означает отсутствие стоимости, а не возврат к более старой цене.",
      "Для дневных продаж применяется последняя цена не позже начала дня; внутридневная более поздняя цена не попадает в ранние продажи. Для закрытия применяется последняя цена строго до следующей полуночи. Количество × цена — сопоставимая оценка по учётной цене, не фактическая стоимость партий. Выручка показана отдельно в исходных суммах 1С, с содержащимся в них НДС.",
      ...(includeStockEntry ? ["Остаток «по оприходованию» оценивается только без применимой учётной записи. Проведённый неудалённый документ точного исходного магазина, SKU и характеристики подтверждает переход от наблюдаемого нуля. Далее остаток не может превышать подтверждённое количество по одной цене за вычетом известных продаж. Пропуск или непроверенная полнота снимков и движений, отрицательная составляющая, неизвестная или конфликтующая цена, неподтверждённое движение, возврат и поступление прерывают оценку до нового подтверждённого перехода. Это оценка по снимкам и документам, а не подтверждённый учёт партий и не цена продаж."] : []),
      "Количество группируется по базовой единице 1С, а не по её отображаемому названию. Литры, килограммы и штуки не складываются.",
      "Магазин — физическая точка: ключи catalog_magaziny с одинаковым точным адресом от «г.» объединяются, остатки и продажи юридических лиц суммируются, а себестоимость каждого исходного ключа применяется до объединения. По умолчанию retail-охват включает только физические магазины с проведёнными розничными отчётами; офисы и отделы доступны явно через storeScope=all. Склад по умолчанию — склад выбранного магазина; удалённые и помеченные «не использовать» склады исключены.",
      "excludeZero удаляет строку только тогда, когда все дневные остатки и продажи равны точному нулю за весь период в выбранном режиме. Пропуски, null и нулевая продажа при ненулевом остатке не считаются нулевой строкой.",
      "По умолчанию в отбор входят строки с полным расчётом и товары с положительным конечным остатком без продаж, возвратов и закупок за проверенный период. Закупка — проведённое поступление товара, а не заказ поставщику. Дни оборота при нулевых продажах не определены. includeIncomplete=true дополнительно возвращает прочие строки с недоступными значениями.",
      "Классификация — текущая товарная группа карточки, иначе ближайшая папка номенклатуры; фильтр категории-папки включает потомков, конкретный SKU отбирается по точной ссылке. Нормативы наследуются от родительских папок к ближайшей категории. Историческая классификация и бренды из названий не восстанавливаются.",
      "Дни без движения считаются до последнего дня выбранного периода по последней положительной продаже SKU в конкретном магазине за всю доступную историю; возвраты её не обновляют. При полном отсутствии продаж возраст без движения ограничен первой наблюдаемой положительной доступностью SKU.",
      "Дни запаса = конечный остаток / среднедневные нетто-продажи выбранного горизонта. Цель 30 дней — редактируемое прикладное значение, не норма 1С. Целевое количество = max(спрос × max(целевые дни, известный срок поставки), известный минимум карточки); открытые заказы вычитаются из заказа. Нулевой наблюдаемый спрос не создаёт заказ только ради минимума. Денежный порог и срок поставки неизвестны, пока явно не заданы; минимум карточки используется лишь при подтверждённом сопоставлении магазина с нормативным полем 1С.",
      "Риски и решения консультативны. Падение спроса и стабильность требуют положительных остатков на всех дневных закрытиях обоих окон. Открытые заказы уменьшают рекомендуемый заказ; срок поставки расширяет целевой горизонт, если задан. Дата ожидаемой поставки берётся из документа заказа и может быть просрочена.",
      "Перемещения — тот же SKU и подтверждённая единица между разными магазинами; общий объём ограничен излишком донора и потребностью получателя после открытых заказов. Заказы и остатки не изменяются.",
      "Итоговые денежные значения неизвестны, если неизвестен любой материальный компонент; отсутствующие данные не заменены нулями. Покрытие стоимости строки — доля абсолютного количества известных дневных остатков/продаж с ценой; сводное покрытие — среднее процентов строк, без сложения разных физических единиц.",
      "Счётчики рисков и суммы сводки относятся к SKU/магазинам после фильтров измерений и поиска, до фильтра риска и группировки. Количество видимых строк — после группировки. Групповые коэффициенты пересчитаны из сумм; риски и рекомендации групп — сводка атомарных правил, не новая классификация суммы.",
      "Общий итог и итоги магазинов относятся ко всему отбору после фильтров, независимо от страницы. Средний остаток пересчитывается по суммарным дневным остаткам соответствующего отбора; коэффициент равен продажам, делённым на средний остаток. Количества суммируются только для одной известной базовой единицы. Пустой отбор не подтверждает нулевую историю.",
      "В профиле sample каждая строка — один SKU: дневные количества, денежные остатки и продажи объединены по всем выбранным магазинам и складам; средние и коэффициенты пересчитаны из объединённых значений. Разные SKU и их учётные единицы не смешиваются. rows.daily сохраняется для всех товаров, а общий daily не дублируется.",
      "В аналитических профилях общий daily передаёт дневные значения выбранной совокупности и фильтра риска раздельно по единицам. В группировке по дням основной лист Excel использует только daily; rows пуст, окна 7/14/30 по каждой отдельной дате не формируются. В остальных аналитических группировках подробный rows.daily передаётся при выборе конкретного SKU либо только для строки с точным ключом auditGroup при неизменных применённых фильтрах и группировке."
    ],
    warnings: [...warningSet], generatedAt: new Date().toISOString()
  };
}

export async function getTurnoverOptions(): Promise<TurnoverOptions> {
  const directory = await loadStoreDirectory();
  const index = buildPhysicalStoreIndex(directory.stores, directory.active);
  const retailStores = index.stores.filter((store) => store.retailActive);
  const retailSources = new Set(retailStores.flatMap((store) => store.sourceKeys));
  const rows = await prisma.$queryRaw<{ data: Pick<TurnoverOptions, "warehouses" | "categories" | "brands"> }[]>`
    select jsonb_build_object(
      'warehouses', coalesce((
        select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key),
          'storeKey', nullif(nullif(max_key, ''), ${EMPTY_GUID})) order by coalesce(description, ref_key))
        from (
          select ref_key, max(description) as description, max(nullif(magazin_key, '')) as max_key
          from ${table("catalog_sklady")} where deletion_mark is not true group by ref_key
        ) w
      ), '[]'::jsonb),
      'categories', coalesce((
        select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(name, ref_key)) order by coalesce(name, ref_key))
        from (
          select ref_key, max(name) as name from (
            select ref_key, max(description) as name from ${table("catalog_tovarnye_gruppy")} group by ref_key
            union all
            select ref_key, max(description) as name from ${table("catalog_nomenklatura")}
            where is_folder = true group by ref_key
          ) c group by ref_key
        ) c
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
    categories: rows[0].data.categories,
    brands: rows[0].data.brands
  };
}

export async function getTurnoverRow(request: TurnoverRequest, reloadReader = getReloadReadiness): Promise<TurnoverRowDetail> {
  const query = turnoverQuerySchema.parse(request);
  const auditGroup = query.auditGroup;
  if (!auditGroup) throw Object.assign(new Error("Укажите строку отчёта"), { statusCode: 400 });
  const readiness = await reloadReader();
  const { params, requestedTo } = resolveTurnoverPeriod(query, readiness);
  let requestedStores = new Set(params.store);
  if (params.groupBy === "sku" && params.profile !== "sample" && params.store.length) {
    const directory = await loadStoreDirectory(params.to);
    const index = buildPhysicalStoreIndex(directory.stores, directory.active);
    requestedStores = new Set(params.store.map((key) => index.bySource.get(key) ?? key));
  }
  let scoped = params;
  if (params.groupBy === "sku") {
    const suffix = `/${params.from}/${params.to}`;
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
  const report = await buildBoundReport(scoped, requestedTo, readiness, { kind: "detail", rows: [] as TurnoverRow[] }, reloadReader);
  const row = report.rows.find(candidate => candidate.key === auditGroup);
  if (!row) throw Object.assign(new Error("Строка не найдена. Сформируйте отчёт заново."), { statusCode: 404 });
  return { row, generatedAt: report.generatedAt };
}
