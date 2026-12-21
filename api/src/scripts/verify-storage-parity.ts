#!/usr/bin/env node
/** Frozen-clone HTTP/XLSX parity proof. Credentials/cookies never enter artifacts. */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import dotenv from "dotenv";
import { argumentsFor } from "./verify-storage-parity/args.js";
import { login, sample, validateParityCoverage, captureSamples } from "./verify-storage-parity/baseline-cases.js";
import { WINDOWS, hash, planSchema, baselineSchema, validateApiIdentity, canonicalJson, compareSemanticValues, performanceGate, atomicJson, query } from "./verify-storage-parity/core.js";
import type { Json } from "./verify-storage-parity/core.js";
import { readiness } from "./verify-storage-parity/readiness.js";
export { validateApiIdentity, compareSemanticValues, workbookSemantics, performanceGate } from "./verify-storage-parity/core.js";
export { argumentsFor } from "./verify-storage-parity/args.js";
export { requiredParityCases, validateParityCoverage } from "./verify-storage-parity/baseline-cases.js";
export { parseReloadPlan, validateReadinessIdentity, assertReadinessGenerationUnchanged } from "./verify-storage-parity/readiness-identity.js";
export { compareReadinessWorkbook, compareReadinessFields } from "./verify-storage-parity/readiness-fields.js";
export { sampleReadiness, readinessBusinessFixtures, pendingReadinessCases, requiredReadinessCases, discoverReadinessSelection } from "./verify-storage-parity/readiness-cases.js";
export { readinessWorkbookOracle } from "./verify-storage-parity/readiness-oracle.js";

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = argumentsFor(argv);
  dotenv.config();
  if (process.env.REPORT_CACHE_TTL_SECONDS !== "0") throw new Error("Set REPORT_CACHE_TTL_SECONDS=0 for both API and parity process");
  if (args.command === "readiness") { await readiness(args); return; }
  const planBytes = await readFile(args.plan);
  const rawPlan: unknown = JSON.parse(planBytes.toString());
  const plan = planSchema.parse(rawPlan);
  const planSha256 = hash(canonicalJson(rawPlan));
  const target = plan.targetDatabase;
  if (!target.name.endsWith("_storage_rehearsal")) throw new Error("HTTP parity must target the planned isolated _storage_rehearsal clone");
  const dsn = process.env.VERIFY_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!dsn) throw new Error("VERIFY_DATABASE_URL is required for clone identity verification");
  const url = new URL(dsn); url.searchParams.set("connection_limit", "1");
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  try {
    const snapshot = async (): Promise<Json> => db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const [live] = await tx.$queryRawUnsafe<Array<{ name: string; oid: number }>>("SELECT current_database() AS name, oid::integer AS oid FROM pg_database WHERE datname=current_database()");
      if (live.name !== target.name || live.oid !== target.oid) throw new Error("Verification DSN does not match the planned rehearsal target");
      const schemaName = plan.sourceSchema.name;
      const names = (await tx.$queryRawUnsafe<Array<{ name: string }>>("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p') ORDER BY c.relname", schemaName)).map((row) => row.name);
      if (plan.retainedTables.some((name) => !names.includes(name))) throw new Error("A planned retained source is missing");
      const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const relations: Json[] = [];
      for (const name of plan.retainedTables) {
        const [row] = await tx.$queryRawUnsafe<Array<{ count: string; latest: string | null }>>(`SELECT count(*)::text AS count, max(_loaded_at)::text AS latest FROM ${quote(schemaName)}.${quote(name)}`);
        relations.push({ name, count: row.count, latest: row.latest });
      }
      return { targetDatabase: live, sourceSchema: schemaName, relations } as Json;
    }, { timeout: 900_000 });
    const before = await snapshot();
    const http = await login(args.base);
    const binding = { proofVersion: 1 as const, targetDatabase: target, planSha256, contractSha256: plan.contractSha256, indexManifestSha256: plan.indexManifestSha256 };
    const identityBinding = { ...binding, sourceSchema: plan.sourceSchema, migrationId: plan.migrationId };
    const readApiIdentity = async (activated: boolean) => {
      const challenge = randomUUID();
      const response = await http({ path: query("/api/analytics/storage-identity", { challenge }), kind: "json" });
      return validateApiIdentity(response.value, identityBinding, challenge, activated);
    };
    const apiIdentity = await readApiIdentity(args.command === "compare");
    const now = new Date().toISOString();
    if (args.command === "capture") {
      const values = await captureSamples(http);
      const after = await snapshot();
      if (compareSemanticValues(before, after).length) throw new Error("Source changed during capture; stop every writer before parity baseline");
      await readApiIdentity(false);
      await atomicJson(args.output, { ...binding, kind: "storage-http-baseline", success: true, sourceSnapshot: before, apiIdentity, capturedAtUtc: now, clockDayUtc: now.slice(0, 10), fixedWindows: WINDOWS, clockAssumption: "API host UTC day unchanged; all report windows explicit", ignoredFields: ["generatedAt", "generatedAtUtc", "XLSX generatedAt cells"], ...values });
    } else {
      const baselineBytes = await readFile(args.baseline!);
      const baseline = baselineSchema.parse(JSON.parse(baselineBytes.toString()));
      for (const field of ["planSha256", "contractSha256", "indexManifestSha256"] as const) if (baseline[field] !== binding[field]) throw new Error(`Baseline ${field} mismatch`);
      if (!baseline.success || baseline.kind !== "storage-http-baseline" || baseline.targetDatabase.name !== target.name || baseline.targetDatabase.oid !== target.oid || !baseline.samples.length) throw new Error("Invalid baseline proof");
      if (baseline.clockDayUtc !== now.slice(0, 10)) throw new Error("Clock-sensitive rehearsal crossed a UTC day; capture before migration and compare on a same-day/frozen-clock clone");
      if (compareSemanticValues(baseline.sourceSnapshot, before).length) throw new Error("Retained source counts/content-change boundaries changed on the frozen clone");
      validateApiIdentity(baseline.apiIdentity, identityBinding, baseline.apiIdentity.challenge, false);
      const coverage = validateParityCoverage(baseline.samples, baseline.selections);
      const routes = [];
      for (const previous of baseline.samples) {
        const current = await sample(http, previous);
        const differences = compareSemanticValues(previous.value, current.value);
        const performanceSuccess = performanceGate(previous.medianMs, current.medianMs);
        routes.push({ path: previous.path, kind: previous.kind, success: !differences.length && performanceSuccess, differences, beforeMedianMs: previous.medianMs, afterMedianMs: current.medianMs, beforeSamplesMs: previous.samplesMs, afterSamplesMs: current.samplesMs, performanceSuccess });
      }
      const after = await snapshot();
      const unchanged = compareSemanticValues(before, after).length === 0;
      const success = unchanged && routes.every((entry) => entry.success);
      const afterApiIdentity = await readApiIdentity(true);
      await atomicJson(args.output, { ...binding, sourceSchema: plan.sourceSchema, migrationId: plan.migrationId, kind: "storage-http-parity", success, sourceSnapshot: before, capturedAtUtc: now, baselinePath: args.baseline, baselineSha256: hash(baselineBytes), beforeApiIdentity: baseline.apiIdentity, afterApiIdentity, coverage, populatedLeapFixture: true, routes, selections: baseline.selections, comparisonsSha256: hash(JSON.stringify(routes)), performance: { success: routes.every((entry) => entry.performanceSuccess), allowedRegression: { fraction: 0.25, floorMs: 500 } }, frozenThroughout: unchanged });
      if (!success) throw new Error("HTTP/XLSX semantic or performance parity failed; inspect the external report");
    }
    console.log(`Storage parity ${args.command}: proof written`);
  } finally { await db.$disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Storage parity failed"); process.exitCode = 1; });
}
