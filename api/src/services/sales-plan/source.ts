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
export async function salesLines(ranges: readonly DateRange[], shape: "daily" | "item"): Promise<SaleRow[]> {
  const { legacy, liveFrom } = await layout();
  const parts = [part(config.PGSCHEMA, ranges, liveFrom ? Prisma.sql`and r.date >= ${liveFrom}::timestamp` : Prisma.empty)];
  if (legacy && liveFrom) parts.push(part(config.LEGACY_SCHEMA, ranges, Prisma.sql`and r.date < ${liveFrom}::timestamp`));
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
