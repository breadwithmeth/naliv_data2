import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { ReportUnavailableError } from "../lib/http.js";
import { cleanKey, EMPTY_GUID, UNKNOWN } from "./turnover-catalog.js";
import { buildTurnoverRootGroups, turnoverUnitLabels, type TurnoverCatalogNode } from "./turnover-presentation.js";
import { selectMonthSources, type MonthSourceCard, type MonthSourceSelection, type MonthSourceStore } from "./turnover-month-source-selection.js";
import { evaluateCoverage, readReloadReadiness, type ReloadReadinessState } from "./reload-readiness.js";
import { MONTH_FROM, MONTH_TO, MONTH_CUTOFF, type MonthFacts, type MonthRead, type MonthSource } from "./turnover-month-domain.js";
import { certifyMonthJobs, certifyMonthPhysicalSources, type MonthSourceJob, type PhysicalMonthSources } from "./turnover-month-proof.js";

type Client = Pick<Prisma.TransactionClient, "$queryRaw">;
function table(name: string) { return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`); }
const normalized = (expression: Prisma.Sql) => Prisma.sql`coalesce(nullif(nullif(${expression}, ''), ${EMPTY_GUID}), ${UNKNOWN})`;
const variant = (expression: Prisma.Sql) => Prisma.sql`case when ${expression} = ${EMPTY_GUID} then '' else ${expression} end`;
const parent = (alias: string) => Prisma.raw(`coalesce(nullif(${alias}."_parent_ref_key", ''), ${alias}.ref_key)`);
const at = (expression: Prisma.Sql) => Prisma.sql`to_char(${expression}, 'YYYY-MM-DD HH24:MI:SS.US')`;
const requiredMovements = [
  { key: "retail" as const, entity: "Document_ОтчетОРозничныхПродажах", tables: ["document_otchet_o_roznichnyh_prodazhah", "document_otchet_o_roznichnyh_prodazhah_tovary", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"] },
  { key: "receipts" as const, entity: "Document_ЧекККМ", tables: ["document_chek_kkm", "document_chek_kkm_tovary"] },
  { key: "document_postuplenie_tovarov" as const, entity: "Document_ПоступлениеТоваров", tables: ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"] }
];
export function requireMonthReadiness(readiness: ReloadReadinessState) {
  const window = { from: new Date(MONTH_FROM), to: new Date(MONTH_TO) };
  if (readiness.status !== "ready" || requiredMovements.some(spec => {
    const source = readiness.coverageSources.find(entry => entry.source.key === spec.key)?.source;
    return source?.entity !== spec.entity || source.kind !== "dated" || source.unavailable || !spec.tables.every(t => source.tables.includes(t))
      || evaluateCoverage(readiness, spec.key, window).status !== "verified";
  }) || !readiness.sources.some(s => s.table === "accumulation_register_tovary_na_skladah_balance" && s.status === "verified" && s.verifiedThrough !== null && s.verifiedThrough >= MONTH_TO)) {
    throw new ReportUnavailableError("Ноябрь недоступен: загрузка розницы, чеков, поступлений и снимков остатков не полностью проверена.");
  }
}
type Context = PhysicalMonthSources & {
  cards: MonthSourceCard[]; groups: TurnoverCatalogNode[]; units: { key: string; name: string | null }[];
  stores: MonthSourceStore[]; active: string[];
  kinds: { key: string; name: string | null }[];
  outOfMonthShifts: number; outOfMonthCheques: number;
};
async function packet<T>(db: Client, sql: Prisma.Sql): Promise<T> {
  const rows = await db.$queryRaw<{ data: T }[]>(sql);
  if (rows.length !== 1 || !rows[0]?.data) throw new ReportUnavailableError("Источник ноября не вернул данные.");
  return rows[0].data;
}
async function context(db: Client): Promise<Context> {
  return packet<Context>(db, Prisma.sql`
    with stores as materialized (
      select distinct on (ref_key) ref_key, description, vid_tsen_zakupa_key from ${table("catalog_magaziny")}
      where deletion_mark is not true and ref_key is not null order by ref_key, description desc nulls last
    ), cards as materialized (
      select distinct on (ref_key) ref_key, description, parent_key, is_folder, artikul, code, marka_key, tovarnaya_gruppa_key, edinitsa_izmereniya_key
      from ${table("catalog_nomenklatura")} where ref_key is not null
      order by ref_key, description desc nulls last, code desc nulls last, parent_key desc nulls last
    ), cheque_links as materialized (
      select c.ref_key, c.otchet_o_roznichnyh_prodazhah_key as shift, r.ref_key as resolved, r.date, r.posted, r.deletion_mark
      from ${table("document_chek_kkm")} c
      left join ${table("document_otchet_o_roznichnyh_prodazhah")} r on r.ref_key = c.otchet_o_roznichnyh_prodazhah_key
      where c.posted is true and c.deletion_mark is not true and c.date >= ${MONTH_FROM}::timestamp and c.date < ${MONTH_TO}::timestamp
    ), receipt_headers as materialized (
      select ref_key, date::date as day from ${table("document_postuplenie_tovarov")}
      where date >= ${MONTH_FROM}::timestamp and date < ${MONTH_TO}::timestamp
    ), receipt_totals as (
      select h.day, count(*)::int as rows, count(*) filter (where l.kolichestvo is null)::int as null_quantity,
        count(*) filter (where l.summa is null)::int as null_amount,
        coalesce(sum(l.kolichestvo::numeric), 0)::text as quantity, coalesce(sum(l.summa::numeric), 0)::text as amount
      from receipt_headers h join ${table("document_postuplenie_tovarov_tovary")} l on ${parent("l")} = h.ref_key group by h.day
    )
    select jsonb_build_object(
      'cards', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key), 'parent', parent_key,
        'folder', coalesce(is_folder, false), 'article', artikul, 'code', code, 'brand', marka_key, 'group', tovarnaya_gruppa_key, 'unitKey', edinitsa_izmereniya_key)) from cards), '[]'::jsonb),
      'groups', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key), 'parent', parent_key, 'folder', true))
        from (select distinct on (ref_key) ref_key, description, parent_key from ${table("catalog_tovarnye_gruppy")} where ref_key is not null order by ref_key, description desc nulls last) g), '[]'::jsonb),
      'units', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', name)) from (
        select ref_key, coalesce(max(nullif(description, '')), max(nullif(naimenovanie_polnoe, ''))) as name
        from ${table("catalog_bazovye_edinitsy_izmereniya")} group by ref_key) u), '[]'::jsonb),
      'stores', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', coalesce(description, ref_key), 'priceKind', vid_tsen_zakupa_key)) from stores), '[]'::jsonb),
      'active', coalesce((select jsonb_agg(distinct magazin_key) from ${table("document_otchet_o_roznichnyh_prodazhah")}
        where posted is true and deletion_mark is not true and date < ${MONTH_TO}::timestamp and magazin_key is not null), '[]'::jsonb),
      'kinds', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', name)) from (
        select ref_key, max(description) as name from ${table("catalog_vidy_tsen")}
        where deletion_mark is not true and is_folder is not true and ref_key in (select vid_tsen_zakupa_key from stores) group by ref_key) k), '[]'::jsonb),
      'snapshots', (select jsonb_agg(jsonb_build_object('date', to_char(day, 'YYYY-MM-DD'), 'rows', rows) order by day) from (
        select day, count(b.balance_period)::int as rows
        from generate_series(${MONTH_FROM}::timestamp, ${MONTH_TO}::timestamp, interval '1 day') day
        left join ${table("accumulation_register_tovary_na_skladah_balance")} b on b.balance_period = day group by day
      ) counts),
      'receiptNumeric', (select count(*) = 2 from pg_attribute a where a.attrelid = to_regclass(${`${config.PGSCHEMA}.document_postuplenie_tovarov_tovary`})
        and a.attname in ('kolichestvo', 'summa') and not a.attisdropped and a.atttypid = 'numeric'::regtype),
      'receipts', coalesce((select jsonb_agg(jsonb_build_object('date', to_char(h.day, 'YYYY-MM-DD'), 'headers', h.headers,
        'rows', coalesce(r.rows, 0), 'nullQuantity', coalesce(r.null_quantity, 0), 'nullAmount', coalesce(r.null_amount, 0),
        'quantity', coalesce(r.quantity, '0'), 'amount', coalesce(r.amount, '0'))) from (
          select day, count(*)::int as headers from receipt_headers group by day
        ) h left join receipt_totals r using(day)), '[]'::jsonb),
      'outOfMonthShifts', (select count(distinct shift) from cheque_links where resolved is not null and posted is true and deletion_mark is not true and (date < ${MONTH_FROM}::timestamp or date >= ${MONTH_TO}::timestamp)),
      'outOfMonthCheques', (select count(*) from cheque_links where resolved is not null and posted is true and deletion_mark is not true and (date < ${MONTH_FROM}::timestamp or date >= ${MONTH_TO}::timestamp)),
      'unresolvedCheques', (select count(*) from cheque_links where resolved is null or posted is not true or deletion_mark is true or date is null),
      'unresolvedShifts', (select count(distinct coalesce(nullif(shift, ''), ${UNKNOWN})) from cheque_links where resolved is null or posted is not true or deletion_mark is true or date is null)
    ) as data`);
}
function skuCondition(keys?: string[]) {
  if (!keys) return () => Prisma.empty;
  const includesUnknown = keys.includes(UNKNOWN);
  const ordinary = includesUnknown ? keys.filter(k => k !== UNKNOWN) : keys;
  return (expression: Prisma.Sql) => Prisma.sql`and (${expression} = any(${ordinary}::text[])
    ${includesUnknown ? Prisma.sql`or ${expression} is null or ${expression} in ('', ${EMPTY_GUID}, ${UNKNOWN})` : Prisma.empty})`;
}
function ctes(sourceStores: string[], warehouse: string | undefined, sku: (expression: Prisma.Sql) => Prisma.Sql) {
  const store = Prisma.sql`coalesce(nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), w.store)`;
  const warehouseCondition = (expression: Prisma.Sql) => warehouse ? Prisma.sql`and ${expression} = ${warehouse}` : Prisma.empty;
  return Prisma.sql`warehouse_map as materialized (
      select ref_key, max(nullif(nullif(magazin_key, ''), ${EMPTY_GUID})) as store from ${table("catalog_sklady")} group by ref_key
    ), retail as not materialized (
      select ref_key, date, magazin_key from ${table("document_otchet_o_roznichnyh_prodazhah")}
      where posted is true and deletion_mark is not true and date >= ${MONTH_FROM}::timestamp and date < ${MONTH_TO}::timestamp
    ), stock as not materialized (
      select b.balance_period as at, w.store, ${normalized(Prisma.sql`b.nomenklatura_key`)} as sku, ${variant(Prisma.sql`b.harakteristika_key`)} as variant, b.kolichestvo_balance as quantity
      from ${table("accumulation_register_tovary_na_skladah_balance")} b join warehouse_map w on w.ref_key = b.sklad_key
      where b.balance_period >= ${MONTH_FROM}::timestamp and b.balance_period <= ${MONTH_TO}::timestamp
        and b.balance_period = date_trunc('day', b.balance_period) and w.store = any(${sourceStores}::text[])
        ${warehouseCondition(Prisma.sql`b.sklad_key`)} ${sku(Prisma.sql`b.nomenklatura_key`)}
    ), sales as not materialized (
      select d.date as at, ${store} as store, ${normalized(Prisma.sql`l.nomenklatura_key`)} as sku, ${variant(Prisma.sql`l.harakteristika_key`)} as variant, l.kolichestvo::numeric as quantity, l.summa::numeric as amount
      from retail d join ${table("document_otchet_o_roznichnyh_prodazhah_tovary")} l on ${parent("l")} = d.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key where ${store} = any(${sourceStores}::text[])
        ${warehouseCondition(Prisma.sql`l.sklad_key`)} ${sku(Prisma.sql`l.nomenklatura_key`)}
      union all
      select d.date, ${store}, ${normalized(Prisma.sql`l.nomenklatura_key`)}, ${variant(Prisma.sql`l.harakteristika_key`)}, -abs(l.kolichestvo)::numeric, -abs(l.summa)::numeric
      from retail d join ${table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary")} l on ${parent("l")} = d.ref_key
      left join warehouse_map w on w.ref_key = l.sklad_key where ${store} = any(${sourceStores}::text[])
        ${warehouseCondition(Prisma.sql`l.sklad_key`)} ${sku(Prisma.sql`l.nomenklatura_key`)}
    ), purchases as not materialized (
      select d.date as at, ${store} as store, ${normalized(Prisma.sql`l.nomenklatura_key`)} as sku, l.kolichestvo::numeric as quantity, l.summa::numeric as amount
      from ${table("document_postuplenie_tovarov")} d join ${table("document_postuplenie_tovarov_tovary")} l on ${parent("l")} = d.ref_key
      left join warehouse_map w on w.ref_key = d.sklad_key
      where d.posted is true and d.deletion_mark is not true and d.date >= ${MONTH_FROM}::timestamp and d.date < ${MONTH_TO}::timestamp
        and ${store} = any(${sourceStores}::text[]) and (l.kolichestvo is distinct from 0 or l.summa is distinct from 0)
        ${warehouseCondition(Prisma.sql`d.sklad_key`)} ${sku(Prisma.sql`l.nomenklatura_key`)}
    )`;
}
async function loadFacts(db: Client, stores: string[], kinds: string[], warehouse: string | undefined, batch: string[]): Promise<MonthFacts> {
  return packet<MonthFacts>(db, Prisma.sql`
    with ${ctes(stores, warehouse, skuCondition(batch))}, stock_grouped as (
      select at, store, sku, variant, case when bool_or(quantity is null) then null else sum(quantity) end as quantity
      from stock group by 1,2,3,4
    ), sales_grouped as (
      select at, store, sku, variant,
        case when bool_or(quantity is null) then null else coalesce(sum(quantity) filter (where quantity > 0), 0) end as sold,
        case when bool_or(quantity is null) then null else coalesce(sum(-quantity) filter (where quantity < 0), 0) end as returned,
        case when bool_or(amount is null) then null else coalesce(sum(amount) filter (where amount > 0), 0) end as gross,
        case when bool_or(amount is null) then null else coalesce(sum(-amount) filter (where amount < 0), 0) end as refund
      from sales group by 1,2,3,4
    ), accounting as (
      select 0 as priority, c.magazin_key as store, c.nomenklatura_key as sku, ${variant(Prisma.sql`c.harakteristika_key`)} as variant,
        c.period as at, c.tsena::text as price, c.recorder as document, c.line_number::int as line, 'accounting-register' as source
      from ${table("information_register_sebestoimost_nomenklatury_record_type")} c
      where c.active is not false and c.period < ${MONTH_TO}::timestamp and c.magazin_key = any(${stores}::text[]) and c.nomenklatura_key = any(${batch}::text[])
      union all
      select case when nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}) is null then 2 else 1 end,
        nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), l.nomenklatura_key, ${variant(Prisma.sql`l.harakteristika_key`)}, d.date, l.tsena::text, d.ref_key,
        coalesce(l.line_number::int, l."_parent_line_index"), 'accounting-document'
      from ${table("document_ustanovka_sebestoimosti")} d join ${table("document_ustanovka_sebestoimosti_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date < ${MONTH_TO}::timestamp and l.nomenklatura_key = any(${batch}::text[])
        and (d.magazin_key = any(${stores}::text[]) or nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}) is null)
    ), purchase_prices as (
      select l.nomenklatura_key as sku, ${variant(Prisma.sql`l.harakteristika_key`)} as variant, l.vid_tseny_key as kind,
        ${variant(Prisma.sql`l.upakovka_key`)} as package, d.date as at, l.tsena::text as price, d.ref_key as document, coalesce(l.line_number::int, l."_parent_line_index") as line,
        jsonb_build_array(to_jsonb(l)->>'valyuta', to_jsonb(d)->>'valyuta') as currencies
      from ${table("document_ustanovka_tsen_nomenklatury")} d join ${table("document_ustanovka_tsen_nomenklatury_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date < ${MONTH_CUTOFF}::timestamp and l.nomenklatura_key = any(${batch}::text[]) and l.vid_tseny_key = any(${kinds}::text[])
        -- Zero document-grid cells do not produce price-register events.
        and l.tsena is distinct from 0
    ), recounts as (
      select d.date as at, d.magazin_key as store, l.nomenklatura_key as sku, d.ref_key as document, coalesce(l.line_number::int, l."_parent_line_index") as line,
        to_jsonb(l) as fields from ${table("document_pereschet_tovarov")} d join ${table("document_pereschet_tovarov_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date < ${MONTH_TO}::timestamp
        and d.magazin_key = any(${stores}::text[]) and l.nomenklatura_key = any(${batch}::text[])
    )
    select jsonb_build_object(
      'stock', coalesce((select jsonb_agg(jsonb_build_object('at', ${at(Prisma.sql`at`)}, 'store', store, 'sku', sku, 'variant', variant, 'quantity', quantity::text) order by sku, at, store, variant) from stock_grouped), '[]'::jsonb),
      'sales', coalesce((select jsonb_agg(jsonb_build_object('at', ${at(Prisma.sql`at`)}, 'store', store, 'sku', sku, 'variant', variant, 'saleQty', sold::text, 'returnQty', returned::text, 'gross', gross::text, 'refund', refund::text) order by sku, at, store, variant) from sales_grouped), '[]'::jsonb),
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('at', ${at(Prisma.sql`at`)}, 'store', store, 'sku', sku, 'quantity', quantity::text, 'amount', amount::text) order by sku, at, store) from purchases), '[]'::jsonb),
      'prices', coalesce((select jsonb_agg(jsonb_build_object('sku', sku, 'variant', variant, 'store', store, 'priority', priority, 'at', ${at(Prisma.sql`at`)}, 'price', price, 'source', source, 'document', document, 'line', line)) from accounting), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('sku', sku, 'variant', variant, 'store', null, 'priority', null, 'at', ${at(Prisma.sql`at`)}, 'price', price, 'source', 'purchase-month', 'document', document, 'line', line, 'kind', kind, 'package', package,
          'currency', coalesce(nullif(currencies->>0, ''), nullif(currencies->>1, ''), 'KZT'), 'currencyEvidence', currencies)) from purchase_prices), '[]'::jsonb),
      'recounts', coalesce((select jsonb_agg(jsonb_build_object('sku', sku, 'variant', ${variant(Prisma.sql`fields->>'harakteristika_key'`)}, 'store', store, 'priority', null, 'at', ${at(Prisma.sql`at`)},
        'price', fields->>'tsena', 'source', 'recount', 'document', document, 'line', line, 'package', ${variant(Prisma.sql`fields->>'upakovka_key'`)},
        'quantities', jsonb_build_array(fields->>'kolichestvo', fields->>'kolichestvo_fakt'), 'amounts', jsonb_build_array(fields->>'summa', fields->>'summa_fakt'))) from recounts), '[]'::jsonb)
    ) as data`);
}

export async function* readMonthFactBatches(db: Client, selection: MonthSourceSelection, selected?: string): AsyncIterable<MonthFacts> {
  if (!selection.stores.length) return;
  const keys = selection.candidateSkuKeys(selected);
  if (keys?.length === 0) return;
  const stores = selection.stores.map(s => s.key), warehouse = selection.warehouse, sku = skuCondition(keys);
  let candidates: { sku: string }[];
  if (selection.excludeZero) {
    // Compute activity from raw components, not their signed totals. Cheques are evidence
    // only: they have no retained warehouse and are never added to the retail amounts.
    // Conflicting or missing location evidence must not certify inactivity.
    const chequeStore = normalized(Prisma.sql`d.magazin_key`), shiftStore = normalized(Prisma.sql`r.magazin_key`);
    const unlocated = warehouse ? Prisma.sql`or sku in (
      select ${normalized(Prisma.sql`l.nomenklatura_key`)}
      from retail d join ${table("document_otchet_o_roznichnyh_prodazhah_tovary")} l on ${parent("l")} = d.ref_key
      where ${normalized(Prisma.sql`l.sklad_key`)} = ${UNKNOWN}
        and (${normalized(Prisma.sql`d.magazin_key`)} = any(${stores}::text[]) or ${normalized(Prisma.sql`d.magazin_key`)} = ${UNKNOWN})
        and (l.kolichestvo is distinct from 0 or l.summa is distinct from 0) ${sku(Prisma.sql`l.nomenklatura_key`)}
      union
      select ${normalized(Prisma.sql`l.nomenklatura_key`)}
      from retail d join ${table("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary")} l on ${parent("l")} = d.ref_key
      where ${normalized(Prisma.sql`l.sklad_key`)} = ${UNKNOWN}
        and (${normalized(Prisma.sql`d.magazin_key`)} = any(${stores}::text[]) or ${normalized(Prisma.sql`d.magazin_key`)} = ${UNKNOWN})
        and (l.kolichestvo is distinct from 0 or l.summa is distinct from 0) ${sku(Prisma.sql`l.nomenklatura_key`)}
      union
      select ${normalized(Prisma.sql`l.nomenklatura_key`)}
      from ${table("document_postuplenie_tovarov")} d join ${table("document_postuplenie_tovarov_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date >= ${MONTH_FROM}::timestamp and d.date < ${MONTH_TO}::timestamp
        and ${normalized(Prisma.sql`d.sklad_key`)} = ${UNKNOWN}
        and (${normalized(Prisma.sql`d.magazin_key`)} = any(${stores}::text[]) or ${normalized(Prisma.sql`d.magazin_key`)} = ${UNKNOWN})
        and (l.kolichestvo is distinct from 0 or l.summa is distinct from 0) ${sku(Prisma.sql`l.nomenklatura_key`)}
    )` : Prisma.empty;
    candidates = await db.$queryRaw<{ sku: string }[]>(Prisma.sql`with ${ctes(stores, warehouse, sku)}, activity as (
      select sku, bool_or(active) as active from (
        select sku, quantity is distinct from 0 as active from stock
        union all select sku, quantity is distinct from 0 or amount is distinct from 0 from sales
        union all select sku, true from purchases
      ) components group by sku
    )
    select sku from activity where active or sku in (
      select ${normalized(Prisma.sql`l.nomenklatura_key`)}
      from ${table("document_chek_kkm")} d join ${table("document_chek_kkm_tovary")} l on ${parent("l")} = d.ref_key
      left join ${table("document_otchet_o_roznichnyh_prodazhah")} r on r.ref_key = d.otchet_o_roznichnyh_prodazhah_key
      where d.posted is true and d.deletion_mark is not true and d.date >= ${MONTH_FROM}::timestamp and d.date < ${MONTH_TO}::timestamp
        and (${chequeStore} = any(${stores}::text[]) or ${shiftStore} = any(${stores}::text[])
          or (${chequeStore} = ${UNKNOWN} and ${shiftStore} = ${UNKNOWN})) ${sku(Prisma.sql`l.nomenklatura_key`)}
    ) ${unlocated} order by sku`);
  } else {
    candidates = await db.$queryRaw<{ sku: string }[]>(Prisma.sql`with ${ctes(stores, warehouse, sku)}
      select sku from stock union select sku from sales union select sku from purchases order by sku`);
  }
  const eligible: string[] = [];
  for (const { sku } of candidates) if (!selection.blockedSkuKeys.has(sku)) eligible.push(sku);
  if (!eligible.length) return;
  const kindKeys = selection.kinds.map(k => k.key);
  for (let start = 0; start < eligible.length; start += 32) {
    const batch = eligible.slice(start, start + 32);
    const facts = await loadFacts(db, stores, kindKeys, warehouse, batch);
    if (selection.excludeZero) facts.activeSkus = batch;
    yield facts;
  }
}

async function monthProofs(db: Client) {
  const ledger = await packet<{ jobs: MonthSourceJob[]; receiptAppliedAt: string | null }>(db, Prisma.sql`
    with bound as (
      select p.* from "ops"."analytics_reload_plans" p
      join "ops"."analytics_storage_layout" l on l.migration_id = p.reload_id and l.table_schema = p.table_schema and l.plan_sha256 = p.plan_sha256
      where p.table_schema = ${config.PGSCHEMA}
    ), descriptors as (
      select p.reload_id, d.value || jsonb_build_object('scheduledAt', '') as descriptor
      from bound p cross join lateral jsonb_array_elements(p.manifest->'recoveryJobs') d
      union all
      select p.reload_id, d.value || jsonb_build_object('scheduledAt', c.value->>'createdAt')
      from bound p cross join lateral jsonb_each(coalesce(p.manifest->'routineCycles', '{}'::jsonb)) c
      cross join lateral jsonb_array_elements(c.value->'jobs') d
    )
    select jsonb_build_object('receiptAppliedAt', p.manifest->'receiptNumericUpgrade'->>'appliedAt',
      'jobs', coalesce((select jsonb_agg(d.descriptor || jsonb_build_object('status', j.status, 'verifiedAt', j.verified_at,
        'sourceSha256', j.source_sha256, 'evidence', j.verified_manifest))
        from descriptors d left join "ops"."analytics_reload_jobs" j on j.reload_id = d.reload_id and j.job_key = d.descriptor->>'jobKey'
        where d.reload_id = p.reload_id), '[]'::jsonb)) as data from bound p`);
  return certifyMonthJobs(ledger.jobs, ledger.receiptAppliedAt);
}
export const readPostgresMonth: MonthRead = async (consume, filters) => {
  const result = await prisma.$transaction(async db => {
    // No source or report data may be changed by this reporting transaction.
    await db.$executeRaw`set transaction read only`;
    const readiness = await readReloadReadiness(db);
    requireMonthReadiness(readiness);
    const proofs = await monthProofs(db), raw = await context(db);
    const snapshots = certifyMonthPhysicalSources(proofs, raw);
    const binding = `${readiness.binding}:${proofs.generation}`;
    const selection = selectMonthSources(raw, filters);
    const roots = buildTurnoverRootGroups(new Map(raw.cards.map(c => [c.key, c])));
    const unitNames = new Map(raw.units.map(u => [u.key, u.name]));
    const labels = turnoverUnitLabels(raw.units.filter(u => !!u.key && !!u.name).map(u => ({ unitKey: u.key, unit: u.name })));
    const cards = [...selection.cards.values()].map(c => ({ key: c.key, name: c.name, article: c.article, group: roots.get(c.key)?.name ?? null,
      unitKey: cleanKey(c.unitKey), unit: cleanKey(c.unitKey) && unitNames.get(c.unitKey!) ? labels.get(c.unitKey!) ?? null : null }));
    const source: MonthSource = { generation: binding, cards, stores: selection.stores, donorStores: selection.donorStores, kinds: selection.kinds, snapshots,
      coverage: { retailDays: 30, chequeDays: 30, receiptDays: 30, balanceDates: snapshots.length, outOfMonthShifts: raw.outOfMonthShifts, outOfMonthCheques: raw.outOfMonthCheques },
      batches: selected => readMonthFactBatches(db, selection, selected)
    };
    return { binding, value: await consume(source) };
  }, { isolationLevel: "RepeatableRead", timeout: 600_000 });
  const current = await readReloadReadiness();
  requireMonthReadiness(current);
  const latestProofs = await monthProofs(prisma);
  if (`${current.binding}:${latestProofs.generation}` !== result.binding) throw new ReportUnavailableError("Во время формирования ноября изменилось поколение данных. Загрузите отчёт заново.");
  return result.value;
};
