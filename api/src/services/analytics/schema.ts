import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { numericTypes, temporalTypes, textTypes, DbColumn, DbTable } from "./common.js";

export async function getTables(): Promise<DbTable[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      name: string;
      kind: string;
      estimated_rows: bigint | number | null;
      total_bytes: bigint | number | null;
    }>
  >`
    select
      c.relname as name,
      case c.relkind
        when 'r' then 'table'
        when 'p' then 'partitioned table'
        when 'v' then 'view'
        when 'm' then 'materialized view'
        else c.relkind::text
      end as kind,
      case
        when c.reltuples >= 0 then c.reltuples::float8
        when s.n_live_tup > 0 then s.n_live_tup::float8
        else null
      end as estimated_rows,
      pg_total_relation_size(c.oid) as total_bytes
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where n.oid = to_regnamespace(${config.PGSCHEMA})
      and c.relkind in ('r', 'p', 'v', 'm')
    order by pg_total_relation_size(c.oid) desc, c.relname asc
  `;

  return rows.map((row) => ({
    name: row.name,
    kind: row.kind,
    estimatedRows: row.estimated_rows === null ? null : Number(row.estimated_rows),
    totalBytes: Number(row.total_bytes ?? 0)
  }));
}

// Bind bounded diagnostics caches to the live catalogue, so a compact-layout cutover
// cannot keep serving a removed table or stale date/metric controls until TTL expiry.
export async function getSchemaRevision() {
  const [row] = await prisma.$queryRaw<Array<{ revision: string }>>`
    select md5(coalesce(string_agg(
      concat_ws(':', c.oid, c.relname, c.relkind, a.attnum, a.attname,
        a.atttypid, a.atttypmod, a.attnotnull), '|' order by c.oid, a.attnum
    ), '')) as revision
    from pg_class c
    left join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where c.relnamespace = to_regnamespace(${config.PGSCHEMA})
      and c.relkind in ('r', 'p', 'v', 'm')
  `;
  return row.revision;
}

export async function getColumns(tableName: string): Promise<DbColumn[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      column_name: string;
      data_type: string;
      is_nullable: "YES" | "NO";
    }>
  >`
    select column_name, data_type, is_nullable
    from information_schema.columns
    where table_schema = (select nspname from pg_namespace where oid = to_regnamespace(${config.PGSCHEMA}))
      and table_name = ${tableName}
    order by ordinal_position
  `;

  return rows.map((row) => ({
    name: row.column_name,
    dataType: row.data_type,
    nullable: row.is_nullable === "YES",
    isNumeric: numericTypes.has(row.data_type),
    isTemporal: temporalTypes.has(row.data_type),
    isText: textTypes.has(row.data_type)
  }));
}
