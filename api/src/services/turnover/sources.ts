import { Prisma } from "@prisma/client";
import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { type StoreDirectoryEntry } from "../turnover-stores.js";
import { EMPTY_GUID, UNKNOWN } from "../turnover-catalog.js";
import { type TurnoverCatalogNode } from "../turnover-presentation.js";
import type { TurnoverOption } from "../turnover-types.js";
import { sourceTables, type LegacyHistory } from "../legacy-history.js";
import { shiftDate } from "./schema.js";
import { type Item, type SourceContext, type CatalogSkuScope, type SourceClient, type NormalizedTurnoverRequest } from "./types.js";

export const FACT_BATCH_SKUS = 32;
export function table(name: string) { return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`); }
export function pairKey(store: string, sku: string) { return `${store}\u0000${sku}`; }
export function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export async function loadTurnoverCatalog(db: SourceClient, includeSkus: boolean) {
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

export function sortOptions<T extends TurnoverOption>(values: T[]) {
  return values.sort((a, b) => a.name.localeCompare(b.name, "ru") || a.key.localeCompare(b.key));
}

// PostgreSQL's C collation does not fold Cyrillic case. Compare keys and
// catalog fields in Node; only the direct SKU path also has observed barcodes.
export function matchesCatalogSearch(item: Item, needle: string) {
  return item.name.toLocaleLowerCase("ru").includes(needle) || item.article?.toLocaleLowerCase("ru").includes(needle)
    || item.code?.toLocaleLowerCase("ru").includes(needle) || item.key.toLocaleLowerCase("ru").includes(needle);
}

export type StoreDirectory = { stores: StoreDirectoryEntry[]; active: Set<string> };

// The retail network is a physical-outlet view of catalog_magaziny, not a
// legal-entity view. Activity is the only reliable retail signal in this source.
export async function loadStoreDirectory(to?: string, db: SourceClient = prisma, history: LegacyHistory | null = null): Promise<StoreDirectory> {
  const { table } = sourceTables(history);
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


export const warehouseCondition = (warehouse: string | undefined, expression: Prisma.Sql) =>
  warehouse ? Prisma.sql`${expression} = ${warehouse}` : Prisma.sql`true`;
export const unknownReference = (expression: Prisma.Sql) =>
  Prisma.sql`(${expression} is null or ${expression} in ('', ${EMPTY_GUID}, ${UNKNOWN}))`;
export const skuCondition = (catalogSkus: CatalogSkuScope, expression: Prisma.Sql) => catalogSkus.selected
  ? Prisma.sql`${expression} = any(${catalogSkus.selected}::text[])`
  : catalogSkus.blocked.size
    ? Prisma.sql`${expression} not in (select unnest(${[...catalogSkus.blocked]}::text[]))`
    : Prisma.sql`${expression} is not null`;

/**
 * Distinct (sku, header store, warehouse store) of every sale, return, supplier receipt and cheque line
 * dated in [from, to). Needs the `warehouse_map` and `report_headers` CTEs.
 */
export function idleActivitySql(from: string, to: string, warehouse: string | undefined, catalogSkus: CatalogSkuScope, history: LegacyHistory | null): Prisma.Sql {
  const { table, sameSchema } = sourceTables(history);
  const saleLines = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const receipts = table("document_postuplenie_tovarov");
  const receiptLines = table("document_postuplenie_tovarov_tovary");
  const activityRetailLines = (lines: Prisma.Sql) => Prisma.sql`
    select l.nomenklatura_key as sku, r.magazin_key as header_store, l.sklad_key as warehouse
    from report_headers r join ${lines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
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
        from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
        where d.posted = true and d.deletion_mark is not true
          and d.date >= ${from}::timestamp and d.date < ${to}::timestamp
        union all
        select l.nomenklatura_key, d.magazin_key, null::text
        from ${table("document_chek_kkm")} d join ${table("document_chek_kkm_tovary")} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
        where d.posted = true and d.deletion_mark is not true
          and d.date >= ${from}::timestamp and d.date < ${to}::timestamp
      ) a left join warehouse_map w on w.ref_key = a.warehouse
      where (${skuCondition(catalogSkus, Prisma.sql`a.sku`)} or ${unknownReference(Prisma.sql`a.sku`)})
        ${warehouse ? Prisma.sql`and (${warehouseCondition(warehouse, Prisma.sql`a.warehouse`)} or ${unknownReference(Prisma.sql`a.warehouse`)})` : Prisma.empty}
    ) activity), '[]'::jsonb)`;
}

export type IdleWindowSource = {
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
export function idleWindowSourceQuery(
  params: NormalizedTurnoverRequest, catalogSkus: CatalogSkuScope, sourceStoreKeys: string[], windows: { from: string; to: string }[],
  history: LegacyHistory | null
): Prisma.Sql {
  const { table, sameSchema, schemaColumn } = sourceTables(history);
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
      from report_headers r join ${lines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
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
    'activity', ${idleActivitySql(from, to, params.warehouse, catalogSkus, history)},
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
      select r.ref_key, r.date, r.magazin_key${schemaColumn("r")} from ${reports} r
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

/** First stock snapshot and first sales day a report reads, including its operational windows. */
export function sourceStart(params: Pick<NormalizedTurnoverRequest, "groupBy" | "from" | "to" | "comparisonFrom">) {
  const earliestOperational = shiftDate(params.groupBy === "day" ? params.from : params.to, -60);
  const stockFrom = params.from < earliestOperational ? params.from : earliestOperational;
  return { stockFrom, salesFrom: [stockFrom, params.comparisonFrom].sort()[0]! };
}

/**
 * Last positive sale before the report window and first positive stock of every position. Read once for all SKUs:
 * both need the whole history, and reading it again for each batch took most of the report time.
 */
export function positionAgesQuery(
  params: NormalizedTurnoverRequest, sourceStoreKeys: string[], skus: string[], history: LegacyHistory | null
): Prisma.Sql {
  const { table, sameSchema, schemaColumn } = sourceTables(history);
  const balances = table("accumulation_register_tovary_na_skladah_balance");
  const reports = table("document_otchet_o_roznichnyh_prodazhah");
  const saleLines = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const { salesFrom } = sourceStart(params);
  const known = (value: Prisma.Sql) => Prisma.sql`nullif(nullif(${value}, ''), ${EMPTY_GUID})`;
  const movementStore = Prisma.sql`coalesce(${known(Prisma.sql`r.magazin_key`)}, ${known(Prisma.sql`w.store_key`)}, ${UNKNOWN})`;
  const stockStore = Prisma.sql`coalesce(${known(Prisma.sql`w.store_key`)}, ${UNKNOWN})`;
  const storeCondition = (expression: Prisma.Sql) => sourceStoreKeys.length
    ? Prisma.sql`${expression} in (${Prisma.join(sourceStoreKeys)})` : Prisma.sql`false`;
  const scopeWarehouse = (expression: Prisma.Sql) => warehouseCondition(params.warehouse, expression);
  const itemCondition = (expression: Prisma.Sql) => Prisma.sql`${expression} = any(${skus}::text[])`;
  // Full reports keep SKUs whose only recorded movement is a prior return.
  // Summary files do not need that historic seed and avoid the extra scan.
  const priorReturnSeed = params.profile === "full" ? Prisma.sql`
      union all
      select ${movementStore}, l.nomenklatura_key, null::date
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date < ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      group by 1, 2` : Prisma.empty;
  return Prisma.sql`
    with warehouse_map as materialized (
      select ref_key, max(nullif(nullif(magazin_key, ''), ${EMPTY_GUID})) as store_key from ${table("catalog_sklady")} group by ref_key
    ),
    report_headers as not materialized (
      select r.ref_key, r.date, r.magazin_key${schemaColumn("r")} from ${reports} r
      where r.posted = true and r.deletion_mark is not true and r.date < ${salesFrom}::timestamp
    ),
    prior_movements as (
      select ${movementStore} as store_key, l.nomenklatura_key as sku,
        max(r.date::date) filter (where l.kolichestvo > 0) as day
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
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
    )
    select jsonb_build_object(
      'lastSales', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(day, 'YYYY-MM-DD'))) from last_sales), '[]'::jsonb),
      'firstStock', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(day, 'YYYY-MM-DD'))) from first_stock), '[]'::jsonb)
    ) as data`;
}

// Read coverage and candidate keys once. Fact queries never fetch history
// for more than one already eligible SKU batch.
export function turnoverSourceQuery(
  params: NormalizedTurnoverRequest, catalogSkus: CatalogSkuScope, sourceStoreKeys: string[],
  certifyIdleStock: boolean, batch: string[] | null, history: LegacyHistory | null,
  /** `partition` streams one series of every SKU, a row per batch; `series: false` leaves both series out of a batch packet. */
  { series = true, partition }: { series?: boolean; partition?: "stock" | "sales" } = {}
): Prisma.Sql {
  const { table, sameSchema, schemaColumn } = sourceTables(history);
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
  const { stockFrom, salesFrom } = sourceStart(params);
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
    ? idleActivitySql(params.from, params.to, params.warehouse, catalogSkus, history) : Prisma.sql`'[]'::jsonb`;
  const headerCtes = Prisma.sql`
    warehouse_map as materialized (
      select ref_key, max(nullif(nullif(magazin_key, ''), ${EMPTY_GUID})) as store_key,
        max(description) as description from ${warehouseTable} group by ref_key
    ),
    report_headers as not materialized (
      select r.ref_key, r.date, r.magazin_key${schemaColumn("r")} from ${reports} r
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
      join ${saleLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
      left join warehouse_map w on w.ref_key = l.sklad_key
      where ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      union
      select l.nomenklatura_key from report_headers r
      join ${returnLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
      left join warehouse_map w on w.ref_key = l.sklad_key
      where ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
        ${params.profile === "full" ? Prisma.empty : Prisma.sql`and r.date >= ${salesFrom}::timestamp`}
      union
      select l.nomenklatura_key from ${orders} d join ${orderLines} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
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
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
      left join warehouse_map w on w.ref_key = l.sklad_key
      where nullif(nullif(r.magazin_key, ''), ${EMPTY_GUID}) is null
        and ${scopeWarehouse(Prisma.sql`l.sklad_key`)} and ${storeCondition(movementStore)}
      union
      select ${movementStore}, r.date::date
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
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
  const barcodeCte = includeBarcodes ? Prisma.sql`
    recorded_barcodes as (
      select sku, array_agg(code order by code) as codes from (
        select l.nomenklatura_key as sku, trim(l.shtrihkod) as code
        from ${table("document_chek_kkm")} d join ${table("document_chek_kkm_tovary")} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
        where d.posted = true and d.deletion_mark is not true and d.date < ${params.to}::timestamp
          and nullif(trim(l.shtrihkod), '') is not null and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        group by l.nomenklatura_key, trim(l.shtrihkod)
      ) distinct_codes group by sku
    )` : Prisma.sql`
    recorded_barcodes as (select null::text as sku, '{}'::text[] as codes where false)`;
  const movementCtes = Prisma.sql`
    movements as materialized (
      select r.date as at, ${movementStore} as store_key, l.nomenklatura_key as sku,
        ${variant(Prisma.sql`l.harakteristika_key`)} as characteristic,
        l.kolichestvo::numeric as qty, l.summa::numeric as revenue, coalesce(l.kolichestvo, 0) > 0 as positive
      from report_headers r join ${saleLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
      left join warehouse_map w on w.ref_key = l.sklad_key
      where r.date >= ${salesFrom}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(movementStore)} and ${scopeWarehouse(Prisma.sql`l.sklad_key`)}
      union all
      select r.date, ${movementStore}, l.nomenklatura_key,
        ${variant(Prisma.sql`l.harakteristika_key`)},
        -abs(l.kolichestvo::numeric), -abs(l.summa::numeric), false
      from report_headers r join ${returnLines} l on l."_parent_ref_key" = r.ref_key${sameSchema("l", "r")}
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
    )`;
  const stockCtes = Prisma.sql`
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
    )`;
  if (partition) {
    const [ctes, source] = partition === "sales" ? [movementCtes, Prisma.raw("sales_series")] : [stockCtes, Prisma.raw("stock_series")];
    return Prisma.sql`
    with ${headerCtes}, batch_items as materialized (
      select ref_key, ((position - 1) / ${FACT_BATCH_SKUS}::int)::int as batch
      from unnest(${batch}::text[]) with ordinality as listed(ref_key, position)
    ), ${ctes}
    select i.batch, jsonb_agg(jsonb_build_array(s.store_key, s.sku, s.characteristic, s.days)) as data
    from (select * from ${source} offset 0) s join batch_items i on i.ref_key = s.sku
    group by i.batch order by i.batch`;
  }
  return Prisma.sql`
    with ${headerCtes}, batch_items as materialized (select unnest(${batch}::text[]) as ref_key),
${series ? Prisma.sql`${movementCtes}, ${stockCtes},` : Prisma.empty}
    ordered as (
      select ${orderStore} as store_key, l.nomenklatura_key as sku, d.date as at, d.ref_key,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo::numeric) end::text as qty,
        d.data_postupleniya::date as delivery
      from ${orders} d join ${orderLines} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted = true and d.deletion_mark is not true and d.zakryt is not true
        and d.date < ${params.to}::timestamp and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(orderStore)} and ${scopeWarehouse(Prisma.sql`d.sklad_key`)}
      group by 1, 2, 3, 4, 6
    ),
    received as (
      select d.zakaz_postavschiku_key as order_key, l.nomenklatura_key as sku, d.date as at,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo::numeric) end::text as qty
      from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
      where d.posted = true and d.deletion_mark is not true and d.date < ${params.to}::timestamp
        and d.zakaz_postavschiku_key in (select ref_key from ordered)
        and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
      group by 1, 2, 3
    ),
    purchases as (
      select ${orderStore} as store_key, l.nomenklatura_key as sku,
        case when bool_or(l.kolichestvo is null) then null else sum(l.kolichestvo::numeric) end::text as qty,
        case when bool_or(l.summa is null) then null else sum(l.summa::numeric) end::text as cost
      from ${receipts} d join ${receiptLines} l on l."_parent_ref_key" = d.ref_key${sameSchema("l", "d")}
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted = true and d.deletion_mark is not true
        and d.date >= ${params.from}::timestamp and d.date < ${params.to}::timestamp
        and ${itemCondition(Prisma.sql`l.nomenklatura_key`)}
        and ${storeCondition(orderStore)} and ${scopeWarehouse(Prisma.sql`d.sklad_key`)}
      group by 1, 2
    ),
    ${barcodeCte}
    select jsonb_build_object(
      'stock', ${series ? Prisma.sql`coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, days)) from stock_series), '[]'::jsonb)` : Prisma.sql`'[]'::jsonb`},
      'sales', ${series ? Prisma.sql`coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, characteristic, days)) from sales_series), '[]'::jsonb)` : Prisma.sql`'[]'::jsonb`},
      'orders', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), ref_key, qty, to_char(delivery, 'YYYY-MM-DD'))) from ordered), '[]'::jsonb),
      'receipts', coalesce((select jsonb_agg(jsonb_build_array(order_key, sku, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), qty)) from received), '[]'::jsonb),
      'purchases', coalesce((select jsonb_agg(jsonb_build_array(store_key, sku, qty, cost)) from purchases), '[]'::jsonb),
      'barcodes', coalesce((select jsonb_agg(jsonb_build_array(sku, codes)) from recorded_barcodes), '[]'::jsonb)
    ) as data
  `;
}

