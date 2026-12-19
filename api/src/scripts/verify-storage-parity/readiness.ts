import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { STOCK_ENTRY_EFFECTIVE_CONTRACT_SHA256 } from "../../services/stock-entry-upgrade.js";
import { PrismaClient } from "@prisma/client";
import type { ParityArguments } from "./args.js";
import { RELOAD_PAUSE_AT_BYTES, hash, apiIdentitySchema, canonicalJson, compareSemanticValues, atomicJson, query, object } from "./core.js";
import { sampleReadiness, pendingReadinessCases, requiredReadinessCases, discoverReadinessSelection, readinessLogin, readinessBusinessFixtures } from "./readiness-cases.js";
import { compareReadinessWorkbook, compareReadinessFields } from "./readiness-fields.js";
import { parseReloadPlan, bindReadinessIdentity, assertReadinessGenerationUnchanged } from "./readiness-identity.js";
import type { LedgerBinding, ReadinessStatus, ReadinessRoute, WorkbookOracle } from "./readiness-identity.js";
import { readinessWorkbookOracle } from "./readiness-oracle.js";

export async function readiness(args: ParityArguments) {
  const rawPlan: unknown = JSON.parse(await readFile(args.plan, "utf8"));
  const plan = parseReloadPlan(rawPlan), binding = { ...plan, planSha256: hash(canonicalJson(rawPlan)) };
  const dsn = process.env.VERIFY_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!dsn) throw new Error("VERIFY_DATABASE_URL is required for read-only readiness verification");
  const url = new URL(dsn);
  if (decodeURIComponent(url.pathname.slice(1)) !== "nalivdata") throw new Error("Readiness is authorized only for nalivdata");
  if (process.env.PGSCHEMA && process.env.PGSCHEMA !== plan.sourceSchema.name) throw new Error("PGSCHEMA does not match reload plan");
  url.searchParams.set("connection_limit", "2");
  url.searchParams.set("options", `${url.searchParams.get("options") ?? ""} -c default_transaction_read_only=on -c statement_timeout=30000 -c lock_timeout=2000`.trim());
  // Dynamically imported internal report oracles must use the same read-only target.
  process.env.DATABASE_URL = url.toString();
  process.env.PGSCHEMA = plan.sourceSchema.name;
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  let internalReportsLoaded = false;
  try {
    const measurement = async () => {
      const [row] = await db.$queryRawUnsafe<Array<{ name: string; oid: number; schemaName: string; schemaOid: number; databaseBytes: bigint; readOnly: string; hasLedger: boolean }>>(
        `SELECT current_database() AS name, d.oid::integer AS oid, n.nspname AS "schemaName", n.oid::integer AS "schemaOid",
          pg_database_size(current_database()) AS "databaseBytes", current_setting('transaction_read_only') AS "readOnly",
          to_regclass('ops.analytics_reload_plans') IS NOT NULL AS "hasLedger"
         FROM pg_database d JOIN pg_namespace n ON n.nspname=$1 WHERE d.datname=current_database()`, plan.sourceSchema.name);
      if (!row || row.name !== plan.targetDatabase.name || row.oid !== plan.targetDatabase.oid || row.schemaName !== plan.sourceSchema.name || row.schemaOid !== plan.sourceSchema.oid) throw new Error("Readiness DSN database/schema does not match the reload plan");
      if (row.readOnly !== "on") throw new Error("Readiness connection must be transaction_read_only");
      return { ...row, databaseBytes: Number(row.databaseBytes) };
    };
    const before = await measurement();
    const ledgerSql = `SELECT plan_sha256 AS "planSha256", contract_sha256 AS "contractSha256", index_manifest_sha256 AS "indexManifestSha256",
       source_sha256 AS "sourceSha256", revision::text AS revision, manifest, manifest->'returnPriceUpgrade' AS "returnPriceUpgrade",
       manifest->'stockEntryCostUpgrade' AS "stockEntryCostUpgrade", manifest->'stockEntryCostBackfill' AS "stockEntryCostBackfill",
       manifest->'stockEntryReceiptProofs' AS "stockEntryReceiptProofs", manifest->'lowLoadWorkerUpgrade' AS "lowLoadWorkerUpgrade"
       FROM ops.analytics_reload_plans WHERE reload_id=$1::uuid AND table_schema=$2`;
    const verifyLedgerIdentity = async (value: unknown, challenge: string, ledgers: LedgerBinding[]) => {
      const ledger = ledgers.length === 1 ? ledgers[0] : null;
      const { identity, stockEntryBinding } = bindReadinessIdentity(value, binding, challenge, ledger);
      if (identity.layout?.contractSha256 === STOCK_ENTRY_EFFECTIVE_CONTRACT_SHA256 && ledger?.stockEntryCostUpgrade != null) {
        // The layout and manifest alone cannot prove the historical return job cycle. Re-read
        // it independently of HTTP, in one read-only snapshot of the same ledger generation.
        internalReportsLoaded = true;
        // A static import would initialize application configuration before binding the read-only DSN above.
        const { readReloadReadiness } = await import("../../services/reload-readiness.js");
        const proof = await db.$transaction(tx => readReloadReadiness(tx), { isolationLevel: "RepeatableRead", timeout: 30_000 });
        const expected = `${binding.migrationId}:${ledger.revision}:ready:verified:${binding.planSha256}:${identity.layout.contractSha256}:ready${stockEntryBinding}`;
        if (proof.binding !== expected || proof.stockEntryCostBackfillVerified !== (ledger.stockEntryCostBackfill != null)) throw new Error("Stock entry upgrade lacks a verified predecessor ledger generation");
      }
      return identity;
    };
    const ledgerRows = before.hasLedger ? await db.$queryRawUnsafe<LedgerBinding[]>(ledgerSql, plan.migrationId, plan.sourceSchema.name) : [];
    const http = await readinessLogin(args.base);
    const challenge = randomUUID();
    const identityResponse = await http({ path: query("/api/analytics/storage-identity", { challenge }), kind: "json" });
    let identityFailure: string | null = null;
    try { await verifyLedgerIdentity(identityResponse.value, challenge, ledgerRows); }
    catch (error) { identityFailure = error instanceof Error ? error.message : "API identity validation failed"; }
    // Never issue business requests to an API whose challenged database/schema is wrong.
    const actualIdentity = apiIdentitySchema.parse(identityResponse.value);
    if (identityResponse.status !== 200 || actualIdentity.challenge !== challenge || compareSemanticValues(plan.targetDatabase, actualIdentity.targetDatabase).length || compareSemanticValues(plan.sourceSchema, actualIdentity.sourceSchema).length) throw new Error("Challenged API identity does not match the reload target");
    const discovered = await discoverReadinessSelection(http, plan);
    const matrix = requiredReadinessCases(discovered.selection);
    const routes: ReadinessRoute[] = [];
    const read = async (path: string) => {
      const existing = routes.find((entry) => entry.path === path && entry.kind === "json" && entry.status === "passed")
        ?? discovered.discovery.find((entry) => entry.path === path && entry.kind === "json" && entry.status === "passed");
      if (existing) return existing.value;
      const result = await sampleReadiness(http, { path, kind: "json" });
      routes.push(result);
      return result.status === "passed" ? result.value : null;
    };
    const exports: Array<{ path: string; status: ReadinessStatus; source: string | null; reason: string | null; differences: string[]; formulaDifferences: string[]; cachedResultDifferences: string[] }> = [];
    for (const entry of matrix.cases) {
      const result = await sampleReadiness(http, entry);
      routes.push(result);
      if (entry.kind !== "xlsx") continue;
      if (result.status !== "passed") {
        exports.push({ path: entry.path, status: result.status, source: null, reason: result.reason, differences: [], formulaDifferences: [], cachedResultDifferences: [] });
        continue;
      }
      let oracle: WorkbookOracle | null = null;
      try {
        internalReportsLoaded = true;
        oracle = await readinessWorkbookOracle(entry, read, db);
        const comparison = compareReadinessWorkbook(result.value, oracle?.value ?? null);
        const fields = oracle ? compareReadinessFields(entry.path, result.value, oracle.input) : [];
        exports.push({ path: entry.path, source: oracle?.source ?? null, ...comparison, status: fields.length ? "failed" : comparison.status, reason: fields.length ? "Independent JSON-to-XLSX field projection differs" : comparison.reason, differences: [...comparison.differences, ...fields] });
      } catch (error) {
        const mismatch = error instanceof Error && "readinessMismatch" in error;
        exports.push({ path: entry.path, status: mismatch ? "failed" : "incomplete", source: null, reason: mismatch ? error.message : "Same-parameter JSON/internal oracle could not be established", differences: [], formulaDifferences: [], cachedResultDifferences: [] });
      }
    }
    const health = await sampleReadiness(http, { path: "/api/sync/health", kind: "json" });
    routes.push(health);
    const reloadReadiness = object(health.value).reloadReadiness ?? null;
    const coverageProbes = [];
    for (const entry of pendingReadinessCases(plan, reloadReadiness)) {
      const result = await sampleReadiness(http, entry);
      routes.push(result);
      coverageProbes.push({ path: entry.path, expectedCode: "ANALYTICS_RELOAD_INCOMPLETE", success: result.httpStatus === 503 && result.code === "ANALYTICS_RELOAD_INCOMPLETE" });
    }
    const after = await measurement();
    const afterLedgerRows = after.hasLedger ? await db.$queryRawUnsafe<LedgerBinding[]>(ledgerSql, plan.migrationId, plan.sourceSchema.name) : [];
    const afterChallenge = randomUUID();
    const afterIdentity = await http({ path: query("/api/analytics/storage-identity", { challenge: afterChallenge }), kind: "json" });
    try {
      if (afterIdentity.status !== 200) throw new Error("API identity HTTP request failed");
      const verifiedAfter = await verifyLedgerIdentity(afterIdentity.value, afterChallenge, afterLedgerRows);
      assertReadinessGenerationUnchanged(actualIdentity.layout?.contractSha256, verifiedAfter.layout?.contractSha256, ledgerRows[0], afterLedgerRows[0]);
    }
    catch { identityFailure ??= "API identity/layout changed during verification"; }
    const incomplete = [...matrix.skipped, ...readinessBusinessFixtures(routes.filter((route) => route.status === "passed"))];
    if (!discovered.populated) incomplete.push({ path: "/api/reports/sales", reason: "No populated one-day sales window was found inside the plan horizon" });
    if (object(reloadReadiness).status !== "ready") incomplete.push({ path: "/api/sync/health", reason: "Full reload horizon is not certified ready" });
    const success = !identityFailure && discovered.populated && !incomplete.length && object(reloadReadiness).status === "ready" && after.databaseBytes < RELOAD_PAUSE_AT_BYTES && routes.every((route) => route.status === "passed") && exports.every((entry) => entry.status === "passed");
    await atomicJson(args.output, {
      proofVersion: 1, kind: "post-cleanup-readiness", success, capturedAtUtc: new Date().toISOString(),
      targetDatabase: plan.targetDatabase, sourceSchema: plan.sourceSchema, migrationId: plan.migrationId,
      planSha256: binding.planSha256, contractSha256: plan.contractSha256, indexManifestSha256: plan.indexManifestSha256,
      databaseBytes: after.databaseBytes, beforeDatabaseBytes: before.databaseBytes, pauseAtBytes: RELOAD_PAUSE_AT_BYTES,
      apiIdentity: actualIdentity, afterApiIdentity: afterIdentity.value, identityBinding: { success: identityFailure === null, reason: identityFailure },
      reloadReadiness, selection: discovered.selection, populated: discovered.populated,
      discovery: discovered.discovery, routes, exports, coverageProbes, skippedCases: incomplete,
      timing: { warmupCalls: 1, measuredCalls: 3, statistic: "median", cache: "uncached", baselineComparison: false },
      limitations: ["Independent JSON field checks cover compensation items, turnover identities/metrics and comparison/presentation valuation audits; other fields/formulas use full semantic comparison with shared writers", "Formula expressions and cached results are compared separately; no Excel recalculation engine is run", "Positive-TTL warm-cache invalidation needs transactional integration fixtures; this verifier requires TTL zero", "Writer quiescence, automatic scheduler restart, browser verification and physical/catalogue index health are not certified by this HTTP readiness artifact"]
    });
    if (!success) throw new Error("Post-cleanup readiness is incomplete; inspect the external report");
    console.log("Post-cleanup readiness: proof written");
  } finally {
    await db.$disconnect();
    if (internalReportsLoaded) {
      // Internal report modules own this environment-bound singleton; see the oracle loading boundary.
      const { prisma } = await import("../../prisma.js");
      await prisma.$disconnect();
    }
  }
}
