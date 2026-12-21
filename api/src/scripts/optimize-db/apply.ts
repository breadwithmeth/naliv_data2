import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { QUERY_COMMENT, quote } from "./definitions.js";
import type { IndexSnapshot, IndexSpec } from "./definitions.js";
import { canonicalJson, indexManifestFor, readContract, selectQueryIndexes } from "./contract.js";
import { assertCompactLayout, assertIngestIndex, indexDefinitionMatches, keysFromDefinition, planIndexReconciliation, retirementCandidates } from "./matching.js";

export async function readIndexSnapshots(db: PrismaClient, schema: string): Promise<IndexSnapshot[]> {
  const snapshots = await db.$queryRawUnsafe<Array<Omit<IndexSnapshot, "keys">>>(`
    SELECT i.indexrelid::text AS oid, i.indrelid::text AS "tableOid", c.relname::text AS name,
      t.relname::text AS table, pg_get_indexdef(i.indexrelid) AS definition,
      ARRAY(SELECT pg_get_indexdef(i.indexrelid, p, true) FROM generate_series(i.indnkeyatts + 1, i.indnatts) p) AS include,
      pg_get_expr(i.indpred, i.indrelid) AS predicate, i.indisunique AS unique,
      i.indnullsnotdistinct AS "nullsNotDistinct", i.indisvalid AS valid, i.indisready AS ready,
      i.indisprimary AS primary, am.amname::text AS method, con.oid::text AS "constraintOid",
      obj_description(c.oid, 'pg_class') AS comment, pg_get_userbyid(c.relowner)::text AS owner,
      COALESCE((SELECT jsonb_object_agg(a.attname, format_type(a.atttypid, NULL))
        FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attname IN ('ref_key', '_parent_ref_key', 'line_number', '_parent_line_index')), '{}'::jsonb) AS "columnTypes"
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_am am ON am.oid = c.relam LEFT JOIN pg_constraint con
      ON con.conindid = c.oid AND con.conrelid = i.indrelid AND con.contype IN ('p', 'u', 'x')
    WHERE n.nspname = $1 ORDER BY c.relname`, schema);
  return snapshots.map((index) => ({ ...index, keys: keysFromDefinition(index.definition) }));
}

export function createSql(schema: string, spec: IndexSpec, name = spec.name): string {
  return `CREATE INDEX CONCURRENTLY ${quote(name)} ON ${quote(schema)}.${quote(spec.table)} (${spec.keys})${spec.include.length ? ` INCLUDE (${spec.include.map(quote).join(", ")})` : ""}${spec.predicate ? ` WHERE ${spec.predicate}` : ""}`;
}

async function assertCapturedIndex(db: PrismaClient, schema: string, captured: IndexSnapshot): Promise<void> {
  const live = (await readIndexSnapshots(db, schema)).find((index) => index.name === captured.name);
  if (!live || canonicalJson(live) !== canonicalJson(captured)) throw new Error(`Index changed since inventory: ${captured.name}; no object was retired`);
}

async function dropCapturedIndex(db: PrismaClient, schema: string, captured: IndexSnapshot, log: (message: string) => void): Promise<void> {
  await assertCapturedIndex(db, schema, captured);
  const sql = `DROP INDEX CONCURRENTLY ${quote(schema)}.${quote(captured.name)}`;
  log(sql + ";");
  await db.$executeRawUnsafe(sql);
}

// All concurrent DDL is autocommit on the caller's one-connection client. Only
// COMMENT/RENAME metadata is transactional; never wrap this function in BEGIN.
export async function reconcileQueryIndex(db: PrismaClient, schema: string, spec: IndexSpec, log: (message: string) => void = console.log): Promise<boolean> {
  let snapshots = await readIndexSnapshots(db, schema);
  const action = planIndexReconciliation(spec, snapshots);
  if (action.kind === "keep") return false;
  let built = snapshots.find((index) => index.name === action.buildName);
  if (!built) {
    const sql = createSql(schema, spec, action.buildName);
    log(sql + ";");
    await db.$executeRawUnsafe(sql);
    snapshots = await readIndexSnapshots(db, schema);
    built = snapshots.find((index) => index.name === action.buildName);
    if (!built || !indexDefinitionMatches(built, spec)) throw new Error(`Built index failed exact validation: ${action.buildName}`);
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
      await tx.$executeRawUnsafe(`COMMENT ON INDEX ${quote(schema)}.${quote(action.buildName)} IS '${QUERY_COMMENT}'`);
    });
    built = (await readIndexSnapshots(db, schema)).find((index) => index.name === action.buildName)!;
  }
  if (!indexDefinitionMatches(built, spec)) throw new Error(`Replacement is not valid: ${action.buildName}`);
  if (action.kind === "replace") await dropCapturedIndex(db, schema, action.old, log);
  if (action.kind === "replace" || action.kind === "rename") {
    await assertCapturedIndex(db, schema, built);
    // A marked valid replacement survives a crash between retirement and rename.
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
      await tx.$executeRawUnsafe(`ALTER INDEX ${quote(schema)}.${quote(action.buildName)} RENAME TO ${quote(spec.name)}`);
    });
  }
  const final = (await readIndexSnapshots(db, schema)).find((index) => index.name === spec.name);
  if (!final || !indexDefinitionMatches(final, spec)) throw new Error(`Final index failed exact validation: ${spec.name}`);
  return true;
}