export async function queryPacket<T>(db: SourceClient, query: Prisma.Sql): Promise<T> {
  const rows = await db.$queryRaw<{ data: T }[]>(query);
  if (!rows[0]?.data) throw new Error("Источник отчёта оборачиваемости не вернул данные");
  return rows[0].data;
}

/**
 * Reads a batch-numbered series through a server cursor: the table is read and sorted once for the whole report,
 * while this process holds one batch at a time. Must be called with rising batch numbers inside a transaction.
 */
export async function openSeries<T>(db: SourceClient, partition: "stock" | "sales", query: Prisma.Sql): Promise<(batch: number) => Promise<T[]>> {
  const cursor = Prisma.raw(`turnover_${partition}`);
  // All rows are fetched, so plan for the total cost instead of a fast first row.
  await db.$queryRaw(Prisma.sql`select set_config('cursor_tuple_fraction', '1', true)`);
  // The planner underestimates the item list and would look up every item's stock by index: minutes of random reads.
  if (partition === "stock") await db.$queryRaw(Prisma.sql`select set_config('enable_nestloop', 'off', true)`);
  await db.$queryRaw(Prisma.sql`declare ${cursor} no scroll cursor for ${query}`);
  let row: { batch: number; data: T[] } | undefined, ended = false;
  return async batch => {
    while (!ended && (!row || row.batch < batch)) {
      [row] = await db.$queryRaw<{ batch: number; data: T[] }[]>(Prisma.sql`fetch 1 from ${cursor}`);
      ended = !row;
    }
    return row?.batch === batch ? row.data : [];
  };
}
