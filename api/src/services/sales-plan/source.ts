import { Prisma } from "@prisma/client";
import { config } from "../../config.js";
import { prisma } from "../../prisma.js";

const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
const table = (schema: string, name: string) => Prisma.raw(`${quote(schema)}.${quote(name)}`);

export type SaleRow = { store: string; day: string; item: string; revenue: number; qty: number; };
export type DateRange = readonly [from: string, toExclusive: string];

type Layout = { liveFrom: string | null; legacy: boolean };
let cached: { at: number; value: Layout } | null = null;

/** The live schema starts at its first retail document; earlier history is read from the legacy schema. */
async function layout(): Promise<Layout> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const legacy = config.LEGACY_SCHEMA !== "" && (await prisma.$queryRaw<unknown[]>`
    select 1 from information_schema.tables
    where table_schema = ${config.LEGACY_SCHEMA} and table_name = 'document_otchet_o_roznichnyh_prodazhah'`).length > 0;
  const first = legacy ? await prisma.$queryRaw<{ day: string | null }[]>`
    select to_char(min(date), 'YYYY-MM-DD') as day from ${table(config.PGSCHEMA, "document_otchet_o_roznichnyh_prodazhah")}
    where posted is true and deletion_mark is not true` : [];
  const value = { legacy, liveFrom: legacy ? first[0]?.day ?? null : null };
  cached = { at: Date.now(), value };
  return value;
}

function part(schema: string, ranges: readonly DateRange[], extra: Prisma.Sql) {
  const dates = Prisma.join(ranges.map(([from, to]) => Prisma.sql`(r.date >= ${from}::timestamp and r.date < ${to}::timestamp)`), " or ");
  return Prisma.sql`
    select coalesce(nullif(r.magazin_key, ''), 'none') as store, to_char(r.date, 'YYYY-MM-DD') as day,
      l.nomenklatura_key as item, l.summa::float8 as revenue, l.kolichestvo::float8 as qty
    from ${table(schema, "document_otchet_o_roznichnyh_prodazhah")} r
    join ${table(schema, "document_otchet_o_roznichnyh_prodazhah_tovary")} l on l."_parent_ref_key" = r.ref_key
    where r.posted is true and r.deletion_mark is not true and (${dates}) ${extra}`;
}

/**
 * Sales lines of retail reports (sold goods, before returns) for the given date ranges, one row per line.
 * History before the live schema's first document comes from the legacy schema, so no document is counted twice.
 */
export async function salesLines(ranges: readonly DateRange[], shape: "daily" | "item", stores?: readonly string[]): Promise<SaleRow[]> {
  const only = stores ? Prisma.sql`and r.magazin_key = any(${stores as string[]}::text[])` : Prisma.empty;
  const { legacy, liveFrom } = await layout();
  const parts = [part(config.PGSCHEMA, ranges, liveFrom ? Prisma.sql`and r.date >= ${liveFrom}::timestamp ${only}` : only)];
  if (legacy && liveFrom) parts.push(part(config.LEGACY_SCHEMA, ranges, Prisma.sql`and r.date < ${liveFrom}::timestamp ${only}`));
  const lines = Prisma.join(parts.map((sql) => Prisma.sql`(${sql})`), " union all ");
  const grouping = {
    daily: Prisma.sql`select store, day, ''::text as item, sum(revenue) as revenue, sum(qty) as qty from lines group by store, day`,
    item: Prisma.sql`select store, ''::text as day, item, sum(revenue) as revenue, sum(qty) as qty from lines group by store, item`
  }[shape];
  return prisma.$queryRaw<SaleRow[]>`with lines as (${lines}) ${grouping}`;
}

/** Month totals of retail reports by document header, as the workbook's sales report shows them. */
export async function monthlyTotals([from, to]: DateRange): Promise<{ store: string; month: string; revenue: number }[]> {
  const { legacy, liveFrom } = await layout();
  const totals = (schema: string, extra: Prisma.Sql) => Prisma.sql`
    select coalesce(nullif(magazin_key, ''), 'none') as store, to_char(date, 'YYYY-MM') as month, summa_dokumenta::float8 as revenue
    from ${table(schema, "document_otchet_o_roznichnyh_prodazhah")}
    where posted is true and deletion_mark is not true and date >= ${from}::timestamp and date < ${to}::timestamp ${extra}`;
  const parts = [totals(config.PGSCHEMA, liveFrom ? Prisma.sql`and date >= ${liveFrom}::timestamp` : Prisma.empty)];
  if (legacy && liveFrom) parts.push(totals(config.LEGACY_SCHEMA, Prisma.sql`and date < ${liveFrom}::timestamp`));
  return prisma.$queryRaw`select store, month, sum(revenue) as revenue from (${Prisma.join(parts, " union all ")}) t group by store, month`;
}

