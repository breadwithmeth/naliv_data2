import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { ReportUnavailableError } from "../lib/http.js";
import { legacyTable } from "./legacy-history.js";
import { cleanKey, EMPTY_GUID } from "./turnover-catalog.js";
import type { TurnoverPriceCertificate } from "./turnover-price-proof.js";
import type { PhysicalStoreIndex } from "./turnover-stores.js";
import type { PriceFacts, PriceKind, PriceStore } from "./turnover-valuation.js";
export { certifyTurnoverPriceSources } from "./turnover-price-proof.js";

type Client = Pick<Prisma.TransactionClient, "$queryRaw">;
function table(name: string) { return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`); }
const variant = (expression: Prisma.Sql) => Prisma.sql`case when ${expression} = ${EMPTY_GUID} then '' else ${expression} end`;
const parent = (alias: string) => Prisma.raw(`coalesce(nullif(${alias}."_parent_ref_key", ''), ${alias}.ref_key)`);
const at = (expression: Prisma.Sql) => Prisma.sql`to_char(${expression}, 'YYYY-MM-DD HH24:MI:SS.US')`;

async function packet<T>(db: Client, sql: Prisma.Sql): Promise<T> {
  const rows = await db.$queryRaw<{ data: T }[]>(sql);
  if (rows.length !== 1 || !rows[0]?.data) throw new ReportUnavailableError("Источник цен не вернул данные.");
  return rows[0].data;
}

/** Purchase-price assignment of every outlet and the kinds a price may come from. */
export async function loadPriceDirectory(db: Client): Promise<{ priceKinds: Map<string, string>; kinds: PriceKind[] }> {
  const data = await packet<{ stores: { key: string; kind: string | null }[]; kinds: { key: string; name: string | null }[] }>(db, Prisma.sql`
    with stores as materialized (
      select distinct on (ref_key) ref_key, vid_tsen_zakupa_key from ${table("catalog_magaziny")}
      where deletion_mark is not true and ref_key is not null order by ref_key, description desc nulls last
    )
    select jsonb_build_object(
      'stores', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'kind', vid_tsen_zakupa_key)) from stores), '[]'::jsonb),
      'kinds', coalesce((select jsonb_agg(jsonb_build_object('key', ref_key, 'name', name)) from (
        select ref_key, max(description) as name from ${table("catalog_vidy_tsen")}
        where deletion_mark is not true and is_folder is not true and ref_key in (select vid_tsen_zakupa_key from stores) group by ref_key) k), '[]'::jsonb)
    ) as data`);
  const priceKinds = new Map<string, string>();
  for (const { key, kind } of data.stores) {
    const priceKind = cleanKey(kind);
    if (priceKind) priceKinds.set(key, priceKind);
  }
  return {
    priceKinds,
    // Approved policy: the source purchase assignment is authoritative and the currency is confirmed as KZT.
    kinds: data.kinds.map(({ key, name }) => ({ key, name: name ?? key, procurement: true, currency: "KZT" }))
  };
}

/** Raw outlets as the valuation sees them: the selection is valued, every retail outlet may lend a price. */
export function buildPriceStores(
  index: PhysicalStoreIndex, rawNames: ReadonlyMap<string, string>, priceKinds: ReadonlyMap<string, string>, selectedPhysical: ReadonlySet<string>
): { stores: PriceStore[]; donors: PriceStore[] } {
  const stores: PriceStore[] = [], donors: PriceStore[] = [];
  for (const physical of index.stores) {
    const selected = selectedPhysical.has(physical.key);
    if (!selected && !physical.retailActive) continue;
    const street = physical.name.indexOf(" ул.");
    const city = physical.name.startsWith("г.") && street >= 0 ? physical.name.slice(0, street) : null;
    for (const key of physical.sourceKeys) {
      const store: PriceStore = { key, name: rawNames.get(key) ?? key, physical: physical.key, label: physical.name, city, priceKind: priceKinds.get(key) ?? null };
      if (selected) stores.push(store);
      if (physical.retailActive) donors.push(store);
    }
  }
  return { stores, donors };
}

/**
 * Accounting events, procurement price documents and recounts of one SKU batch.
 * Each source is read only from its certified floor. Accounting and recounts
 * end with the report history; procurement ends at its own certified cutoff.
 */
export async function loadPriceFacts(
  db: Client, stores: string[], kinds: string[], batch: string[], until: string, { cutoff, floors, legacyCostsBefore }: TurnoverPriceCertificate
): Promise<PriceFacts> {
  // 1C registers the prices of a cost document from the first day of the document's month.
  // The live copy of the older documents is stale, so that period is read from the legacy documents only.
  const effective = Prisma.sql`date_trunc('month', d.date)`;
  const legacyCosts = legacyCostsBefore ? Prisma.sql`
      union all
      (select distinct on (d.magazin_key, l.nomenklatura_key, 4, ${effective})
        0, d.magazin_key, l.nomenklatura_key, ${variant(Prisma.sql`l.harakteristika_key`)}, ${effective}, l.tsena::text, d.ref_key,
        coalesce(l.line_number::int, l."_parent_line_index"), 'accounting-register'
      from ${legacyTable("document_ustanovka_sebestoimosti")} d join ${legacyTable("document_ustanovka_sebestoimosti_tovary")} l on l."_parent_ref_key" = d.ref_key
      where d.posted is true and d.deletion_mark is not true and l.nomenklatura_key = any(${batch}::text[]) and d.magazin_key = any(${stores}::text[])
        and ${effective} < ${legacyCostsBefore}::timestamp and ${effective} < ${until}::timestamp
      order by d.magazin_key, l.nomenklatura_key, 4, ${effective}, d.date desc, d.ref_key desc, l."_parent_line_index" desc)` : Prisma.empty;
  return packet<PriceFacts>(db, Prisma.sql`
    with accounting as (
      select 0 as priority, c.magazin_key as store, c.nomenklatura_key as sku, ${variant(Prisma.sql`c.harakteristika_key`)} as variant,
        c.period as at, c.tsena::text as price, c.recorder as document, c.line_number::int as line, 'accounting-register' as source
      from ${table("information_register_sebestoimost_nomenklatury_record_type")} c
      where c.active is not false and c.period >= ${floors.register}::timestamp and c.period < ${until}::timestamp
        and c.magazin_key = any(${stores}::text[]) and c.nomenklatura_key = any(${batch}::text[])
      union all
      select case when nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}) is null then 2 else 1 end,
        nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}), l.nomenklatura_key, ${variant(Prisma.sql`l.harakteristika_key`)}, d.date, l.tsena::text, d.ref_key,
        coalesce(l.line_number::int, l."_parent_line_index"), 'accounting-document'
      from ${table("document_ustanovka_sebestoimosti")} d join ${table("document_ustanovka_sebestoimosti_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date >= ${floors.costDocuments}::timestamp and d.date < ${until}::timestamp
        and l.nomenklatura_key = any(${batch}::text[])
        and (d.magazin_key = any(${stores}::text[]) or nullif(nullif(d.magazin_key, ''), ${EMPTY_GUID}) is null)
      ${legacyCosts}
    ), purchase_prices as (
      select l.nomenklatura_key as sku, ${variant(Prisma.sql`l.harakteristika_key`)} as variant, l.vid_tseny_key as kind,
        ${variant(Prisma.sql`l.upakovka_key`)} as package, d.date as at, l.tsena::text as price, d.ref_key as document, coalesce(l.line_number::int, l."_parent_line_index") as line,
        jsonb_build_array(to_jsonb(l)->>'valyuta', to_jsonb(d)->>'valyuta') as currencies
      from ${table("document_ustanovka_tsen_nomenklatury")} d join ${table("document_ustanovka_tsen_nomenklatury_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date >= ${floors.purchaseDocuments}::timestamp and d.date < ${cutoff}::timestamp
        and l.nomenklatura_key = any(${batch}::text[]) and l.vid_tseny_key = any(${kinds}::text[])
        -- Zero document-grid cells do not produce price-register events.
        and l.tsena is distinct from 0
    ), recounts as (
      select d.date as at, d.magazin_key as store, l.nomenklatura_key as sku, d.ref_key as document, coalesce(l.line_number::int, l."_parent_line_index") as line,
        to_jsonb(l) as fields from ${table("document_pereschet_tovarov")} d join ${table("document_pereschet_tovarov_tovary")} l on ${parent("l")} = d.ref_key
      where d.posted is true and d.deletion_mark is not true and d.date >= ${floors.recounts}::timestamp and d.date < ${until}::timestamp
        and d.magazin_key = any(${stores}::text[]) and l.nomenklatura_key = any(${batch}::text[])
    )
    select jsonb_build_object(
      'prices', coalesce((select jsonb_agg(jsonb_build_object('sku', sku, 'variant', variant, 'store', store, 'priority', priority, 'at', ${at(Prisma.sql`at`)}, 'price', price, 'source', source, 'document', document, 'line', line)) from accounting), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('sku', sku, 'variant', variant, 'store', null, 'priority', null, 'at', ${at(Prisma.sql`at`)}, 'price', price, 'source', 'purchase-assigned', 'document', document, 'line', line, 'kind', kind, 'package', package,
          'currency', coalesce(nullif(currencies->>0, ''), nullif(currencies->>1, ''), 'KZT'), 'currencyEvidence', currencies)) from purchase_prices), '[]'::jsonb),
      'recounts', coalesce((select jsonb_agg(jsonb_build_object('sku', sku, 'variant', ${variant(Prisma.sql`fields->>'harakteristika_key'`)}, 'store', store, 'priority', null, 'at', ${at(Prisma.sql`at`)},
        'price', fields->>'tsena', 'source', 'recount', 'document', document, 'line', line, 'package', ${variant(Prisma.sql`fields->>'upakovka_key'`)},
        'quantities', jsonb_build_array(fields->>'kolichestvo', fields->>'kolichestvo_fakt'), 'amounts', jsonb_build_array(fields->>'summa', fields->>'summa_fakt'))) from recounts), '[]'::jsonb)
    ) as data`);
}