export async function applyIndexManifest(db: PrismaClient, schema: string, turnoverOnly = false, log: (message: string) => void = console.log, contractPath?: string): Promise<void> {
  // Use one artifact snapshot for both the exact marker gate and the DDL it authorizes.
  const contract = readContract(contractPath);
  const manifest = indexManifestFor(contract);
  const contractHash = createHash("sha256").update(canonicalJson(contract)).digest("hex");
  const maintenanceKey = `naliv-analytics-maintenance:${schema}`;
  const storageKey = `naliv-analytics-storage:${schema}`;
  let maintenanceLocked = false;
  let storageLocked = false;
  try {
    await db.$executeRawUnsafe("SET lock_timeout = '5s'");
    await db.$executeRawUnsafe("SET statement_timeout = '10min'");
    const maintenance = await db.$queryRawUnsafe<Array<{ acquired: boolean }>>("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired", maintenanceKey);
    if (!maintenance[0]?.acquired) throw new Error("Storage maintenance is already running");
    maintenanceLocked = true;
    const storage = await db.$queryRawUnsafe<Array<{ acquired: boolean }>>("SELECT pg_try_advisory_lock_shared(hashtextextended($1, 0)) AS acquired", storageKey);
    if (!storage[0]?.acquired) throw new Error("Storage activation/index preparation is active");
    storageLocked = true;
    const markerTable = await db.$queryRawUnsafe<Array<{ exists: boolean }>>("SELECT to_regclass('ops.analytics_storage_layout') IS NOT NULL AS exists");
    const markers = markerTable[0]?.exists ? await db.$queryRawUnsafe<Array<{ layoutVersion: number; contractSha256: string; ddlFrozen: boolean }>>(`
      SELECT layout_version AS "layoutVersion", contract_sha256 AS "contractSha256", ddl_frozen AS "ddlFrozen"
      FROM ops.analytics_storage_layout WHERE table_schema = $1`, schema) : [];
    assertCompactLayout(markers[0] ?? null, contractHash);
    const tables = new Set((await db.$queryRawUnsafe<Array<{ name: string }>>(`
      SELECT c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'm')`, schema)).map((table) => table.name));
    let snapshots = await readIndexSnapshots(db, schema);
    const invalid = snapshots.find((index) => !index.valid || !index.ready);
    if (invalid) throw new Error(`Index ${invalid.name} is invalid; administrator repair is required before optimizer apply`);
    for (const required of manifest.requiredIngestIndexes) {
      if (tables.has(required.table)) assertIngestIndex(required, snapshots);
    }
    const selected = selectQueryIndexes(manifest, turnoverOnly).filter((spec) => {
      if (tables.has(spec.table)) return true;
      if (!spec.optional) throw new Error(`Required analytical source is absent: ${schema}.${spec.table}`);
      log(`Skipping ${spec.name}: optional source ${schema}.${spec.table} is absent.`);
      return false;
    });
    // Complete preflight before building anything, including name collisions.
    for (const spec of selected) planIndexReconciliation(spec, snapshots);
    const capturedRetirements = retirementCandidates(manifest, snapshots, turnoverOnly);
    const analyzed = new Set<string>();
    for (const spec of selected) {
      if (await reconcileQueryIndex(db, schema, spec, log)) analyzed.add(spec.table);
    }
    for (const captured of capturedRetirements) await dropCapturedIndex(db, schema, captured, log);
    for (const table of analyzed) {
      const sql = `ANALYZE ${quote(schema)}.${quote(table)}`;
      log(sql + ";");
      await db.$executeRawUnsafe(sql);
    }
    snapshots = await readIndexSnapshots(db, schema);
    for (const spec of selected) {
      const actual = snapshots.find((index) => index.name === spec.name);
      if (!actual || !indexDefinitionMatches(actual, spec)) throw new Error(`Final manifest disagreement: ${spec.name}`);
    }
  } finally {
    if (storageLocked) await db.$queryRawUnsafe("SELECT pg_advisory_unlock_shared(hashtextextended($1, 0))::text", storageKey);
    if (maintenanceLocked) await db.$queryRawUnsafe("SELECT pg_advisory_unlock(hashtextextended($1, 0))::text", maintenanceKey);
  }
}
