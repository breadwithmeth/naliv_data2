import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../config.js";
import { ReportUnavailableError } from "../lib/http.js";
import { prisma } from "../prisma.js";
import {
  evaluateTurnoverRisks, exactSalesChange, exactTurnoverRatios, exactTurnoverSales, hasTurnoverAmount, includeTurnoverRow,
  isStandardTurnoverLayout, planTurnoverTransfers, sumNullable
} from "./turnover-domain.js";
import {
  ZERO_AMOUNT, addTurnoverAmounts, amountNumber, chronologicalTurnoverStock, decimalAmount, getTurnoverAmount,
  multiplyTurnoverAmounts, subtractTurnoverAmounts, sumTurnoverAmounts, turnoverAmounts, type Decimal
} from "./turnover-decimal.js";
import { type PhysicalStoreIndex, buildPhysicalStoreIndex, isUsableWarehouse, type StoreDirectoryEntry
} from "./turnover-stores.js";
import { idleWindowVerdict, previousCalendarWindows } from "./turnover-scope-totals.js";
import { businessToday, evaluateCoverage, getReloadReadiness, readReloadReadiness, type ReloadReadinessState } from "./reload-readiness.js";
import { buildPriceStores, certifyTurnoverPriceSources, loadPriceDirectory, loadPriceFacts } from "./turnover-price-source.js";
import type { TurnoverPriceCertificate } from "./turnover-price-proof.js";
import { Valuation, type PriceKind, type PriceStore } from "./turnover-valuation.js";
import { buildTurnoverCatalogScope, cleanKey, EMPTY_GUID, UNKNOWN } from "./turnover-catalog.js";
import { AtomicTurnoverCalendar } from "./turnover-history.js";
import { buildTurnoverRootGroups, compareTurnoverPresentationRows, turnoverUnitLabels, type TurnoverCatalogNode } from "./turnover-presentation.js";
import type {
  TurnoverDailyRow, TurnoverIdleWindows, TurnoverNorms, TurnoverOption, TurnoverPolicy, TurnoverPreview, TurnoverReport,
  TurnoverOptions, TurnoverPreviewRow, TurnoverRequest, TurnoverRow, TurnoverRowDetail, TurnoverSales, TurnoverTotal, TurnoverTotals, TurnoverWindow
} from "./turnover-types.js";

const DAY = 86_400_000;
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
  generation: z.string().regex(/^[0-9a-f]{64}$/).optional(),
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

