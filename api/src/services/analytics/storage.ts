import { config } from "../../config.js";
import { prisma } from "../../prisma.js";

const TARGET_DATABASE_BYTES = 13_000_000_000;

export function addEstimates(left: number | null, right: number | null): number | null {
  return left === null || right === null ? null : left + right;
}

/** Uncached challenge response binds an authenticated HTTP report server to its real database. */
export async function getStorageIdentity(challenge: string) {
  const [identity] = await prisma.$queryRaw<Array<{
    challenge: string;
    database_name: string;
    database_oid: bigint;
    schema_name: string;
    schema_oid: bigint;
    has_layout: boolean;
  }>>`
    select ${challenge}::text as challenge, current_database() as database_name,
      d.oid::bigint as database_oid, n.nspname as schema_name, n.oid::bigint as schema_oid,
      to_regclass('ops.analytics_storage_layout') is not null as has_layout
    from pg_database d
    join pg_namespace n on n.oid = to_regnamespace(${config.PGSCHEMA})
    where d.datname = current_database()
  `;
  if (!identity) {
    throw Object.assign(new Error("Схема аналитики не найдена"), { statusCode: 404 });
  }
  const [layout] = identity.has_layout
    ? await prisma.$queryRaw<Array<{
        layoutVersion: number;
        contractSha256: string;
        migrationId: string;
        planSha256: string;
        compactionActive: boolean;
      }>>`
        select layout_version as "layoutVersion", contract_sha256 as "contractSha256",
          migration_id::text as "migrationId", plan_sha256 as "planSha256",
          ddl_frozen as "compactionActive"
        from ops.analytics_storage_layout where table_schema = ${identity.schema_name}
      `
    : [];
  return {
    proofVersion: 1 as const,
    challenge: identity.challenge,
    targetDatabase: { name: identity.database_name, oid: Number(identity.database_oid) },
    sourceSchema: { name: identity.schema_name, oid: Number(identity.schema_oid) },
    layout: layout ?? null
  };
}

export async function getStorageDiagnostics() {
  const [measurement] = await prisma.$queryRaw<Array<{
    database_bytes: bigint;
    heap_bytes: bigint;
    index_bytes: bigint;
    toast_bytes: bigint;
    measured_at: Date;
    source_schema: string | null;
    has_layout: boolean;
    has_sources: boolean;
  }>>`
    with sizes as (
      select pg_table_size(c.oid) as table_bytes, pg_indexes_size(c.oid) as index_bytes,
        case when c.reltoastrelid = 0 then 0 else pg_total_relation_size(c.reltoastrelid) end as toast_bytes
      from pg_class c
      where c.relnamespace = to_regnamespace(${config.PGSCHEMA})
        and c.relkind in ('r', 'p', 'm')
    )
    select pg_database_size(current_database()) as database_bytes,
      coalesce(sum(table_bytes - toast_bytes), 0)::bigint as heap_bytes,
      coalesce(sum(index_bytes), 0)::bigint as index_bytes,
      coalesce(sum(toast_bytes), 0)::bigint as toast_bytes,
      clock_timestamp() as measured_at,
      (select nspname from pg_namespace where oid = to_regnamespace(${config.PGSCHEMA})) as source_schema,
      to_regclass('ops.analytics_storage_layout') is not null as has_layout,
      to_regclass('ops.analytics_sources') is not null as has_sources
    from sizes
  `;
  const schema = measurement.source_schema ?? config.PGSCHEMA;
  const [layout] = measurement.has_layout
    ? await prisma.$queryRaw<Array<{ layout_version: number; ddl_frozen: boolean }>>`
        select layout_version, ddl_frozen from ops.analytics_storage_layout where table_schema = ${schema}
      `
    : [];
  const [provenance] = measurement.has_sources
    ? await prisma.$queryRaw<Array<{ relation_count: bigint; resource_count: bigint }>>`
        select count(distinct s.table_name) as relation_count, count(*) as resource_count
        from ops.analytics_sources s
        join pg_class c on c.relname = s.table_name and c.relnamespace = to_regnamespace(${schema})
          and c.relkind in ('r', 'p', 'v', 'm')
        where s.table_schema = ${schema}
      `
    : [];
  const databaseBytes = Number(measurement.database_bytes);
  const sourceHeapBytes = Number(measurement.heap_bytes);
  const sourceIndexBytes = Number(measurement.index_bytes);
  const sourceToastBytes = Number(measurement.toast_bytes);
  return {
    storage: {
      databaseBytes,
      sourceHeapBytes,
      sourceIndexBytes,
      sourceToastBytes,
      // Concurrent catalogue size reads can briefly observe a source total above the database total.
      otherBytes: Math.max(0, databaseBytes - sourceHeapBytes - sourceIndexBytes - sourceToastBytes),
      targetBytes: TARGET_DATABASE_BYTES,
      withinTarget: databaseBytes <= TARGET_DATABASE_BYTES,
      layoutVersion: layout?.layout_version ?? null,
      compactionActive: layout?.ddl_frozen ?? false,
      measuredAtUtc: measurement.measured_at.toISOString()
    },
    provenance: {
      available: measurement.has_sources,
      relationCount: provenance ? Number(provenance.relation_count) : 0,
      resourceCount: provenance ? Number(provenance.resource_count) : 0
    }
  };
}

export async function getRelationSources(tableName: string) {
  const [catalogue] = await prisma.$queryRaw<Array<{ available: boolean }>>`
    select to_regclass('ops.analytics_sources') is not null as available
  `;
  if (!catalogue.available) return [];
  return prisma.$queryRaw<Array<{ sourceEntity: string; resourceTemplate: string }>>`
    select source_entity as "sourceEntity", resource_template as "resourceTemplate"
    from ops.analytics_sources
    where table_schema = (select nspname from pg_namespace where oid = to_regnamespace(${config.PGSCHEMA}))
      and table_name = ${tableName}
    order by source_entity, resource_template
  `;
}
