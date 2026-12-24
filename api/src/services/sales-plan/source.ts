import { Prisma } from "@prisma/client";
import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { createMemo } from "./memo.js";
import { FLAGS_TABLE, ORDER_CHECKS_TABLE, ORDERS_TABLE } from "./onec-extras.js";
import type { OrderDay } from "./order-days.js";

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
  // "offset 0" keeps the document subquery apart, so the date is formatted once per document and not once per line.
  return Prisma.sql`
    select r.store, r.day, l.nomenklatura_key as item, l.summa::float8 as revenue, l.kolichestvo::float8 as qty
    from (
      select r.ref_key, coalesce(nullif(r.magazin_key, ''), 'none') as store, to_char(r.date, 'YYYY-MM-DD') as day
      from ${table(schema, "document_otchet_o_roznichnyh_prodazhah")} r
      where r.posted is true and r.deletion_mark is not true and (${dates}) ${extra} offset 0
    ) r
    join ${table(schema, "document_otchet_o_roznichnyh_prodazhah_tovary")} l on l."_parent_ref_key" = r.ref_key`;
}

/**
 * Sales lines of retail reports (sold goods, before returns) for the given date ranges, one row per line.
 * History before the live schema's first document comes from the legacy schema, so no document is counted twice.
 */
async function linesSql(ranges: readonly DateRange[], stores?: readonly string[]): Promise<Prisma.Sql> {
  const only = stores ? Prisma.sql`and r.magazin_key = any(${stores as string[]}::text[])` : Prisma.empty;
  const { legacy, liveFrom } = await layout();
  const parts = [part(config.PGSCHEMA, ranges, liveFrom ? Prisma.sql`and r.date >= ${liveFrom}::timestamp ${only}` : only)];
  if (legacy && liveFrom) parts.push(part(config.LEGACY_SCHEMA, ranges, Prisma.sql`and r.date < ${liveFrom}::timestamp ${only}`));
  return Prisma.join(parts.map((sql) => Prisma.sql`(${sql})`), " union all ");
}

export async function salesLines(ranges: readonly DateRange[], shape: "daily" | "item", stores?: readonly string[]): Promise<SaleRow[]> {
  const lines = await linesSql(ranges, stores);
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

/**
 * Runs one heavy query with more sort and hash memory than the server's 4 MB, for this query only:
 * with the default the price history was sorted through 300 MB of temporary files.
 */
function withMemory<T>(query: Prisma.Sql): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`set local work_mem = '64MB'`;
    return tx.$queryRaw<T>(query);
  }, { maxWait: 60_000, timeout: 300_000 });
}

/** Sales plan details are built from past days and rarely change: kept in memory by `createMemo`. */
const memo = createMemo({ enabled: config.REPORT_CACHE_TTL_SECONDS > 0 });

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
  return withMemory(Prisma.sql`
    with amounts as (select store, month, amount, count(*) as n from (${Prisma.join(parts, " union all ")}) r where coalesce(store, '') <> '' group by store, month, amount)
    select store, to_char(month, 'YYYY-MM') as month, sum(n)::int as count, sum(amount * n)::float8 as sum,
      count(*)::int as "distinctCount", sum(amount)::float8 as "distinctSum"
    from amounts group by store, month`);
});

/** Pieces and sales of every item sold per store over a long period, for the purchase plan. One row per store: item keys are long and rows are many. */
export const soldItems = memo(async (from: string, to: string): Promise<{ store: string; item: string; qty: number; revenue: number }[]> => {
  const rows = await withMemory<{ store: string; items: string }[]>(Prisma.sql`
    with lines as (${await linesSql([[from, to]])}), sold as (select store, item, sum(qty) as qty, sum(revenue) as revenue from lines where item is not null group by store, item)
    select store, string_agg(item || '=' || qty || '=' || round(coalesce(revenue, 0)::numeric), ';') as items from sold where qty is not null group by store`);
  return rows.flatMap(({ store, items }) => items.split(";").map((text) => { const [item, qty, revenue] = text.split("="); return { store, item: item!, qty: Number(qty), revenue: Number(revenue) }; }));
});