type Item = TurnoverCatalogNode & {
  article: string | null; code: string | null; group: string | null; brand: string | null; unit: string | null;
  minimums: Record<string, number | null>;
};
type Warehouse = TurnoverOption & { storeKey: string | null };
type StockFact = [store: string, sku: string, variant: string | null, days: [date: string, quantity: string | null][]];
type SaleFact = [store: string, sku: string, variant: string | null, events: [at: string, quantity: string | null, revenue: string | null, positive: boolean, revenueActivity: boolean][]];
type OrderFact = [store: string, sku: string, at: string, key: string, quantity: string | null, delivery: string | null];
type ReceiptFact = [order: string, sku: string, at: string, quantity: string | null];
type PurchaseFact = [store: string, sku: string, quantity: string | null, cost: string | null];
type SourceContext = {
  warehouses: Warehouse[]; brands: TurnoverOption[];
  units: TurnoverOption[]; snapshots: string[];
  batchSkus: string[];
  idleStockActivity: [sku: string | null, headerStore: string | null, warehouseStore: string | null][];
  salesDays: [store: string, date: string][]; receiptDays: [store: string, date: string][];
  /** Shop days covered only because their shift was closed on the next day (see `lateClosedDaysSql`). */
  lateClosedDays?: [store: string, date: string][];
  bounds: { firstStock: string | null; lastStock: string | null; firstSales: string | null; lastSales: string | null };
};
type CatalogSkuScope = { selected: string[] | null; blocked: ReadonlySet<string> };
type FactBatch = {
  stock: StockFact[]; sales: SaleFact[]; orders: OrderFact[]; receipts: ReceiptFact[]; purchases: PurchaseFact[];
  lastSales: [store: string, sku: string, date: string | null][];
  firstStock: [store: string, sku: string, date: string][];
  barcodes: [sku: string, codes: string[]][];
};
type SourceClient = Pick<Prisma.TransactionClient, "$queryRaw">;
const FACT_BATCH_SKUS = 32;
function table(name: string) { return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`); }
function pairKey(store: string, sku: string) { return `${store}\u0000${sku}`; }
function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function loadTurnoverCatalog(db: SourceClient, includeSkus: boolean) {
  const minimums = includeSkus ? Prisma.sql`jsonb_build_object(
    'usolka', n.fields->'normativnyy_zapas_usolka', 'satpaeva', n.fields->'normativnyy_zapas_satpaeva',
    'gorkogo', n.fields->'normativnyy_zapas_gorkogo', 'karaganda', n.fields->'normativnyy_zapas_karaganda',
    'shahter', n.fields->'normativnyy_zapas_karaganda_shahter', 'pivzavod', n.fields->'normativnyy_zapas_karagandinskiy_pivzavod',
    'buhar', n.fields->'normativnyy_zapas_karaganda_buhar_zhyrau', 'tolstogo', n.fields->'normativnyy_zapas_tolstogo',
    'astana', n.fields->'normativnyy_zapas_astana', 'mira104', n.fields->'normativnyy_zapas_temirtau_mira104',
    'mira86', n.fields->'normativnyy_zapas_temirtau_mira86'
  )` : Prisma.sql`'{}'::jsonb`;
  return queryPacket<{ items: Item[]; groups: TurnoverCatalogNode[] }>(db, Prisma.sql`
    with item_cards as (
      select distinct on (n.ref_key) n.ref_key, n.description, n.parent_key, n.is_folder,
        n.artikul, n.code, n.tovarnaya_gruppa_key, n.marka_key, n.edinitsa_izmereniya_key
        ${includeSkus ? Prisma.sql`, to_jsonb(n) as fields` : Prisma.empty}
      from ${table("catalog_nomenklatura")} n where n.ref_key is not null
      order by n.ref_key, n.description desc nulls last, n.code desc nulls last, n.parent_key desc nulls last
    ),
    product_groups as (
      select distinct on (ref_key) ref_key, description, parent_key
      from ${table("catalog_tovarnye_gruppy")} where ref_key is not null
      order by ref_key, description desc nulls last, parent_key desc nulls last
    )
    select jsonb_build_object(
      'items', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key),
        'parent', parent_key, 'folder', coalesce(is_folder, false), 'article', artikul, 'code', code,
        'group', tovarnaya_gruppa_key, 'brand', marka_key, 'unit', edinitsa_izmereniya_key, 'minimums', ${minimums}))
        from item_cards n ${includeSkus ? Prisma.empty : Prisma.sql`where is_folder is true`}), '[]'::jsonb),
      'groups', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key),
        'parent', parent_key, 'folder', true)) from product_groups), '[]'::jsonb)
    ) as data
  `);
}

function sortOptions<T extends TurnoverOption>(values: T[]) {
  return values.sort((a, b) => a.name.localeCompare(b.name, "ru") || a.key.localeCompare(b.key));
}

// PostgreSQL's C collation does not fold Cyrillic case. Compare keys and
// catalog fields in Node; only the direct SKU path also has observed barcodes.
function matchesCatalogSearch(item: Item, needle: string) {
  return item.name.toLocaleLowerCase("ru").includes(needle) || item.article?.toLocaleLowerCase("ru").includes(needle)
    || item.code?.toLocaleLowerCase("ru").includes(needle) || item.key.toLocaleLowerCase("ru").includes(needle);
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

/**
 * Shop days whose shift was closed late. 1C dates a retail report (and the shift closing) by the moment it is
 * formed, and a shift lasts at most 24 hours, so a shop day D may legitimately have no report dated D when its
 * cheques were closed the next morning. A day counts as covered only when EVERY posted cheque of D is linked to a
 * posted report formed on D or on D+1: a later closing, a missing link or a report outside the loaded window
 * (`report_headers`) keeps the day unknown, because that is an open or lost shift, not a late one. Sales stay on the
 * report's own date; the covered day itself carries no sales. Needs the `report_headers` CTE.
 */
function lateClosedDaysSql(
  checks: Prisma.Sql, storeKey: Prisma.Sql, storeFilter: Prisma.Sql, from: string, to: string
): Prisma.Sql {
  return Prisma.sql`
    select ${storeKey} as store_key, d.date::date as day
    from ${checks} d
    left join report_headers rh on rh.ref_key = d.otchet_o_roznichnyh_prodazhah_key
    where d.posted = true and d.deletion_mark is not true
      and d.date >= ${from}::timestamp and d.date < ${to}::timestamp and ${storeFilter}
    group by 1, 2
    having bool_and(rh.ref_key is not null and rh.date::date >= d.date::date and rh.date::date <= d.date::date + 1)`;
}

const warehouseCondition = (warehouse: string | undefined, expression: Prisma.Sql) =>
  warehouse ? Prisma.sql`${expression} = ${warehouse}` : Prisma.sql`true`;
const unknownReference = (expression: Prisma.Sql) =>
  Prisma.sql`(${expression} is null or ${expression} in ('', ${EMPTY_GUID}, ${UNKNOWN}))`;
const skuCondition = (catalogSkus: CatalogSkuScope, expression: Prisma.Sql) => catalogSkus.selected
  ? Prisma.sql`${expression} = any(${catalogSkus.selected}::text[])`
  : catalogSkus.blocked.size
    ? Prisma.sql`${expression} not in (select unnest(${[...catalogSkus.blocked]}::text[]))`
    : Prisma.sql`${expression} is not null`;

/**
 * Distinct (sku, header store, warehouse store) of every sale, return, supplier receipt and cheque line
 * dated in [from, to). Needs the `warehouse_map` and `report_headers` CTEs.
 */
function idleActivitySql(from: string, to: string, warehouse: string | undefined, catalogSkus: CatalogSkuScope): Prisma.Sql {
  const saleLines = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const receipts = table("document_postuplenie_tovarov");
  const receiptLines = table("document_postuplenie_tovarov_tovary");
  const activityRetailLines = (lines: Prisma.Sql) => Prisma.sql`
    select l.nomenklatura_key as sku, r.magazin_key as header_store, l.sklad_key as warehouse
    from report_headers r join ${lines} l on l."_parent_ref_key" = r.ref_key
    where r.date >= ${from}::timestamp and r.date < ${to}::timestamp`;
  // Independent of the open-order receipt arithmetic; evidence is line
  // presence, including unattributed lines and a missing or zero quantity.
  // Retained KKM goods have no warehouse column. A cheque line vetoes
  // inactivity at its outlet even if an unrelated shift already reported sales.
  return Prisma.sql`
    coalesce((select jsonb_agg(jsonb_build_array(sku, header_store, store_key)) from (
      select distinct a.sku, a.header_store, w.store_key
      from (
        ${activityRetailLines(saleLines)}
        union all ${activityRetailLines(returnLines)}
        union all
        select l.nomenklatura_key, d.magazin_key, d.sklad_key
        from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key
        where d.posted = true and d.deletion_mark is not true
          and d.date >= ${from}::timestamp and d.date < ${to}::timestamp
        union all
        select l.nomenklatura_key, d.magazin_key, null::text
        from ${table("document_chek_kkm")} d join ${table("document_chek_kkm_tovary")} l on l."_parent_ref_key" = d.ref_key
        where d.posted = true and d.deletion_mark is not true
          and d.date >= ${from}::timestamp and d.date < ${to}::timestamp
      ) a left join warehouse_map w on w.ref_key = a.warehouse
      where (${skuCondition(catalogSkus, Prisma.sql`a.sku`)} or ${unknownReference(Prisma.sql`a.sku`)})
        ${warehouse ? Prisma.sql`and (${warehouseCondition(warehouse, Prisma.sql`a.warehouse`)} or ${unknownReference(Prisma.sql`a.warehouse`)})` : Prisma.empty}
    ) activity), '[]'::jsonb)`;
}

type IdleWindowSource = {
  /** Stock snapshot exactly at the window end exists. */
  snapshot: boolean;
  /** [source store, sku, quantity] — positions with a nonzero or unknown closing quantity; every other position is zero. */
  stock: [store: string, sku: string, quantity: string | null][];
  activity: SourceContext["idleStockActivity"];
  salesDays: [store: string, date: string][]; receiptDays: [store: string, date: string][];
};

/**
 * ONE query for every prior idle window [from, to): closing stock at the window end and the same activity
 * evidence as the current period. It never reads daily history, valuation or prior returns.
 */
function idleWindowSourceQuery(
  params: NormalizedTurnoverRequest, catalogSkus: CatalogSkuScope, sourceStoreKeys: string[], windows: { from: string; to: string }[]
): Prisma.Sql {
  const balances = table("accumulation_register_tovary_na_skladah_balance");
  const reports = table("document_otchet_o_roznichnyh_prodazhah");
  const saleLines = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const earliest = windows.map(window => window.from).sort()[0]!;
  const storeIn = (expression: Prisma.Sql) => sourceStoreKeys.length
    ? Prisma.sql`${expression} in (${Prisma.join(sourceStoreKeys)})` : Prisma.sql`false`;
  const storeOf = (header: Prisma.Sql, warehouseStore: Prisma.Sql) =>
    Prisma.sql`coalesce(nullif(nullif(${header}, ''), ${EMPTY_GUID}), nullif(nullif(${warehouseStore}, ''), ${EMPTY_GUID}), ${UNKNOWN})`;
  const movementStore = storeOf(Prisma.sql`r.magazin_key`, Prisma.sql`w.store_key`);
  const stockStore = storeOf(Prisma.sql`w.store_key`, Prisma.sql`null::text`);
  const movementDays = (lines: Prisma.Sql) => Prisma.sql`
      select ${movementStore} as store_key, r.date::date as day
      from report_headers r join ${lines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date >= ${earliest}::timestamp and nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}) is null
        and ${warehouseCondition(params.warehouse, Prisma.sql`l.sklad_key`)} and ${storeIn(movementStore)}`;
  const kkmStore = Prisma.sql`coalesce(nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN})`;
  const perWindow = windows.map(({ from, to }) => Prisma.sql`jsonb_build_object(
    'snapshot', exists (select 1 from ${balances} b where b.balance_period = ${to}::timestamp),
    'stock', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, qty)) from (
      select ${stockStore} as store_key, b.nomenklatura_key as sku,
        case when bool_or(b.kolichestvo_balance is null) then null else sum(b.kolichestvo_balance) end::text as qty
      from ${balances} b left join warehouse_map w on w.ref_key = b.sklad_key
      where b.balance_period = ${to}::timestamp and ${storeIn(stockStore)}
        and ${warehouseCondition(params.warehouse, Prisma.sql`b.sklad_key`)} and ${skuCondition(catalogSkus, Prisma.sql`b.nomenklatura_key`)}
      group by 1, 2
      having sum(b.kolichestvo_balance) <> 0 or bool_or(b.kolichestvo_balance is null)
    ) closing), '[]'::jsonb),
    'activity', ${idleActivitySql(from, to, params.warehouse, catalogSkus)},
    'salesDays', coalesce((select jsonb_agg(jsonb_build_array(store_key, to_char(day, 'YYYY-MM-DD')))
      from sales_coverage where day >= ${from}::date and day < ${to}::date), '[]'::jsonb),
    'receiptDays', coalesce((select jsonb_agg(jsonb_build_array(store_key, to_char(day, 'YYYY-MM-DD')))
      from receipt_days where day >= ${from}::date and day < ${to}::date), '[]'::jsonb))`);
  return Prisma.sql`
    with warehouse_map as materialized (
      select ref_key, max(nullif(nullif(magazin_key, ''), ${EMPTY_GUID})) as store_key
      from ${table("catalog_sklady")} group by ref_key
    ),
    report_headers as not materialized (
      select r.ref_key, r.date, r.magazin_key from ${reports} r
      where r.posted = true and r.deletion_mark is not true and r.date < ${params.from}::timestamp
    ),
    late_closed_days as (${lateClosedDaysSql(table("document_chek_kkm"), kkmStore, storeIn(kkmStore), earliest, params.from)}),
    sales_coverage as (
      select coalesce(nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) as store_key, r.date::date as day
      from report_headers r where r.date >= ${earliest}::timestamp
      union ${movementDays(saleLines)}
      union ${movementDays(returnLines)}
      union select store_key, day from late_closed_days
    ),
    receipt_days as (
      select distinct ${kkmStore} as store_key, d.date::date as day
      from ${table("document_chek_kkm")} d
      where d.posted = true and d.deletion_mark is not true
        and d.date >= ${earliest}::timestamp and d.date < ${params.from}::timestamp and ${storeIn(kkmStore)}
    )
    select jsonb_build_array(${Prisma.join(perWindow)}) as data`;
}

// Read coverage and candidate keys once. Fact queries never fetch history
// for more than one already eligible SKU batch.
function turnoverSourceQuery(
  params: NormalizedTurnoverRequest, catalogSkus: CatalogSkuScope, sourceStoreKeys: string[],
  certifyIdleStock: boolean, batch: string[] | null
): Prisma.Sql {
  const balances = table("accumulation_register_tovary_na_skladah_balance");
  const reports = table("document_otchet_o_roznichnyh_prodazhah");
  const saleLines = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const warehouseTable = table("catalog_sklady");
  const orders = table("document_zakaz_postavschiku");
  const orderLines = table("document_zakaz_postavschiku_tovary");
  const receipts = table("document_postuplenie_tovarov");
  const receiptLines = table("document_postuplenie_tovarov_tovary");
  const variant = (expression: Prisma.Sql) => Prisma.sql`case when ${expression} = ${EMPTY_GUID} then '' else ${expression} end`;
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
  const itemCondition = (expression: Prisma.Sql) => Prisma.sql`${expression} in (select ref_key from batch_items)`;
  const unknownKey = (expression: Prisma.Sql) => Prisma.sql`(${expression} is null or ${expression} in ('', ${EMPTY_GUID}, ${UNKNOWN}))`;
  const idleStockActivity = !batch && certifyIdleStock && sourceStoreKeys.length && catalogSkus.selected?.length !== 0
    ? idleActivitySql(params.from, params.to, params.warehouse, catalogSkus) : Prisma.sql`'[]'::jsonb`;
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
    const candidates = catalogSkus.selected === null ? Prisma.sql`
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
    ` : undefined;
    const kkmStore = Prisma.sql`coalesce(nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN})`;
    return Prisma.sql`
    with ${headerCtes},
    late_closed_days as (${lateClosedDaysSql(
      table("document_chek_kkm"), kkmStore, storeCondition(kkmStore), salesFrom, sourceTo
    )}),
    sales_coverage as (
      select coalesce(nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) as store_key,
        r.date::date as day from report_headers r
      union
      select store_key, day from late_closed_days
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
      select distinct ${kkmStore} as store_key, d.date::date as day
      from ${table("document_chek_kkm")} d
      where d.posted = true and d.deletion_mark is not true
        and d.date >= ${salesFrom}::timestamp and d.date < ${sourceTo}::timestamp
        and ${storeCondition(kkmStore)}
    )
    select jsonb_build_object(
      'batchSkus', ${candidates ? Prisma.sql`coalesce((select jsonb_agg(sku order by sku)
        from (${candidates}) candidate_skus where sku is not null), '[]'::jsonb)` : Prisma.sql`'[]'::jsonb`},
      'warehouses', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key), 'storeKey', store_key)) from warehouse_map), '[]'::jsonb),
      'brands', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key))) from (select ref_key, max(description) as description from ${table("catalog_marki")} group by ref_key) b), '[]'::jsonb),
      'units', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, naimenovanie_polnoe, ref_key))) from (select ref_key, max(nullif(description, '')) as description, max(nullif(naimenovanie_polnoe, '')) as naimenovanie_polnoe from ${table("catalog_bazovye_edinitsy_izmereniya")} group by ref_key) u), '[]'::jsonb),
      'snapshots', coalesce((select jsonb_agg(to_char(day, 'YYYY-MM-DD') order by day)
        from generate_series(${stockFrom}::timestamp, ${params.to}::timestamp, interval '1 day') day
        where exists (select 1 from ${balances} b where b.balance_period = day)), '[]'::jsonb),
      'idleStockActivity', ${idleStockActivity},
      'salesDays', coalesce((select jsonb_agg(jsonb_build_array(store_key, to_char(day, 'YYYY-MM-DD'))) from sales_coverage where day >= ${salesFrom}::date), '[]'::jsonb),
      'receiptDays', coalesce((select jsonb_agg(jsonb_build_array(store_key, to_char(day, 'YYYY-MM-DD'))) from receipt_days), '[]'::jsonb),
      'lateClosedDays', coalesce((select jsonb_agg(jsonb_build_array(l.store_key, to_char(l.day, 'YYYY-MM-DD')))
        from late_closed_days l where l.day >= ${salesFrom}::date and not exists (
          select 1 from report_headers r where r.date::date = l.day
            and coalesce(nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}), ${UNKNOWN}) = l.store_key)), '[]'::jsonb),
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
      select r.date as at, ${movementStore} as store_key, l.nomenklatura_key as sku,
        ${variant(Prisma.sql`l.harakteristika_key`)} as characteristic,
        l.kolichestvo::numeric as qty, l.summa::numeric as revenue, coalesce(l.kolichestvo, 0) > 0 as positive
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date >= ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      union all
      select r.date, ${movementStore}, l.nomenklatura_key,
        ${variant(Prisma.sql`l.harakteristika_key`)},
        -abs(l.kolichestvo::numeric), -abs(l.summa::numeric), false
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date >= ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
    ),
    timed_sales as (
      select at, store_key, sku, characteristic,
        case when bool_or(qty is null) then null else sum(qty) end::text as qty,
        case when bool_or(revenue is null) then null else sum(revenue) end::text as revenue,
        bool_or(positive) as positive, bool_or(revenue is distinct from 0) as revenue_activity
      from movements group by at, store_key, sku, characteristic
    ),
    sales_series as (
      select store_key, sku, characteristic,
        jsonb_agg(jsonb_build_array(to_char(at, 'YYYY-MM-DD HH24:MI:SS.US'), qty, revenue, positive, revenue_activity) order by at) as days
      from timed_sales group by store_key, sku, characteristic
    ),
    stock as (
      select b.balance_period::date as day, ${stockStore} as store_key, b.nomenklatura_key as sku,
        ${variant(Prisma.sql`b.harakteristika_key`)} as characteristic,
        case when bool_or(b.kolichestvo_balance is null) then null else sum(b.kolichestvo_balance) end::text as qty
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
    ordered as (
      select ${orderStore} as store_key, l.nomenklatura_key as sku, d.date as at, d.ref_key,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo::numeric) end::text as qty,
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
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo::numeric) end::text as qty
      from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key
      where d.posted = true and d.deletion_mark is not true and d.date < ${params.to}::timestamp
        and d.zakaz_postavschiku_key in (select ref_key from ordered)
        and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
      group by 1, 2, 3
    ),
    purchases as (
      select ${orderStore} as store_key, l.nomenklatura_key as sku,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo::numeric) end::text as qty,
        case when bool_or(l.summa is null) then null else sum(l.summa::numeric) end::text as cost
      from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted = true and d.deletion_mark is not true
        and d.date >= ${params.from}::timestamp and d.date < ${params.to}::timestamp
        and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(orderStore)} and ${scopeWarehouse(Prisma.sql`d.sklad_key`)}
      group by 1, 2
    ),
    ${barcodeCte}
    select jsonb_build_object(
      'stock', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, days)) from stock_series), '[]'::jsonb),
      'sales', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, days)) from sales_series), '[]'::jsonb),
      'orders', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), ref_key, qty, to_char(delivery, 'YYYY-MM-DD'))) from ordered), '[]'::jsonb),
      'receipts', coalesce((select jsonb_agg(jsonb_build_array(order_key, sku, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), qty)) from received), '[]'::jsonb),
      'purchases', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, qty, cost)) from purchases), '[]'::jsonb),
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
type Exposure = { exposure: Decimal | null; pricedExposure: Decimal };
type StockValue = Exposure & { quantity: Decimal | null; cost: Decimal | null; activity?: true; stockCostEstimated?: true };
type DailyFact = Exposure & { quantity: Decimal | null; cost: Decimal | null; revenue: Decimal | null; positive?: true;
  quantityActivity?: true; revenueActivity?: true; costEstimated?: true };