export async function storeNames(keys: readonly string[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map();
  const rows = await prisma.$queryRaw<{ key: string; name: string | null }[]>`
    select ref_key as key, max(description) as name from ${table(config.PGSCHEMA, "catalog_magaziny")}
    where ref_key = any(${keys as string[]}::text[]) group by ref_key`;
  return new Map(rows.map((r) => [r.key, r.name ?? r.key]));
}

export async function catalogEntries(): Promise<Map<string, { key: string; name: string; parent: string | null; folder: boolean }>> {
  const rows = await prisma.$queryRaw<{ key: string; name: string | null; parent: string | null; folder: boolean | null }[]>`
    select ref_key as key, description as name, nullif(parent_key, '') as parent, is_folder as folder
    from ${table(config.PGSCHEMA, "catalog_nomenklatura")}`;
  return new Map(rows.map((r) => [r.key, { key: r.key, name: r.name ?? "", parent: r.parent, folder: r.folder === true }]));
}

const MEMO_MS = 10 * 60_000;
/** Keeps the last few results of a slow query for ten minutes, so changing growth or own plans does not repeat it. Off when the report cache is off. */
function memo<A extends string[], T>(load: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  const kept = new Map<string, { at: number; value: Promise<T> }>();
  return (...args) => {
    if (!config.REPORT_CACHE_TTL_SECONDS) return load(...args);
    const key = args.join("|"), hit = kept.get(key);
    if (hit && Date.now() - hit.at < MEMO_MS) return hit.value;
    const value = load(...args);
    kept.delete(key); kept.set(key, { at: Date.now(), value });
    if (kept.size > 4) kept.delete(kept.keys().next().value!);
    value.catch(() => { if (kept.get(key)?.value === value) kept.delete(key); });
    return value;
  };
}

/** Sale receipts per store key and month. Two receipts of 9 999 999 999 999,99 in the history are data errors and are left out. */
export const monthlyChecks = memo(async (from: string, to: string): Promise<{ store: string; month: string; count: number; sum: number; distinctCount: number; distinctSum: number }[]> => {
  const { legacy, liveFrom } = await layout();
  const receipts = (schema: string, extra: Prisma.Sql) => Prisma.sql`
    select magazin_key as store, date_trunc('month', date) as month, summa_dokumenta::numeric as amount
    from ${table(schema, "document_chek_kkm")}
    where posted is true and deletion_mark is not true and vid_operatsii = 'Продажа' and summa_dokumenta < 1000000000
      and date >= ${from}::timestamp and date < ${to}::timestamp ${extra}`;
  const parts = [receipts(config.PGSCHEMA, liveFrom ? Prisma.sql`and date >= ${liveFrom}::timestamp` : Prisma.empty)];
  if (legacy && liveFrom) parts.push(receipts(config.LEGACY_SCHEMA, Prisma.sql`and date < ${liveFrom}::timestamp`));
  // Grouping by amount first makes the distinct figures a plain sum.
  return prisma.$queryRaw`
    with amounts as (select store, month, amount, count(*) as n from (${Prisma.join(parts, " union all ")}) r where coalesce(store, '') <> '' group by store, month, amount)
    select store, to_char(month, 'YYYY-MM') as month, sum(n)::int as count, sum(amount * n)::float8 as sum,
      count(*)::int as "distinctCount", sum(amount)::float8 as "distinctSum"
    from amounts group by store, month`;
});

/** Items sold per store over a long period, for the purchase plan. */
export const soldItems = memo((from: string, to: string) => salesLines([[from, to]], "item"));

/** Daily sales with pieces over the years of the sales table; the document header has no pieces, so all lines are read. */
export const dailyHistory = memo((from: string, to: string) => salesLines([[from, to]], "daily"));

export type PriceRow = { store: string; item: string; buy: number | null; retail: number | null };

/**
 * Latest purchase and retail price per store key and item, set before the given day.
 * The retail kind is the purchase kind's namesake ("… закуп" / "… розница"). The live schema holds the whole price history,
 * so the legacy copy is not read.
 */
export const storePrices = memo(async (before: string): Promise<PriceRow[]> => prisma.$queryRaw`
  with kinds as materialized (
    select m.ref_key as store, b.ref_key as buy, r.ref_key as retail
    from ${table(config.PGSCHEMA, "catalog_magaziny")} m
    join ${table(config.PGSCHEMA, "catalog_vidy_tsen")} b on b.ref_key = m.vid_tsen_zakupa_key
    left join ${table(config.PGSCHEMA, "catalog_vidy_tsen")} r
      on r.description in (regexp_replace(b.description, 'закуп$', 'розница'), regexp_replace(b.description, 'закуп$', 'Розница')) and r.ref_key <> b.ref_key
  ), latest as materialized (
    select distinct on (t.vid_tseny_key, t.nomenklatura_key) t.vid_tseny_key as kind, t.nomenklatura_key as item, t.tsena::float8 as price
    from ${table(config.PGSCHEMA, "document_ustanovka_tsen_nomenklatury_tovary")} t
    join ${table(config.PGSCHEMA, "document_ustanovka_tsen_nomenklatury")} h on h.ref_key = t."_parent_ref_key"
    where h.posted is true and h.deletion_mark is not true and h.date < ${before}::timestamp
      and t.vid_tseny_key in (select buy from kinds union select retail from kinds where retail is not null)
    order by t.vid_tseny_key, t.nomenklatura_key, h.date desc, t.line_number desc
  )
  select k.store, l.item, max(l.price) filter (where l.kind = k.buy) as buy, max(l.price) filter (where l.kind = k.retail) as retail
  from kinds k join latest l on l.kind in (k.buy, k.retail)
  where l.price > 0 group by k.store, l.item`);

/** Normative stock of every item for the given catalog columns. */
export async function normatives(columns: readonly string[]): Promise<Map<string, Map<string, number>>> {
  const result = new Map(columns.map((c) => [c, new Map<string, number>()]));
  if (!columns.length) return result;
  const rows = await prisma.$queryRaw<Record<string, string | number | null>[]>`
    select ref_key as item, ${Prisma.join(columns.map((c) => Prisma.raw(`${quote(c)}::float8 as ${quote(c)}`)))} from ${table(config.PGSCHEMA, "catalog_nomenklatura")} where is_folder is not true`;
  for (const row of rows) for (const c of columns) if (row[c]) result.get(c)!.set(String(row.item), Number(row[c]));
  return result;
}