/** Pieces sold per store and month over the years of the sales table; the document header has no pieces, so all lines are read. */
export const monthlyPieces = memo(async (from: string, to: string): Promise<{ store: string; month: string; qty: number }[]> => withMemory(Prisma.sql`
  with lines as (${await linesSql([[from, to]])}), days as (select store, day, sum(qty) as qty from lines group by store, day)
  select store, left(day, 7) as month, sum(qty) as qty from days group by store, left(day, 7)`));

export type PriceRow = { store: string; item: string; buy: number | null; retail: number | null };

/** "key=number;key=number" as built by string_agg. */
const pairs = (text: string): [string, number][] => text.split(";").map((pair) => { const at = pair.lastIndexOf("="); return [pair.slice(0, at), Number(pair.slice(at + 1))]; });

/**
 * Latest purchase and retail price per store key and item, set before the given day.
 * The retail kind is the purchase kind's namesake ("… закуп" / "… розница"). The live schema holds the whole price history,
 * so the legacy copy is not read. The latest price is the maximum of (date, line, price): no sort of the whole history.
 * Prices come back per kind with items numbered by one shared list, a fifth of the size of plain rows.
 */
export const storePrices = memo(async (before: string): Promise<PriceRow[]> => {
  const kinds = await prisma.$queryRaw<{ store: string; buy: string; retail: string | null }[]>`
    select m.ref_key as store, b.ref_key as buy, r.ref_key as retail
    from ${table(config.PGSCHEMA, "catalog_magaziny")} m
    join ${table(config.PGSCHEMA, "catalog_vidy_tsen")} b on b.ref_key = m.vid_tsen_zakupa_key
    left join ${table(config.PGSCHEMA, "catalog_vidy_tsen")} r
      on r.description in (regexp_replace(b.description, 'закуп$', 'розница'), regexp_replace(b.description, 'закуп$', 'Розница')) and r.ref_key <> b.ref_key`;
  const wanted = [...new Set(kinds.flatMap((k) => k.retail ? [k.buy, k.retail] : [k.buy]))];
  if (!wanted.length) return [];
  const rows = await withMemory<{ kind: string | null; items: string }[]>(Prisma.sql`
    with latest as materialized (
      select t.vid_tseny_key as kind, t.nomenklatura_key as item,
        (max(array[extract(epoch from h.date)::float8, coalesce(t.line_number, 0)::float8, coalesce(t.tsena, 0)::float8]))[3] as price
      from ${table(config.PGSCHEMA, "document_ustanovka_tsen_nomenklatury_tovary")} t
      join ${table(config.PGSCHEMA, "document_ustanovka_tsen_nomenklatury")} h on h.ref_key = t."_parent_ref_key"
      where h.posted is true and h.deletion_mark is not true and h.date < ${before}::timestamp and t.vid_tseny_key = any(${wanted}::text[])
        and t.nomenklatura_key is not null
      group by t.vid_tseny_key, t.nomenklatura_key
    ), numbered as materialized (select item, row_number() over (order by item) - 1 as n from (select distinct item from latest) i)
    select null as kind, string_agg(item, ';' order by n) as items from numbered
    union all
    select l.kind, string_agg(i.n || '=' || l.price, ';') as items from latest l join numbered i using (item) where l.price > 0 group by l.kind`);
  const names = rows.find((row) => row.kind === null)?.items?.split(";") ?? [];
  const byKind = new Map(rows.filter((row) => row.kind !== null).map((row) => [row.kind!, new Map(pairs(row.items).map(([n, price]) => [names[Number(n)]!, price]))]));
  return kinds.flatMap(({ store, buy, retail }) => {
    const buying = byKind.get(buy) ?? new Map<string, number>(), selling = (retail && byKind.get(retail)) || new Map<string, number>();
    return [...new Set([...buying.keys(), ...selling.keys()])].map((item) => ({ store, item, buy: buying.get(item) ?? null, retail: selling.get(item) ?? null }));
  });
});