type ExactDay = Pick<TurnoverDailyRow, "date" | "unit" | "unitKey" | "weight" | "stockCostEstimated" | "salesCostEstimated"> &
  Record<"quantity" | "stockCost" | "salesQty" | "salesCost" | "revenue", Decimal | null>;
type CalculatedPair = { row: TurnoverRow; daily: ExactDay[]; zero: boolean };
type Pair = {
  key: string; store: string; sku: string; item: Item; unit: string; unitToken: string;
  category: string | null; categoryName: string; brand: string | null; brandName: string;
  rootGroupKey: string | null; rootGroupName: string;
  storeName: string; norms: TurnoverNorms; minimum: number | null;
  stock: Map<string, StockValue>; sales: Map<string, DailyFact>; positiveDates: string[];
  firstStock: string | null; orders: OrderFact[]; barcodes: string[];
  /** Posted supplier receipt lines of the period; null amounts are unknown. Absent when the position had none. */
  purchases?: { quantity: Decimal | null; cost: Decimal | null };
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

function fromDailyDto(day: TurnoverDailyRow): ExactDay {
  return { date: day.date, unit: day.unit, unitKey: day.unitKey, weight: day.weight,
    stockCostEstimated: day.stockCostEstimated, salesCostEstimated: day.salesCostEstimated,
    quantity: getTurnoverAmount(day, "quantity"), stockCost: getTurnoverAmount(day, "stockCost"),
    salesQty: getTurnoverAmount(day, "salesQty"), salesCost: getTurnoverAmount(day, "salesCost"), revenue: getTurnoverAmount(day, "revenue") };
}

function dailyDto({ quantity, stockCost, salesQty, salesCost, revenue, stockCostEstimated, salesCostEstimated, ...day }: ExactDay): TurnoverDailyRow {
  return { ...day, ...turnoverAmounts({ quantity, stockCost, salesQty, salesCost, revenue }),
    ...(stockCostEstimated && stockCost !== null ? { stockCostEstimated: true } : {}),
    ...(salesCostEstimated && salesCost !== null ? { salesCostEstimated: true } : {}) };
}

function mergeDay(target: Map<string, ExactDay>, key: string, day: ExactDay, sameUnit: boolean, unit: string, unitKey: string | undefined) {
  const existing = target.get(key);
  if (!existing) {
    target.set(key, { ...day, unit, unitKey, quantity: sameUnit ? day.quantity : null, salesQty: sameUnit ? day.salesQty : null });
    return;
  }
  if (sameUnit) {
    existing.quantity = addTurnoverAmounts(existing.quantity, day.quantity);
    existing.salesQty = addTurnoverAmounts(existing.salesQty, day.salesQty);
  }
  existing.stockCost = addTurnoverAmounts(existing.stockCost, day.stockCost);
  existing.salesCost = addTurnoverAmounts(existing.salesCost, day.salesCost);
  existing.revenue = addTurnoverAmounts(existing.revenue, day.revenue);
  if (day.stockCostEstimated) existing.stockCostEstimated = true;
  if (day.salesCostEstimated) existing.salesCostEstimated = true;
}

function mergeDaily(target: Map<string, ExactDay>, days: readonly ExactDay[]) {
  for (const day of days) mergeDay(target, `${day.date}\u0000${day.unitKey ?? day.unit}`, day, true, day.unit, day.unitKey);
}

function combinedSales<T>(members: T[], get: (member: T) => TurnoverSales, denominator: number, sameUnit = true) {
  const sum = (key: "quantity" | "cost" | "revenue") => members.length
    ? sumTurnoverAmounts(members, member => getTurnoverAmount(get(member), key)) : null;
  return exactTurnoverSales(sameUnit ? sum("quantity") : null, sum("cost"), sum("revenue"), denominator,
    members.some(member => get(member).estimated));
}

function salesChanges(current: TurnoverSales, previous: TurnoverSales) {
  return {
    quantityChange: exactSalesChange(getTurnoverAmount(current, "quantity"), getTurnoverAmount(previous, "quantity")),
    costChange: exactSalesChange(getTurnoverAmount(current, "cost"), getTurnoverAmount(previous, "cost"))
  };
}

function daysOfStock(stock: Decimal | null, velocity: Decimal | null) {
  return stock !== null && velocity?.gt(0) ? amountNumber(stock.div(velocity)) : null;
}

function aggregateRows(rows: TurnoverRow[], key: string, name: string, days: number, params: NormalizedTurnoverRequest, idleMembers: boolean, daily: ExactDay[], retainAudit: boolean): TurnoverRow {
  const first = rows[0]!;
  const same = <K extends keyof TurnoverRow>(property: K) => rows.every((row) => row[property] === first[property]);
  const sum = (property: "openingQty" | "closingQty" | "openingCost" | "closingCost" | "openOrderQty" | "purchaseQty" | "purchaseCost") =>
    sumTurnoverAmounts(rows, row => getTurnoverAmount(row, property));
  const sumAdvisory = (property: "excessQty" | "deficitQty" | "recommendedOrderQty") => sumNullable(rows.map(row => row[property]));
  const sumFrozen = (threshold: "d30" | "d60" | "d90") => sumTurnoverAmounts(rows, row => getTurnoverAmount(row.stagnantCost, threshold));
  const averageQty = chronologicalTurnoverStock(daily, day => day.quantity).average;
  const averageCost = chronologicalTurnoverStock(daily, day => day.stockCost).average;
  const periodSales = combinedSales(rows, row => row.periodSales, Math.max(1, days - 1));
  const comparisonSales = combinedSales(rows, row => row.comparisonSales, Math.max(1, days - 1));
  const qtyRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "quantity"), averageQty, days);
  const costRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "cost"), averageCost, days);
  const windows = first.windows.map((window, index): TurnoverWindow => {
    const current = combinedSales(rows, row => row.windows[index]!.sales, window.days);
    const previous = combinedSales(rows, row => row.windows[index]!.previousSales, window.days);
    return { ...window, sales: current, previousSales: previous, ...salesChanges(current, previous) };
  });
  const closingQty = sum("closingQty");
  const velocity = getTurnoverAmount(windows.find(window => window.days === params.horizon)!.sales, "averageDailyQty");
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
    ...turnoverAmounts({ openingQty: sum("openingQty"), closingQty, averageQty, openingCost, closingCost, averageCost, openOrderQty: sum("openOrderQty"),
      purchaseQty: sum("purchaseQty"), purchaseCost: sum("purchaseCost") }),
    ...(averageUsesEstimate(averageCost, daily) ? { stockCostEstimated: true } : {}),
    ...(openingCost !== null && rows.some(row => row.openingCostEstimated) ? { openingCostEstimated: true } : {}),
    ...(closingCost !== null && rows.some(row => row.closingCostEstimated) ? { closingCostEstimated: true } : {}),
    ...(idleMembers && closingQty?.gt(0) ? { idleStock: true as const } : {}),
    periodSales, comparisonSales, ...salesChanges(periodSales, comparisonSales), windows,
    turnoverQty: qtyRatio.coefficient, turnoverQtyDays: qtyRatio.days,
    turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days,
    stockDays: daysOfStock(closingQty, velocity),
    lastSaleDate: lastDates.at(-1) ?? null, daysWithoutMovement: rows.length === 1 ? first.daysWithoutMovement : null,
    noSalesHistory: rows.every((row) => row.noSalesHistory), observedDays: daily.filter((day) => day.quantity !== null).length,
    expectedDays: days, outOfStockDays: daily.every(day => day.quantity !== null) ? daily.filter(day => day.quantity!.lte(0)).length : null,
    costCoveragePct: costs.some((cost) => cost === null) ? null : costs.reduce<number>((total, cost) => total + cost!, 0) / rows.length,
    excessQty: sumAdvisory("excessQty"), deficitQty: sumAdvisory("deficitQty"), recommendedOrderQty: sumAdvisory("recommendedOrderQty"),
    nextDeliveryDate: deliveries[0] ?? null,
    stagnantCost: turnoverAmounts({ d30: sumFrozen("d30"), d60: sumFrozen("d60"), d90: sumFrozen("d90") }),
    risks: [...new Set(rows.flatMap((row) => row.risks))],
    recommendations: [
      { code: "aggregate-advisory", action: "Рассматривать решения по отдельным SKU и магазинам",
        reason: `${rows.length} строк SKU/магазин. Риски — объединение признаков, количества заказа и излишка — суммы в одной учётной единице; нормативы не применяются повторно к общему запасу.` },
      ...[...recommendationGroups].map(([code, value]) => ({ code, action: value.action, reason: `Правило сработало у ${value.count} из ${rows.length} строк SKU/магазин; причины доступны в детализации по SKU.` }))
    ], daily: retainAudit ? daily.map(dailyDto) : []
  };
}

const PIECE_TOTAL_KEY = "unit:pieces";

type Atom = TurnoverRow | TurnoverPreviewRow;
type TotalInputs = Pick<TurnoverRow, "comparisonSales" | "excessQty" | "deficitQty" | "recommendedOrderQty" |
  "openOrderQty" | "stagnantCost" | "costCoveragePct" | "exact">;
type PreviewInputs = TotalInputs & { velocity: Decimal | null };

function buildTurnoverTotals(
  visibleAtomic: Atom[], unitByRow: ReadonlyMap<string, string>, dailyByUnit: ReadonlyMap<string, ExactDay>,
  pieceUnitKeys: ReadonlySet<string>, params: NormalizedTurnoverRequest, inputs: (row: Atom) => TurnoverRow | PreviewInputs
): TurnoverTotals {
  const splitStores = params.profile === "summary" && params.groupBy === "sku" && params.sort === "name";
  const retainDaily = params.profile === "sample" || splitStores;
  const days = dayCount(params.from, params.to);
  const denominator = Math.max(1, days - 1);
  const total = (members: Atom[], quantityCompatible: boolean, label: string | null, daily: ExactDay[]): TurnoverTotal => {
    daily.sort((left, right) => left.date.localeCompare(right.date));
    const sum = (get: (row: Atom) => Decimal | null) => members.length ? sumTurnoverAmounts(members, get) : null;
    const quantity = (get: (row: Atom) => Decimal | null) => quantityCompatible ? sum(get) : null;
    const advisory = (key: "excessQty" | "deficitQty" | "recommendedOrderQty") =>
      quantityCompatible && members.length ? sumNullable(members.map(row => inputs(row)[key])) : null;
    const frozen = (key: "d30" | "d60" | "d90") => sum(row => getTurnoverAmount(inputs(row).stagnantCost, key));
    const periodSales = combinedSales(members, row => row.periodSales, denominator, quantityCompatible);
    const comparisonSales = combinedSales(members, row => inputs(row).comparisonSales, denominator, quantityCompatible);
    const averageQty = quantityCompatible ? chronologicalTurnoverStock(daily, day => day.quantity).average : null;
    const averageCost = chronologicalTurnoverStock(daily, day => day.stockCost).average;
    const quantityRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "quantity"), averageQty, days);
    const costRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "cost"), averageCost, days);
    const closingQty = quantity(row => getTurnoverAmount(row, "closingQty"));
    const velocity = quantity(row => {
      const data = inputs(row);
      return "velocity" in data ? data.velocity : getTurnoverAmount(data.windows.find(window => window.days === params.horizon)!.sales, "averageDailyQty");
    });
    const openingCost = sum(row => getTurnoverAmount(row, "openingCost"));
    const closingCost = sum(row => getTurnoverAmount(row, "closingCost"));
    return {
      unit: label, daily: retainDaily ? daily.map(dailyDto) : [],
      ...turnoverAmounts({ openingQty: quantity(row => getTurnoverAmount(row, "openingQty")), closingQty, averageQty,
        openingCost, closingCost, averageCost, openOrderQty: quantity(row => getTurnoverAmount(inputs(row), "openOrderQty")) }),
      ...(averageUsesEstimate(averageCost, daily) ? { stockCostEstimated: true } : {}),
      ...(openingCost !== null && members.some(row => row.openingCostEstimated) ? { openingCostEstimated: true } : {}),
      ...(closingCost !== null && members.some(row => row.closingCostEstimated) ? { closingCostEstimated: true } : {}),
      periodSales, comparisonSales, ...salesChanges(periodSales, comparisonSales),
      turnoverQty: quantityRatio.coefficient, turnoverQtyDays: quantityRatio.days,
      turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days,
      stockDays: daysOfStock(closingQty, velocity),
      excessQty: advisory("excessQty"), deficitQty: advisory("deficitQty"), recommendedOrderQty: advisory("recommendedOrderQty"),
      stagnantCost: turnoverAmounts({ d30: frozen("d30"), d60: frozen("d60"), d90: frozen("d90") })
    };
  };
  function scope(members: Atom[], sourceDays: ReadonlyMap<string, ExactDay>) {
    const groups = new Map<string, { unit: string; rows: Atom[]; daily: ExactDay[] }>();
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
    const daily = new Map<string, ExactDay>();
    const pieces = label === null ? groups.get(PIECE_TOTAL_KEY) : undefined;
    const pieceDaily = pieces ? new Map<string, ExactDay>() : undefined;
    for (const day of sourceDays.values()) {
      mergeDay(daily, day.date, day, label !== null, label ?? "Разные или неизвестные единицы", unitKey);
      if (label === null && day.unitKey) {
        if (pieceDaily && pieceUnitKeys.has(day.unitKey)) mergeDay(pieceDaily, day.date, day, true, "шт", PIECE_TOTAL_KEY);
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
      const daily = new Map<string, ExactDay>();
      for (const row of members) for (const value of row.daily) {
        const day = fromDailyDto(value);
        mergeDay(daily, `${day.date}\u0000${day.unitKey ?? day.unit}`, day, true, day.unit, day.unitKey);
      }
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

type IdleActivity = { byStore: Map<string | null, Set<string | null>>; network: Set<string | null> };

const supplierReceiptSource = IDLE_STOCK_SOURCES[2];
function sourcesVerified(readiness: ReloadReadinessState, sources: readonly (typeof IDLE_STOCK_SOURCES)[number][], period: { from: Date; to: Date }) {
  return sources.every(({ key, entity, tables }) => {
    const ledger = readiness.coverageSources.find(({ source }) => source.key === key)?.source;
    return ledger?.entity === entity && ledger.kind === "dated" && !ledger.unavailable
      && tables.every((table) => ledger.tables.includes(table))
      && evaluateCoverage(readiness, key, period).status === "verified";
  });
}

/**
 * Conflicting store/warehouse references never pick one outlet and manufacture a zero at the other.
 * A wholly unresolved location may belong to any selected store; an unresolved SKU may match any item.
 */
function indexIdleActivity(tuples: SourceContext["idleStockActivity"], storeIndex: PhysicalStoreIndex, selectedStoreKeys: ReadonlySet<string>): IdleActivity {
  const activity: IdleActivity = { byStore: new Map(), network: new Set() };
  const record = (store: string | null, sku: string | null) => {
    if (store !== null && !selectedStoreKeys.has(store)) return;
    const recorded = activity.byStore.get(store);
    if (recorded) recorded.add(sku); else activity.byStore.set(store, new Set([sku]));
    activity.network.add(sku);
  };
  for (const [rawSku, header, warehouse] of tuples) {
    const sku = cleanKey(rawSku);
    const headerStore = storeIndex.bySource.get(cleanKey(header) ?? UNKNOWN);
    const warehouseStore = storeIndex.bySource.get(cleanKey(warehouse) ?? UNKNOWN);
    record(headerStore ?? warehouseStore ?? null, sku);
    if (headerStore && warehouseStore && headerStore !== warehouseStore) record(warehouseStore, sku);
  }
  return activity;
}

type IdleWindowState = { snapshot: boolean; closing: Map<string, Decimal | null>; activity: IdleActivity; unreportedStores: Set<string> };
type IdleWindows = {
  windows: TurnoverIdleWindows;
  /** Prior-window ТБД of one observed position: true / false, or null when it cannot be proven. */
  verdict(window: keyof TurnoverIdleWindows, store: string, sku: string): boolean | null;
};

/** Certifies the previous calendar month and quarter and reads their evidence with a single query. */
async function loadIdleWindows(
  db: SourceClient, readiness: ReloadReadinessState, params: NormalizedTurnoverRequest, storeIndex: PhysicalStoreIndex,
  selectedStoreKeys: ReadonlySet<string>, catalogSkus: CatalogSkuScope, sourceStoreKeys: string[]
): Promise<IdleWindows> {
  const ranges = previousCalendarWindows(params.from);
  const keys = ["month", "quarter"] as const;
  const verified = keys.map(key => sourcesVerified(readiness, IDLE_STOCK_SOURCES, { from: new Date(ranges[key].from), to: new Date(ranges[key].to) }));
  const queried = keys.filter((_, index) => verified[index]);
  const states = new Map<string, IdleWindowState>();
  if (queried.length && sourceStoreKeys.length && catalogSkus.selected?.length !== 0) {
    const packets = await queryPacket<IdleWindowSource[]>(db, idleWindowSourceQuery(params, catalogSkus, sourceStoreKeys, queried.map(key => ranges[key])));
    queried.forEach((windowKey, index) => {
      const packet = packets[index]!;
      const closing = new Map<string, Decimal | null>();
      for (const [store, sku, quantity] of packet.stock) {
        const key = pairKey(storeIndex.bySource.get(store) ?? store, sku);
        const value = decimalAmount(quantity);
        closing.set(key, closing.has(key) ? addTurnoverAmounts(closing.get(key)!, value) : value);
      }
      const reported = new Map<string, Set<string>>();
      for (const [sourceStore, date] of packet.salesDays) {
        const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
        const days = reported.get(store);
        if (days) days.add(date); else reported.set(store, new Set([date]));
      }
      // A shop day with cheques but no retail report may be an unclosed shift: its sales are unknown, not zero.
      const unreportedStores = new Set<string>();
      for (const [sourceStore, date] of packet.receiptDays) {
        const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
        if (!reported.get(store)?.has(date)) unreportedStores.add(store);
      }
      states.set(windowKey, { snapshot: packet.snapshot, closing, unreportedStores,
        activity: indexIdleActivity(packet.activity, storeIndex, selectedStoreKeys) });
    });
  }
  const window = (key: keyof TurnoverIdleWindows) => ({ ...ranges[key], certified: states.get(key)?.snapshot === true });
  return {
    windows: { month: window("month"), quarter: window("quarter") },
    verdict(key, store, sku) {
      const state = states.get(key);
      const byStore = state?.activity.byStore;
      const unassigned = byStore?.get(null), local = byStore?.get(store);
      return idleWindowVerdict({
        certified: state !== undefined, snapshot: state?.snapshot === true,
        closing: state?.snapshot ? state.closing.has(pairKey(store, sku)) ? state.closing.get(pairKey(store, sku))! : ZERO_AMOUNT : null,
        active: !!(unassigned?.has(null) || unassigned?.has(sku) || local?.has(null) || local?.has(sku)),
        unreportedDays: state?.unreportedStores.has(store) === true
      });
    }
  };
}

function averageUsesEstimate(average: Decimal | null, days: readonly ExactDay[]) {
  return average !== null && days.some(day => day.stockCostEstimated && day.stockCost?.gt(0));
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
      purchaseQty: row.purchaseQty, purchaseCost: row.purchaseCost,
      ...(row.idlePrevMonth !== undefined ? { idlePrevMonth: row.idlePrevMonth } : {}),
      ...(row.idlePrevQuarter !== undefined ? { idlePrevQuarter: row.idlePrevQuarter } : {}),
      averageQty: row.averageQty, openingCost: row.openingCost, closingCost: row.closingCost,
      averageCost: row.averageCost, periodSales: row.periodSales, turnoverQty: row.turnoverQty,
      ...(row.exact ? { exact: row.exact } : {}),
      ...(row.stockCostEstimated ? { stockCostEstimated: true } : {}),
      ...(row.openingCostEstimated ? { openingCostEstimated: true } : {}),
      ...(row.closingCostEstimated ? { closingCostEstimated: true } : {}),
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
  output: O, reader: typeof getReloadReadiness, scope = params
): Promise<ReportWith<O>> {
  const cutoff = `${shiftDate(businessToday(), 1)} 00:00:00`;
  const window = { from: params.from, to: params.to > params.comparisonTo ? params.to : params.comparisonTo, cutoff };
  const priced = params.mode !== "quantity" || isStandardTurnoverLayout(params);
  const priceProof = (state: ReloadReadinessState) => priced ? certifyTurnoverPriceSources(state, window) : null;
  const stale = () => Object.assign(new Error("Изменились данные или отбор отчёта. Загрузите отчёт заново."), { statusCode: 409 });
  const { generation: expected, auditGroup: _rowKey, ...selection } = scope;
  const { report, revision } = await prisma.$transaction(
    async db => {
      const snapshot = reader === getReloadReadiness ? await readReloadReadiness(db) : readiness;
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
    { isolationLevel: "RepeatableRead", timeout: 600_000 }
  ).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010"
      && ["42P01", "42703", "3F000"].includes(String(error.meta?.code))) {
      throw new ReportUnavailableError("Не найдена обязательная таблица или колонка источника оборачиваемости.", { cause: error });
    }
    throw error;
  });
  // A cached read can return the pre-query generation for a full second.
  const latest = await (reader === getReloadReadiness ? readReloadReadiness() : reader());
  if (latest.binding !== readiness.binding || priceProof(latest)?.revision !== revision) throw stale();
  return report;
}

async function buildTurnoverReport<O extends Output>(
  params: NormalizedTurnoverRequest, requestedTo: string | null, readiness: ReloadReadinessState, output: O, db: SourceClient,
  priceProof: TurnoverPriceCertificate | null
): Promise<ReportWith<O>> {
  const sourceTo = params.to > params.comparisonTo ? params.to : params.comparisonTo;
  const period = { from: new Date(params.from), to: new Date(params.to) };
  const certifyIdleStock = sourcesVerified(readiness, IDLE_STOCK_SOURCES, period);
  const certifyPurchases = sourcesVerified(readiness, [supplierReceiptSource], period);
  const standardQuantity = params.mode === "quantity" && isStandardTurnoverLayout(params);
  const includeCosts = params.mode !== "quantity" || standardQuantity;
  const [directory, catalog] = await Promise.all([loadStoreDirectory(sourceTo, db), loadTurnoverCatalog(db, true)]);
  const { items, categories: categoryOptions, blockedSkuKeys, categoryMatcher, isExcludedCategory } = buildTurnoverCatalogScope(catalog.items, catalog.groups);
  const matchesCategory = params.category.length ? categoryMatcher(params.category) : undefined;
  const search = params.search?.toLocaleLowerCase("ru");
  const matchesFilters = (item: Item) => !item.folder && (!matchesCategory || matchesCategory(item))
    && (!params.brand || (cleanKey(item.brand) ?? UNKNOWN) === params.brand)
    && (!search || matchesCatalogSearch(item, search));
  const requestedItem = params.sku ? items.get(params.sku) : undefined;
  const seededSku = requestedItem && matchesFilters(requestedItem) ? requestedItem.key : undefined;
  let selectedSkus: string[] | null = null;
  if (params.sku) {
    // A known excluded key never becomes a source-only SKU. An unknown key
    // still has meaningful facts unless category or brand requires a card.
    selectedSkus = !blockedSkuKeys.has(params.sku) && (!(matchesCategory || params.brand) || seededSku) ? [params.sku] : [];
  } else if (matchesCategory || params.brand || search) {
    selectedSkus = [];
    for (const item of items.values()) if (matchesFilters(item)) selectedSkus.push(item.key);
    selectedSkus.sort();
  }
  const storeIndex = buildPhysicalStoreIndex(directory.stores, directory.active);
  const requested = new Set(params.store.map((key) => storeIndex.bySource.get(key) ?? key));
  const selectedPhysical = params.store.length
    ? storeIndex.stores.filter((store) => requested.has(store.key))
    : params.storeScope === "all" ? storeIndex.stores : storeIndex.stores.filter((store) => store.retailActive);
  // A physical shop includes every source legal entity at its address, so
  // stock recorded under a non-selling duplicate is still counted.
  const sourceStoreKeys = selectedPhysical.flatMap((store) => store.sourceKeys);
  const sourceSql = (batch: string[] | null) => turnoverSourceQuery(params,
    { selected: selectedSkus, blocked: blockedSkuKeys }, sourceStoreKeys, certifyIdleStock, batch);
  const source = await queryPacket<SourceContext>(db, sourceSql(null));
  const rootGroups = buildTurnoverRootGroups(items);
  const physicalWarehouses = source.warehouses
    .filter((warehouse) => warehouse.storeKey && sourceStoreKeys.includes(warehouse.storeKey)
      && isUsableWarehouse(warehouse.name))
    .map((warehouse) => ({ ...warehouse, storeKey: storeIndex.bySource.get(warehouse.storeKey!) ?? warehouse.storeKey }))
    .sort((left, right) => left.name.localeCompare(right.name, "ru") || left.key.localeCompare(right.key));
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
  const selectedStoreKeys = new Set(selectedPhysical.map(({ key }) => key));
  const { byStore: activityByStore, network: activityInNetwork } = certifyIdleStock
    ? indexIdleActivity(source.idleStockActivity, storeIndex, selectedStoreKeys)
    : { byStore: new Map<string | null, Set<string | null>>(), network: new Set<string | null>() };
  const lateClosedShiftDays = new Set<string>();
  for (const [sourceStore, date] of source.lateClosedDays ?? []) {
    const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
    if (date >= params.from && date < params.to && selectedStoreKeys.has(store)) lateClosedShiftDays.add(`${store}|${date}`);
  }
  source.salesDays.length = source.receiptDays.length = source.idleStockActivity.length = 0;
  const unassignedActivity = activityByStore.get(null);
  const certifiedEmptyDays = new Map<string, boolean>();
  let receiptsWithoutRetailReport = false;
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
  const zeroStock: StockValue = { quantity: ZERO_AMOUNT, cost: includeCosts ? ZERO_AMOUNT : null, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
  const unknownStock: StockValue = { quantity: null, cost: null, exposure: null, pricedExposure: ZERO_AMOUNT };
  const zeroSales: DailyFact = { quantity: ZERO_AMOUNT, cost: ZERO_AMOUNT, revenue: ZERO_AMOUNT, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
  const unknownSales: DailyFact = { quantity: null, cost: null, revenue: null, exposure: null, pricedExposure: ZERO_AMOUNT };
  const stockAt = (pair: Pair, date: string): StockValue => snapshots.has(date)
    ? pair.stock.get(date) ?? zeroStock : unknownStock;
  const salesAt = (pair: Pair, date: string): DailyFact => {
    const observed = pair.sales.get(date);
    if (observed) return observed;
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
        if (certified) return zeroSales;
      }
      return unknownSales;
    }
    return zeroSales;
  };
  const rangeSales = (pair: Pair, from: string, to: string, denominator: number): TurnoverSales => {
    let quantity: Decimal | null = ZERO_AMOUNT, cost: Decimal | null = ZERO_AMOUNT, revenue: Decimal | null = ZERO_AMOUNT, estimated = false;
    for (const date of calendar(from, to)) {
      const day = salesAt(pair, date);
      quantity = addTurnoverAmounts(quantity, day.quantity);
      cost = addTurnoverAmounts(cost, day.cost);
      revenue = addTurnoverAmounts(revenue, day.revenue);
      estimated ||= day.costEstimated === true;
      if (quantity === null && cost === null && revenue === null) break;
    }
    return exactTurnoverSales(quantity, cost, revenue, denominator, estimated);
  };
  const norms = { defaults: params.norms.defaults, categories: Object.fromEntries(
    Object.entries(params.norms.categories).filter(([key]) => !isExcludedCategory(key) && (!blockedSkuKeys.has(key) || items.has(key)))
  ) };
  const consolidateStores = params.profile === "sample";
  // Prior calendar month/quarter ТБД: one extra query for every certified window, never a rebuilt daily report.
  const trackIdleWindows = !consolidateStores && params.groupBy === "sku" && output.kind !== "detail";
  const idleWindows = trackIdleWindows ? await loadIdleWindows(db, readiness, params, storeIndex, selectedStoreKeys,
    { selected: selectedSkus, blocked: blockedSkuKeys }, sourceStoreKeys) : null;
  const retainSkuAudit = Boolean(params.sku);
  const retainReportDaily = params.profile === "full" || params.groupBy === "day";
  const reportDaily = new Map<string, ExactDay>();
  const groupedDaily = new Map<string, Map<string, ExactDay>>();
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
  const brandOptions = new Map(source.brands.map((brand) => [brand.key, brand.name]));
  let missingBrand = false, missingUnit = false, unknownStore = false;
  const unitByRow = new Map<string, string>();
  const rollupKey = (row: TurnoverRow, token: string) => {
    if (consolidateStores) return row.sku!;
    const group = params.groupBy === "store" ? row.storeKey : params.groupBy === "category" ? row.categoryKey : row.brandKey;
    return `${params.groupBy}/${group ?? UNKNOWN}/${token}`;
  };

  const priceHistoryFrom = priceProof && [priceProof.floors.register, priceProof.floors.costDocuments, priceProof.floors.recounts].sort().at(-1)!;
  function processBatch(factsBatch: FactBatch, valuation: Valuation | null) {
    // Valuation keys are raw legal-entity references, not physical outlet keys.
    const pricedAmount = (store: string, sku: string, variant: string | null, at: string, inclusive: boolean, quantity: Decimal | null) => {
      const point = quantity && !quantity.isZero() && priceHistoryFrom && at.slice(0, 10) >= priceHistoryFrom
        ? valuation?.get(store, sku, variant, at, inclusive) : null;
      return {
        cost: point?.value ? multiplyTurnoverAmounts(quantity!, point.value) : quantity?.isZero() ? ZERO_AMOUNT : null,
        estimated: !!point?.value && !point.source.startsWith("accounting-")
      };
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
      let rowNorms = { ...norms.defaults };
      for (const ancestor of [...ancestors].reverse()) rowNorms = { ...rowNorms, ...norms.categories[ancestor] };
      if (category) rowNorms = { ...rowNorms, ...norms.categories[category] };
      else rowNorms = { ...rowNorms, ...norms.categories[UNKNOWN] };
      if (rowNorms.staleDays > rowNorms.criticalStaleDays || rowNorms.excessDays > rowNorms.stopDays) {
        throw new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["norms", "categories", category ?? UNKNOWN],
          message: "Унаследованные нормативы противоречат друг другу: критический порог ниже обычного" }]);
      }
      const storeName = physical?.name ?? (physicalKey === UNKNOWN ? "Магазин не указан" : `Магазин ${physicalKey}`);
      const rootGroup = rootGroups.get(sku);
      const pair: Pair = { key, store: physicalKey, sku, item, unit, unitToken: unitName ? unitKey! : `unknown:${sku}`,
        category, categoryName: category ? categoryOptions.get(category)?.name ?? items.get(category)?.name ?? `Категория ${category}` : "Категория не указана",
        rootGroupKey: rootGroup?.key ?? null, rootGroupName: rootGroup?.name ?? "Без группы",
        brand, brandName: brand ? brands.get(brand) ?? `Бренд не найден (${brand})` : "Бренд не указан",
        storeName, norms: rowNorms, minimum: minimumForStore(item, storeName), stock: new Map(), sales: new Map(),
        positiveDates: [], firstStock: null, orders: [], barcodes: barcodeIndex.get(sku) ?? [] };
      pairs.set(key, pair);
      return pair;
    };
    // An explicitly selected catalog SKU remains meaningful before the first
    // source day. Seed the requested shops without changing normal assortment.
    if (seededSku) {
      const selectedWarehouse = params.warehouse ? source.warehouses.find((warehouse) => warehouse.key === params.warehouse) : undefined;
      const warehousePhysical = selectedWarehouse
        ? storeIndex.byKey.get(storeIndex.bySource.get(selectedWarehouse.storeKey ?? UNKNOWN) ?? selectedWarehouse.storeKey ?? UNKNOWN)
        : undefined;
      const seedStores = params.store.length ? selectedPhysical : warehousePhysical ? [warehousePhysical] : selectedPhysical;
      for (const physical of seedStores) getPair(physical.sourceKeys[0] ?? UNKNOWN, seededSku);
      if (!seedStores.length) getPair(UNKNOWN, seededSku);
    }
    const mergeExposure = (into: Exposure, quantity: Decimal | null, cost: Decimal | null) => {
      const exposure = quantity?.abs() ?? null;
      into.exposure = addTurnoverAmounts(into.exposure, exposure);
      if (cost !== null && exposure !== null) into.pricedExposure = addTurnoverAmounts(into.pricedExposure, exposure);
    };
    for (const [store, sku, characteristic, facts] of factsBatch.stock) {
      const pair = getPair(store, sku);
      for (const [date, rawQuantity] of facts) {
        const quantity = decimalAmount(rawQuantity);
        const { cost, estimated } = includeCosts && date >= params.from
          ? pricedAmount(store, sku, characteristic, `${date} 00:00:00`, false, quantity) : { cost: null, estimated: false };
        let total = pair.stock.get(date);
        if (total) {
          total.quantity = addTurnoverAmounts(total.quantity, quantity);
          total.cost = addTurnoverAmounts(total.cost, cost);
        } else {
          total = { quantity, cost, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
          pair.stock.set(date, total);
        }
        mergeExposure(total, quantity, cost);
        if (quantity?.isZero() !== true) total.activity = true;
        if (estimated) total.stockCostEstimated = true;
      }
    }
    factsBatch.stock.length = 0;
    for (const [store, sku, characteristic, facts] of factsBatch.sales) {
      const pair = getPair(store, sku);
      for (const [at, rawQuantity, rawRevenue, positive, revenueActivity] of facts) {
        const date = at.slice(0, 10);
        const quantity = decimalAmount(rawQuantity);
        const revenue = decimalAmount(rawRevenue);
        const { cost, estimated } = pricedAmount(store, sku, characteristic, at, true, quantity);
        let total = pair.sales.get(date);
        if (total) {
          total.quantity = addTurnoverAmounts(total.quantity, quantity);
          total.cost = addTurnoverAmounts(total.cost, cost);
          total.revenue = addTurnoverAmounts(total.revenue, revenue);
        } else {
          total = { quantity, cost, revenue, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
          pair.sales.set(date, total);
        }
        mergeExposure(total, quantity, cost);
        if (positive) total.positive = true;
        if (positive || quantity?.isZero() !== true) total.quantityActivity = true;
        if (revenueActivity || revenue?.isZero() !== true) total.revenueActivity = true;
        if (estimated) total.costEstimated = true;
      }
    }
    factsBatch.sales.length = 0;
    for (const order of factsBatch.orders) getPair(order[0], order[1]).orders.push(order);
    factsBatch.orders.length = 0;
    // Full prior history seeds the observed assortment, even when a SKU is now
    // absent from every sparse snapshot. Grouping never changes this population.
    for (const [store, sku, date] of factsBatch.lastSales) {
      const pair = getPair(store, sku);
      if (date) pair.positiveDates.push(date);
    }
    for (const [store, sku, date] of factsBatch.firstStock) {
      const pair = getPair(store, sku);
      const day = shiftDate(date, -1);
      if (!pair.firstStock || day < pair.firstStock) pair.firstStock = day;
    }
    // A receipt alone never creates an assortment row; it only fills the purchase of an observed position.
    for (const [store, sku, rawQuantity, rawCost] of factsBatch.purchases) {
      const pair = pairs.get(pairKey(storeIndex.bySource.get(store) ?? store, sku));
      if (!pair) continue;
      const quantity = decimalAmount(rawQuantity), cost = decimalAmount(rawCost);
      pair.purchases = pair.purchases
        ? { quantity: addTurnoverAmounts(pair.purchases.quantity, quantity), cost: addTurnoverAmounts(pair.purchases.cost, cost) }
        : { quantity, cost };
    }
    factsBatch.purchases.length = 0;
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
    const makeRow = (pair: Pair): CalculatedPair => {
      const { from, to, comparisonFrom, comparisonTo } = params;
      const dates = calendar(from, to);
      const days = dates.length;
      const opening = stockAt(pair, from);
      const closing = stockAt(pair, to);
      const storeActivity = activityByStore.get(pair.store);
      let idleMember = certifyIdleStock && closing.quantity !== null
        && !unassignedActivity?.has(null) && !unassignedActivity?.has(pair.sku)
        && !storeActivity?.has(null) && !storeActivity?.has(pair.sku);
      const daily: ExactDay[] = [];
      const checkQuantity = params.mode !== "money";
      const checkMoney = params.mode !== "quantity";
      let zero = params.excludeZero && !opening.activity
        && (!checkQuantity || opening.quantity?.isZero() === true) && (!checkMoney || opening.cost?.isZero() === true);
      let exposure: Decimal | null = ZERO_AMOUNT, valued = ZERO_AMOUNT;
      for (let index = 0; index < dates.length; index++) {
        const date = dates[index]!;
        const stock = stockAt(pair, followingDates.get(date)!);
        const sale = salesAt(pair, date);
        if (idleMember && (sale.quantity?.isZero() !== true || pair.sales.has(date))) idleMember = false;
        zero &&= !stock.activity
          && (!checkQuantity || (stock.quantity?.isZero() === true && sale.quantity?.isZero() === true && !sale.quantityActivity))
          && (!checkMoney || (stock.cost?.isZero() === true && sale.cost?.isZero() === true && sale.revenue?.isZero() === true
            && !sale.quantityActivity && !sale.revenueActivity));
        daily.push({ date, unit: pair.unit, unitKey: pair.unitToken, quantity: stock.quantity, stockCost: stock.cost,
          ...(stock.stockCostEstimated ? { stockCostEstimated: true } : {}),
          salesQty: sale.quantity, salesCost: sale.cost, revenue: sale.revenue,
          ...(sale.costEstimated ? { salesCostEstimated: true } : {}),
          weight: days === 1 ? 1 : index === 0 || index === days - 1 ? 0.5 : 1 });
        exposure = addTurnoverAmounts(addTurnoverAmounts(exposure, stock.exposure), sale.exposure);
        valued = addTurnoverAmounts(addTurnoverAmounts(valued, stock.pricedExposure), sale.pricedExposure);
      }
      if (params.profile === "sample" && certifyIdleStock && !idleMember) uncertifiedIdleSkus.add(pair.sku);
      const averageQty = chronologicalTurnoverStock(daily, day => day.quantity).average;
      const averageCost = chronologicalTurnoverStock(daily, day => day.stockCost).average;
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
        return { days: length, current, previous, sales, previousSales, ...salesChanges(sales, previousSales) };
      });
      const horizon = windows.find((window) => window.days === params.horizon)!;
      const dailyQuantity = getTurnoverAmount(horizon.sales, "averageDailyQty");
      const stockDays = daysOfStock(closing.quantity, dailyQuantity);
      const positiveDates = pair.positiveDates;
      let lastSaleDate: string | null = null;
      for (let index = positiveDates.length - 1; index >= 0; index--) if (positiveDates[index]! < to) { lastSaleDate = positiveDates[index]!; break; }
      const daysWithoutMovement = lastSaleDate ? Math.max(0, dayCount(lastSaleDate, shiftDate(to, -1))) : null;
      const stockAgeDays = pair.firstStock && pair.firstStock < to ? Math.max(0, dayCount(pair.firstStock, shiftDate(to, -1))) : null;
      let openOrderQty: Decimal | null = ZERO_AMOUNT;
      let nextDeliveryDate: string | null = null;
      for (const order of pair.orders) {
        if (order[2].slice(0, 10) >= to) continue;
        let receiptQty: Decimal | null = ZERO_AMOUNT;
        for (const receipt of received.get(pairKey(order[3], pair.sku)) ?? []) {
          if (receipt[2].slice(0, 10) < to) receiptQty = addTurnoverAmounts(receiptQty, decimalAmount(receipt[3]));
        }
        const orderedQty = decimalAmount(order[4]);
        const balance = subtractTurnoverAmounts(orderedQty, receiptQty);
        const remaining = balance?.lt(0) ? ZERO_AMOUNT : balance;
        openOrderQty = addTurnoverAmounts(openOrderQty, remaining);
        const delivery = order[5] && order[5] >= "0002-01-01" ? order[5] : null;
        if (remaining?.gt(0) && delivery && (!nextDeliveryDate || delivery < nextDeliveryDate)) nextDeliveryDate = delivery;
      }
      const availabilityComplete = calendar(horizon.previous.from, horizon.current.to)
        .every(date => stockAt(pair, followingDates.get(date)!).quantity?.gt(0));
      const risk = evaluateTurnoverRisks({
        closingQty: amountNumber(closing.quantity), closingCost: amountNumber(closing.cost), closingCostExact: closing.cost,
        stockDays, periodQuantity: periodSales.quantity,
        recentQuantity: horizon.sales.quantity,
        sales14Quantity: windows.find(window => window.days === 14)?.sales.quantity ?? null, dailyQuantity: amountNumber(dailyQuantity),
        change: horizon.quantityChange, availabilityComplete, daysWithoutMovement, noSalesHistory: lastSaleDate === null,
        stockAgeDays, openOrderQty: amountNumber(openOrderQty), nextDeliveryDate, minimumStock: pair.minimum, asOf: shiftDate(to, -1)
      }, pair.norms);
      const quantityRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "quantity"), averageQty, days);
      const costRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "cost"), averageCost, days);
      const observedDays = daily.filter((day) => day.quantity !== null).length;
      const warehouse = params.warehouse ? source.warehouses.find((value) => value.key === params.warehouse) : null;
      // Without verified supplier receipts for the whole period a missing receipt is not a zero purchase.
      const purchases = !certifyPurchases ? null : pair.purchases ?? { quantity: ZERO_AMOUNT, cost: ZERO_AMOUNT };
      const row: TurnoverRow = {
        key: `${pair.key}/${from}/${to}`, name: pair.item.name, sku: pair.sku, article: pair.item.article,
        barcodes: pair.barcodes, storeKey: pair.store === UNKNOWN ? null : pair.store, storeName: pair.storeName,
        warehouseKey: params.warehouse ?? null, warehouseName: warehouse?.name ?? (params.warehouse ? `Склад ${params.warehouse}` : "Все склады"),
        categoryKey: pair.category, categoryName: pair.categoryName, brandKey: pair.brand, brandName: pair.brandName, unit: pair.unit,
        rootGroupKey: pair.rootGroupKey, rootGroupName: pair.rootGroupName,
        ...turnoverAmounts({ openingQty: opening.quantity, closingQty: closing.quantity, averageQty, openingCost: opening.cost,
          closingCost: closing.cost, averageCost, openOrderQty, purchaseQty: purchases?.quantity ?? null, purchaseCost: purchases?.cost ?? null }),
        ...(averageUsesEstimate(averageCost, daily) ? { stockCostEstimated: true } : {}),
        ...(opening.cost !== null && opening.stockCostEstimated ? { openingCostEstimated: true } : {}),
        ...(closing.cost !== null && closing.stockCostEstimated ? { closingCostEstimated: true } : {}),
        ...(idleMember && closing.quantity?.gt(0) ? { idleStock: true as const } : {}),
        ...(idleWindows ? { idlePrevMonth: idleWindows.verdict("month", pair.store, pair.sku),
          idlePrevQuarter: idleWindows.verdict("quarter", pair.store, pair.sku) } : {}),
        periodSales, comparisonSales, ...salesChanges(periodSales, comparisonSales), windows,
        turnoverQty: quantityRatio.coefficient, turnoverQtyDays: quantityRatio.days,
        turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days, stockDays, lastSaleDate, daysWithoutMovement,
        noSalesHistory: lastSaleDate === null, observedDays, expectedDays: days,
        outOfStockDays: observedDays === days ? daily.filter(day => day.quantity!.lte(0)).length : null,
        costCoveragePct: exposure === null ? null : exposure.isZero() ? 100 : amountNumber(multiplyTurnoverAmounts(valued, 100).div(exposure)),
        nextDeliveryDate, ...risk, daily: []
      };
      return { row, daily, zero };
    };
    if (params.sku && search) for (const [key, pair] of pairs) {
      if (!matchesCatalogSearch(pair.item, search) && !pair.barcodes.some(code => code.toLocaleLowerCase("ru").includes(search))) pairs.delete(key);
    }
    for (const pair of pairs.values()) {
      if (pair.category && !categoryOptions.has(pair.category) && !isExcludedCategory(pair.category)) {
        categoryOptions.set(pair.category, { key: pair.category, name: pair.categoryName });
      }
      if (pair.brand) brandOptions.set(pair.brand, pair.brandName); else missingBrand = true;
      missingUnit ||= pair.unit.startsWith("Единица не указана");
      unknownStore ||= pair.store === UNKNOWN;
    }
    const batchRows: TurnoverRow[] = [];
    const collect = (pair: Pair, calculated: CalculatedPair, eligible: boolean, networkIdle: boolean) => {
      const { row, daily, zero } = calculated;
      if (zero && !row.idleStock && !(networkIdle && getTurnoverAmount(row, "closingQty")?.isZero() === false)) return;
      missingPeriodSales ||= !hasTurnoverAmount(row.periodSales, "quantity");
      missingWindowSales ||= row.windows.some(window => !hasTurnoverAmount(window.sales, "quantity") || !hasTurnoverAmount(window.previousSales, "quantity"));
      if (includeCosts && !standardQuantity) missingMoney ||= !hasTurnoverAmount(row.periodSales, "cost") || !hasTurnoverAmount(row, "averageCost");
      if (!params.includeIncomplete && !eligible) {
        if (params.risk === "all" || row.risks.includes(params.risk)) excludedIncompleteRows++;
        return;
      }
      if (params.risk === "all" || row.risks.includes(params.risk)) {
        mergeDaily(reportDaily, daily);
        if (consolidateStores || params.groupBy === "store" || params.groupBy === "category" || params.groupBy === "brand") {
          const key = rollupKey(row, pair.unitToken);
          let days = groupedDaily.get(key);
          if (!days) { days = new Map(); groupedDaily.set(key, days); }
          mergeDaily(days, daily);
        }
      }
      const keepDaily = !consolidateStores && (params.auditGroup === row.key
        || (params.profile === "full" && retainSkuAudit)
        || Boolean(standardHistory));
      if (keepDaily) {
        const display = daily.map(dailyDto);
        if (standardHistory) standardHistory.retain(row, display);
        else row.daily = display;
      }
      unitByRow.set(row.key, pair.unitToken);
      batchRows.push(row);
    };
    if (!consolidateStores) {
      for (const pair of pairs.values()) {
        const calculated = makeRow(pair);
        collect(pair, calculated, includeTurnoverRow(calculated.row, params), false);
      }
    } else {
      // Certify and admit a network SKU before committing any of its stores to totals.
      // Buffer daily rows for just one SKU, including offsets at stores with negative stock.
      const members = new Map<string, Pair[]>();
      for (const pair of pairs.values()) {
        const group = members.get(pair.sku);
        if (group) group.push(pair); else members.set(pair.sku, [pair]);
      }
      for (const [sku, pairs] of members) {
        const calculated = pairs.map(makeRow);
        const idle = certifyIdleStock && !uncertifiedIdleSkus.has(sku) && !activityInNetwork.has(null)
          && !activityInNetwork.has(sku) && sumTurnoverAmounts(calculated, ({ row }) => getTurnoverAmount(row, "closingQty"))?.gt(0) === true;
        if (idle) idleNetworkSkus.add(sku);
        const eligible = calculated.map(({ row }) => includeTurnoverRow(row, params));
        const active = calculated.some(({ row }, i) => !row.idleStock && eligible[i]
          && (params.risk === "all" || row.risks.includes(params.risk)));
        calculated.forEach((value, i) => collect(pairs[i]!, value, idle || (active && eligible[i]!), idle));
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
        exact: row.exact, stagnantCost: row.stagnantCost,
        velocity: getTurnoverAmount(row.windows.find(window => window.days === params.horizon)!.sales, "averageDailyQty")
      });
    }
  }

  function riskFiltered<R extends Atom>(rows: R[]): R[] {
    const risk = params.risk;
    return risk === "all" ? rows : rows.filter(row => row.risks.includes(risk));
  }
  const batchSkus = selectedSkus ?? source.batchSkus.filter(key => !blockedSkuKeys.has(key));
  // Unit prices: accounting → document → latest assigned purchase price (outlet → city → network) → history → recount.
  // The selection is valued; every retail outlet may lend a purchase price, so a store filter never narrows donors.
  const priceDirectory = priceProof ? await loadPriceDirectory(db) : null;
  const rawStoreNames = new Map(directory.stores.map(({ key, name }) => [key, name]));
  const priced = priceDirectory
    ? buildPriceStores(storeIndex, rawStoreNames, priceDirectory.priceKinds, new Set(selectedPhysical.map(({ key }) => key)))
    : { stores: [] as PriceStore[], donors: [] as PriceStore[] };
  const priceStoreKeys = priced.stores.map(({ key }) => key);
  const assignedKinds = new Set([...priced.stores, ...priced.donors].map(({ priceKind }) => priceKind).filter((kind): kind is string => !!kind));
  const priceKinds: PriceKind[] = (priceDirectory?.kinds ?? []).filter(({ key }) => assignedKinds.has(key));
  for (let offset = 0; offset < batchSkus.length; offset += FACT_BATCH_SKUS) {
    const keys = batchSkus.slice(offset, offset + FACT_BATCH_SKUS);
    const facts = await queryPacket<FactBatch>(db, sourceSql(keys));
    const valuation = priceProof
      ? new Valuation(priced.stores, priced.donors, priceKinds,
        await loadPriceFacts(db, priceStoreKeys, priceKinds.map(({ key }) => key), keys, sourceTo, priceProof), priceProof.cutoff)
      : null;
    processBatch(facts, valuation);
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
  const sortValue = (row: TurnoverRow): number | null => params.sort === "no-movement" ? row.daysWithoutMovement
    : params.sort === "sales-decline" ? row.quantityChange.pct
    : params.mode === "money" ? row.turnoverCost : row.turnoverQty;
  rows.sort((a, b) => {
    if (params.sort === "name") return params.groupBy === "sku"
      ? compareTurnoverPresentationRows(a, b, params.profile !== "sample")
      : a.name.localeCompare(b.name, "ru") || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    if (params.sort === "stock-cost") {
      const left = a.closingCost, right = b.closingCost;
      if (left !== null && right !== null && left !== right) return right - left;
      if (a.exact?.closingCost !== undefined || b.exact?.closingCost !== undefined) {
        const leftExact = getTurnoverAmount(a, "closingCost"), rightExact = getTurnoverAmount(b, "closingCost");
        if (leftExact === null && rightExact !== null) return 1;
        if (rightExact === null && leftExact !== null) return -1;
        if (leftExact !== null && rightExact !== null) {
          const order = rightExact.cmp(leftExact);
          if (order) return order;
        }
      } else if (left === null && right !== null) return 1;
      else if (right === null && left !== null) return -1;
    } else {
      const left = sortValue(a), right = sortValue(b);
      if (left === null && right !== null) return 1;
      if (right === null && left !== null) return -1;
      if (left !== null && right !== null && left !== right) return params.sort === "no-movement" ? right - left : left - right;
    }
    return a.name.localeCompare(b.name, "ru") || a.key.localeCompare(b.key);
  });
  const allAtoms: Atom[] = compactPreview?.rows ?? atomicRows;
  const visiblePreview = compactPreview && riskFiltered(compactPreview.rows)
    .sort((a, b) => compareTurnoverPresentationRows(a, b, true));
  const visibleAtomic = visiblePreview ?? visibleFull;
  const displayRows = visiblePreview ?? rows;
  const totals = buildTurnoverTotals(visibleAtomic, unitByRow, reportDaily, pieceUnitKeys, params, inputs);
  if (standardQuantity) missingMoney = visibleAtomic.some(row => !hasTurnoverAmount(row, "averageCost") || !hasTurnoverAmount(row.periodSales, "cost"));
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
  if (lateClosedShiftDays.size) warningSet.add(`Смена закрыта на следующий день: для ${lateClosedShiftDays.size} дней магазинов (${new Set([...lateClosedShiftDays].map((entry) => entry.split("|")[0])).size}) нет отчёта за сам день, но все его чеки вошли в отчёт, сформированный не позднее следующего дня. День считается закрытым без продаж, продажи учтены в день формирования отчёта (дата 1С).`);
  if (receiptsWithoutRetailReport) warningSet.add("В части дней есть проведённые чеки, но нет розничного отчёта магазина (возможна незакрытая смена); продажи этих дней неизвестны, не заменены нулём и не смешаны с чеками.");
  if (missingMoney) warningSet.add("Часть денежных показателей недоступна из-за пропусков снимков или учётных цен. Нулевая, отрицательная или пустая цена не считается бесплатным товаром и не заменяется более старой ценой.");
  if (!standardQuantity && (!source.brands.length || missingBrand)) warningSet.add("Справочник брендов не заполнен или привязки отсутствуют. Бренд по названию товара не угадывается.");
  if (missingUnit) warningSet.add("У части SKU нет подтверждённой базовой единицы. Такие SKU не суммируются между собой и не участвуют в перемещениях.");
  if (visibleAtomic.length && totals.overall.unit === null) warningSet.add("Общее количество, количественные коэффициенты и дни запаса не рассчитаны: в отборе разные или неизвестные базовые единицы. Денежные суммы не зависят от единиц.");
  if (!standardQuantity) {
    if (params.norms.defaults.highStockCost === null) warningSet.add("Денежный порог высокого запаса по умолчанию не задан; правило замораживания средств применимо только к категориям с явно заданным порогом.");
    warningSet.add("Себестоимость продаж рассчитана по количеству и цене на момент розничного отчёта, а не по бухгалтерскому списанию партий; розничная выручка не участвует в коэффициенте.");
    warningSet.add("Исторические статусы заказов не версионируются: учтены текущие незакрытые проведённые заказы, созданные до даты отчёта, за вычетом проведённых к той дате поступлений.");
    warningSet.add("Штрихкоды получены из проведённых чеков до конца периода; это наблюдаемые значения, не полный справочник карточек товара.");
  }
  categoryOptions.set(UNKNOWN, { key: UNKNOWN, name: "Категория не указана" });
  brandOptions.set(UNKNOWN, "Бренд не указан");
  const emptyAmount = !excludedIncompleteRows && snapshots.has(params.to) ? ZERO_AMOUNT : null;
  const stockCost = allAtoms.length ? sumTurnoverAmounts(allAtoms, row => getTurnoverAmount(row, "closingCost")) : emptyAmount;
  const costCoverages = allAtoms.map(row => inputs(row).costCoveragePct);
  const sumFrozen = (threshold: "d30" | "d60" | "d90") => allAtoms.length
    ? sumTurnoverAmounts(allAtoms, row => getTurnoverAmount(inputs(row).stagnantCost, threshold)) : emptyAmount;
  if (output.kind === "preview") output.rows = visiblePreview ?? rows.map(previewRow);
  else output.rows = rows;
  return {
    params, comparison: { from: params.comparisonFrom, to: params.comparisonTo, days: expectedDates.length }, norms,
    rows: output.rows, daily: retainReportDaily ? [...reportDaily.values()].sort((a, b) => a.date.localeCompare(b.date) || a.unit.localeCompare(b.unit, "ru")).map(dailyDto) : [], transfers,
    totals, excludedIncompleteRows, populationFiltered: params.includeIncomplete ? undefined : true, idleStockCertified: certifyIdleStock,
    ...(idleWindows ? { idleWindows: idleWindows.windows } : {}),
    summary: {
      rowCount: params.groupBy === "day" ? reportDaily.size : output.rows.length,
      totalRowCount: allAtoms.length, skuCount: new Set(allAtoms.map((row) => row.sku)).size,
      ...turnoverAmounts({ stockCost, frozen30Cost: sumFrozen("d30"), frozen60Cost: sumFrozen("d60"), frozen90Cost: sumFrozen("d90") }),
      ...(stockCost !== null && allAtoms.some(row => row.closingCostEstimated) ? { stockCostEstimated: true } : {}),
      noSalesCount: allAtoms.filter((row) => row.risks.includes("no-sales")).length,
      overstockCount: allAtoms.filter((row) => row.risks.includes("overstock")).length,
      deficitCount: allAtoms.filter((row) => row.risks.includes("deficit")).length,
      stagnantCount: allAtoms.filter((row) => row.risks.includes("stagnant")).length,
      costCoveragePct: !costCoverages.length ? null : costCoverages.some((value) => value === null) ? null
        : costCoverages.reduce<number>((total, value) => total + value!, 0) / costCoverages.length,
      stockCoveragePct: observedDays / expectedDates.length * 100
    },
    options: {
      stores: sortOptions([
        ...storeIndex.stores.filter((store) => params.storeScope === "all" || store.retailActive
          || selectedPhysical.some((selected) => selected.key === store.key)).map(({ key, name }) => ({ key, name })),
        ...(unknownStore ? [{ key: UNKNOWN, name: "Магазин не указан" }] : [])
      ]),
      warehouses: physicalWarehouses,
      categories: sortOptions([...categoryOptions.values()]),
      brands: sortOptions([...brandOptions].map(([key, name]) => ({ key, name }))),
      skus: sortOptions([...items.values()].filter(item => !item.folder)
        .map((item) => ({ key: item.key, name: `${item.name}${item.article ? ` · ${item.article}` : ""}` })))
    },
    coverage: {
      firstStockDate: source.bounds.firstStock, lastStockDate: source.bounds.lastStock,
      firstSalesDate: source.bounds.firstSales, lastSalesDate: source.bounds.lastSales,
      missingStockDates, observedDays, expectedDays: expectedDates.length, requestedTo
    },
    methodology: [
      ...(priceProof ? [
        `История себестоимости подтверждена с ${priceHistoryFrom}; более ранние продажи не оцениваются.`,
        `Закупочные цены — из подтверждённой загрузки до ${priceProof.cutoff} (не включая этот момент).`
      ] : []),
      "Период API [from,to), правая граница исключена; даты — сохранённые календарные даты 1С без пересчёта часового пояса. Текущий остаток означает конец выбранного периода, не сегодняшний остаток.",
      "Снимок на следующую полночь — конец предыдущего рабочего дня. Начало и конец периода — точные снимки from и to. Средний остаток — взвешенное среднее только положительных дневных закрытий: крайние даты имеют вес ½, остальные — 1. При единственном закрытии вес 1. Пропуск делает результат неизвестным. SKU, отсутствующий в существующем сетевом снимке, имеет нулевой остаток.",
      "Продажи и возвраты — строки проведённых неудалённых отчётов о розничных продажах. Возвраты уменьшают количество и розничную сумму один раз, независимо от записанного знака. Перемещения, списания и корректировки не считаются продажами, но уже отражены в остатках.",
      "День без розничного отчёта считается нулевым только при проверенной полной загрузке розничных отчётов и чеков за этот день и отсутствии проведённых чеков физического магазина. Чеки при отсутствии отчёта могут означать незакрытую смену: такой день остаётся н/д. Непроверенные, текущие и будущие дни не превращаются в нули.",
      "Закрытие смены: 1С датирует отчёт о розничных продажах моментом формирования, смена длится не более 24 часов. День без отчёта считается закрытым только если ВСЕ его проведённые чеки привязаны к проведённым отчётам, сформированным в тот же день или на следующий (строго D+1). Такой день не продаёт: продажи остаются на дате отчёта. Более позднее закрытие, чек без привязки или отчёт вне загруженного окна оставляют день н/д.",
      "Среднедневные продажи за произвольный период делятся на max(1,N−1). Оперативные окна делятся на настоящие 7/14/30 календарных дней; предыдущее окно той же длины непосредственно предшествует текущему. Процент при нулевой/отрицательной базе не рассчитывается.",
      "Стоимость: подтверждённая учётная цена (активный регистр точного магазина/SKU/характеристики → документ установки этого магазина → общий документ) имеет приоритет. Если учётной цены нет, применяется расчётная оценка: последняя известная назначенная закупочная цена на текущую дату (свой магазин → город → другая точка сети), затем историческая закупочная цена магазина и пересчёт товара. Оценка отмечена «расчётная» и не является бухгалтерской себестоимостью. Неизвестная характеристика не получает цену базовой характеристики.",
      "Розничные продажи и возвраты оцениваются на точное время отчёта, включая цену с тем же временем. Для снимка остатка цена ровно на его время не включается. Количество × цена — сопоставимая оценка по учётной цене, не фактическая стоимость партий. Выручка показана отдельно в исходных суммах 1С, с содержащимся в них НДС.",
      "Количество группируется по базовой единице 1С, а не по её отображаемому названию. Литры, килограммы и штуки не складываются.",
      "Магазин — физическая точка: ключи catalog_magaziny с одинаковым точным адресом от «г.» объединяются, остатки и продажи юридических лиц суммируются, а себестоимость каждого исходного ключа применяется до объединения. По умолчанию retail-охват включает только физические магазины с проведёнными розничными отчётами; офисы и отделы доступны явно через storeScope=all. Склад по умолчанию — склад выбранного магазина; удалённые и помеченные «не использовать» склады исключены.",
      "excludeZero исключает только подтверждённые нулевые строки за весь период в выбранном режиме. Пропуски, ненулевой остаток и движения, взаимно погашающиеся в итоговой сумме, не считаются нулевой строкой.",
      "По умолчанию в отбор входят строки с полным расчётом и товары с положительным конечным остатком без продаж, возвратов и закупок за проверенный период. Закупка — проведённое поступление товара, а не заказ поставщику. Дни оборота при нулевых продажах не определены. includeIncomplete=true дополнительно возвращает прочие строки с недоступными значениями.",
      "Классификация — текущая товарная группа карточки, иначе ближайшая папка номенклатуры. Фильтр родительской категории включает потомков по связям справочника. Исключённые ветки и отдельные расходники не входят в расчёт. SKU отбирается по точной ссылке. Нормативы наследуются от родительских папок к ближайшей категории. Историческая классификация и бренды из названий не восстанавливаются.",
      "Дни без движения считаются до последнего дня выбранного периода по последней положительной продаже SKU в конкретном магазине за всю доступную историю; возвраты её не обновляют. При полном отсутствии продаж возраст без движения ограничен первой наблюдаемой положительной доступностью SKU.",
      "Дни запаса = конечный остаток / среднедневные нетто-продажи выбранного горизонта. Цель 30 дней — редактируемое прикладное значение, не норма 1С. Целевое количество = max(спрос × max(целевые дни, известный срок поставки), известный минимум карточки); открытые заказы вычитаются из заказа. Нулевой наблюдаемый спрос не создаёт заказ только ради минимума. Денежный порог и срок поставки неизвестны, пока явно не заданы; минимум карточки используется лишь при подтверждённом сопоставлении магазина с нормативным полем 1С.",
      "Риски и решения консультативны. Падение спроса и стабильность требуют положительных остатков на всех дневных закрытиях обоих окон. Открытые заказы уменьшают рекомендуемый заказ; срок поставки расширяет целевой горизонт, если задан. Дата ожидаемой поставки берётся из документа заказа и может быть просрочена.",
      "Перемещения — тот же SKU и подтверждённая единица между разными магазинами; общий объём ограничен излишком донора и потребностью получателя после открытых заказов. Заказы и остатки не изменяются.",
      "Итоговая денежная сумма неизвестна, если неизвестен любой её компонент. Покрытие стоимости строки — доля оценённого абсолютного количества остатков и движений до взаимозачёта; сводное покрытие — среднее процентов строк без сложения разных физических единиц.",
      "Счётчики рисков и суммы сводки относятся к SKU/магазинам после фильтров измерений и поиска, до фильтра риска и группировки. Количество видимых строк — после группировки. Групповые коэффициенты пересчитаны из сумм; риски и рекомендации групп — сводка атомарных правил, не новая классификация суммы.",
      "Общий итог и итоги магазинов относятся ко всему отбору после фильтров, независимо от страницы. Средний остаток пересчитывается по суммарным дневным остаткам соответствующего отбора; коэффициент равен продажам, делённым на средний остаток. Количества суммируются только для одной известной базовой единицы. Пустой отбор не подтверждает нулевую историю.",
      "В профиле sample каждая строка — один SKU: дневные количества, денежные остатки и продажи объединены по всем выбранным магазинам и складам; средние и коэффициенты пересчитаны из объединённых значений. Разные SKU и их учётные единицы не смешиваются. rows.daily сохраняется для всех товаров, а общий daily не дублируется.",
      "В аналитических профилях общий daily передаёт дневные значения выбранной совокупности и фильтра риска раздельно по единицам. В группировке по дням основной лист Excel использует только daily; rows пуст, окна 7/14/30 по каждой отдельной дате не формируются. В остальных аналитических группировках подробный rows.daily передаётся при выборе конкретного SKU либо только для строки с точным ключом auditGroup при неизменных применённых фильтрах и группировке."
    ],
    warnings: [...warningSet], generatedAt: new Date().toISOString()
  };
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