/** Normative stock of every item for the given catalog columns. */
export async function normatives(columns: readonly string[]): Promise<Map<string, Map<string, number>>> {
  const result = new Map(columns.map((c) => [c, new Map<string, number>()]));
  if (!columns.length) return result;
  const rows = await prisma.$queryRaw<Record<string, string | number | null>[]>`
    select ref_key as item, ${Prisma.join(columns.map((c) => Prisma.raw(`${quote(c)}::float8 as ${quote(c)}`)))} from ${table(config.PGSCHEMA, "catalog_nomenklatura")} where is_folder is not true`;
  for (const row of rows) for (const c of columns) if (row[c]) result.get(c)!.set(String(row.item), Number(row[c]));
  return result;
}

const extraTable = async (name: string) => config.LEGACY_SCHEMA !== "" && (await prisma.$queryRaw<unknown[]>`
  select 1 from information_schema.tables where table_schema = ${config.LEGACY_SCHEMA} and table_name = ${name}`).length > 0;

/** Items with the "Нормативный запас" checkbox, and the normative stock of Маркса 7, which the synced catalog lacks. Null until loaded from 1C. */
export async function normativeFlags(): Promise<{ flagged: Set<string>; marksa: Map<string, number> } | null> {
  if (!await extraTable(FLAGS_TABLE)) return null;
  const rows = await prisma.$queryRaw<{ item: string; flag: boolean; marksa: number | null }[]>`
    select ref_key as item, normativnyy_zapas as flag, normativnyy_zapas_karaganda_marksa::float8 as marksa from ${table(config.LEGACY_SCHEMA, FLAGS_TABLE)}`;
  const flagged = new Set(rows.filter((row) => row.flag).map((row) => row.item));
  return flagged.size ? { flagged, marksa: new Map(rows.flatMap((row) => row.marksa ? [[row.item, row.marksa] as const] : [])) } : null;
}

/** Customer orders per day and store; null until loaded from 1C. */
export async function orderDays([from, to]: DateRange): Promise<OrderDay[] | null> {
  if (!await extraTable(ORDERS_TABLE)) return null;
  return prisma.$queryRaw<OrderDay[]>`
    select to_char(day, 'YYYY-MM-DD') as day, coalesce(nullif(magazin_key, '00000000-0000-0000-0000-000000000000'), 'none') as store, agregator as aggregator, orders, amount::float8 as amount
    from ${table(config.LEGACY_SCHEMA, ORDERS_TABLE)} where day >= ${from}::date and day < ${to}::date`;
}

/** Receipts of customer orders by day and store of the retail report that holds them, so they are part of the same day's sales. Null until loaded from 1C. */
export async function orderChecks([from, to]: DateRange): Promise<{ store: string; day: string; checks: number; amount: number }[] | null> {
  if (!await extraTable(ORDER_CHECKS_TABLE)) return null;
  const { legacy, liveFrom } = await layout();
  const reports = (schema: string, extra: Prisma.Sql) => Prisma.sql`
    select ref_key, coalesce(nullif(magazin_key, ''), 'none') as store, to_char(date, 'YYYY-MM-DD') as day
    from ${table(schema, "document_otchet_o_roznichnyh_prodazhah")}
    where posted is true and deletion_mark is not true and date >= ${from}::timestamp and date < ${to}::timestamp ${extra}`;
  const parts = [reports(config.PGSCHEMA, liveFrom ? Prisma.sql`and date >= ${liveFrom}::timestamp` : Prisma.empty)];
  if (legacy && liveFrom) parts.push(reports(config.LEGACY_SCHEMA, Prisma.sql`and date < ${liveFrom}::timestamp`));
  return prisma.$queryRaw`select r.store, r.day, sum(c.checks)::int as checks, sum(c.amount)::float8 as amount
    from (${Prisma.join(parts, " union all ")}) r join ${table(config.LEGACY_SCHEMA, ORDER_CHECKS_TABLE)} c on c.otchet_key = r.ref_key group by r.store, r.day`;
}
