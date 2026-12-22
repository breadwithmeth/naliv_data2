import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { ReloadReadinessState } from "../src/services/reload-readiness.js";
import { verifiedTurnoverPriceSources } from "./turnover-price-source-fixture.js";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/nalivdata";
process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
// The readiness and price-source modules evaluate config after the test environment is set.
const { readReloadReadiness } = await import("../src/services/reload-readiness.js");
const { certifyTurnoverPriceSources } = await import("../src/services/turnover-price-source.js");

const window = { from: "2027-02-13", to: "2027-02-16", cutoff: "2027-02-19 00:00:00" };
const floor = "2027-02-10";
const costDocuments = "document_ustanovka_sebestoimosti";
const priceDocuments = "document_ustanovka_tsen_nomenklatury";
const unavailable = { statusCode: 503, code: "REPORT_UNAVAILABLE" };

function fixture() {
  return {
    status: "ready", from: floor, toExclusive: window.to,
    completedJobs: 10, totalJobs: 10, sources: [], databaseBytes: 0, pauseAtBytes: 12_000_000_000,
    binding: "fixture", coverageSources: [], returnPriceIntervals: [],
    priceSourceEvidence: verifiedTurnoverPriceSources(floor, window.to)
  } satisfies ReloadReadinessState;
}

function source(readiness: ReloadReadinessState, table: string) {
  const evidence = readiness.priceSourceEvidence?.find(value => value.tables.includes(table));
  assert.ok(evidence);
  return evidence;
}

function ledgerFixture() {
  const expected = verifiedTurnoverPriceSources(floor, window.to);
  const reloadId = "00000000-0000-4000-8000-000000000001";
  const sources = expected.map(({ tables, floor, kind }) => ({ key: tables[0]!, entity: tables[0]!, kind, tables, floor, required: true }));
  const recoveryJobs = expected.map(({ tables, jobs: [job] }) => ({
    jobKey: job!.key, cycleId: reloadId, phase: "recovery", source: tables[0]!, sourceEntity: tables[0]!,
    rangeStart: job!.from, rangeEndExclusive: job!.to, balancePeriod: null, required: true,
    parentTable: tables[0]!, childTables: tables.slice(1)
  }));
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => item && !Array.isArray(item) && typeof item === "object"
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
  const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
  const schema = process.env.PGSCHEMA ?? "raw_1c";
  const layout = { table_schema: schema, layout_version: 1, contract_sha256: "a".repeat(64), plan_sha256: "b".repeat(64), migration_id: reloadId, ddl_frozen: false };
  const manifest = {
    manifestVersion: 1, reloadId, targetDatabase: { name: "nalivdata", oid: 1 }, sourceSchema: { name: schema, oid: 2 },
    planSha256: layout.plan_sha256, preDdlSummarySha256: "c".repeat(64), from: floor, toExclusive: window.to,
    canaryDay: floor, sources, requiredRecoveryJobCount: recoveryJobs.length, recoveryJobs,
    recoveryJobsSha256: digest(recoveryJobs)
  };
  const plan = { reload_id: reloadId, table_schema: schema, plan_sha256: layout.plan_sha256,
    contract_sha256: layout.contract_sha256, index_manifest_sha256: "d".repeat(64), source_sha256: "e".repeat(64),
    from_date: floor, to_exclusive: window.to, canary_status: "verified", status: "ready", manifest, revision: 1n, updated_at: new Date(0) };
  const identity = { database_name: "nalivdata", database_oid: 1n, schema_name: schema, schema_oid: 2n, database_bytes: 0n,
    has_layout: true, has_plans: true, has_jobs: true, tables: sources.flatMap(s => s.tables), stock_entry_columns: false };
  const jobs = recoveryJobs.map((job, i) => {
    const sourceSha256 = "f".repeat(64);
    const tables = Object.fromEntries(sources[i]!.tables.map(table => [table, { rows: 0, nullCounts: {}, resourceTotals: {}, sha256: "c".repeat(64), targetOnlyRows: 0 }]));
    return {
      reload_id: reloadId, job_key: job.jobKey, cycle_id: reloadId, phase: job.phase, source_entity: job.sourceEntity,
      range_start: job.rangeStart, range_end_exclusive: job.rangeEndExclusive, status: "verified", required: true, source_rows: 0n,
      written_rows: 0n, business_sha256: digest(tables), verified_at: new Date("2027-02-16T01:00:00Z"), source_sha256: sourceSha256,
      verified_manifest: { manifestVersion: 1, jobKey: job.jobKey, sourceSha256,
        scope: { kind: sources[i]!.kind, rangeStart: job.rangeStart, rangeEndExclusive: job.rangeEndExclusive, balancePeriod: null },
        tables }
    };
  });
  const executor = {
    $queryRaw: async (): Promise<never> => { throw new Error("Unexpected fact query"); },
    $queryRawUnsafe: async <T>(sql: string): Promise<T> => {
      if (sql.includes("pg_database_size")) return [identity] as T;
      if (sql.includes('"analytics_storage_layout"')) return [layout] as T;
      if (sql.includes('"analytics_reload_plans"')) return [plan] as T;
      if (sql.includes('"analytics_reload_jobs"')) return jobs as T;
      throw new Error("Unexpected readiness query");
    }
  };
  return { manifest, recoveryJobs, jobs, identity, executor, digest };
}

test("verified empty price sources are usable, but missing job rows or evidence never count as empty", async () => {
  const { executor, identity, jobs } = ledgerFixture();
  const verified = await readReloadReadiness(executor);
  assert.equal(verified.sources.find(({ table }) => table === `${priceDocuments}_tovary`)?.status, "empty");
  assert.match(certifyTurnoverPriceSources(verified, window).revision, /^[a-f0-9]{64}$/);
  const tables = identity.tables;
  identity.tables = tables.filter(table => table !== `${priceDocuments}_tovary`);
  const missingTable = await readReloadReadiness(executor);
  assert.throws(() => certifyTurnoverPriceSources(missingTable, window), unavailable);
  identity.tables = tables;
  const priceJob = jobs.pop()!;
  const missing = await readReloadReadiness(executor);
  assert.throws(() => certifyTurnoverPriceSources(missing, window), unavailable);
  jobs.push(priceJob);
  delete priceJob.verified_manifest.tables[`${priceDocuments}_tovary`];
  const incomplete = await readReloadReadiness(executor);
  assert.throws(() => certifyTurnoverPriceSources(incomplete, window), unavailable);
});

test("a wrong table-summary digest invalidates only price certification", async () => {
  const { executor, jobs } = ledgerFixture();
  const before = await readReloadReadiness(executor);
  assert.equal(before.status, "ready");
  const job = jobs.at(-1)!;
  job.verified_manifest.tables[`${priceDocuments}_tovary`]!.rows = 1;
  const after = await readReloadReadiness(executor);
  assert.equal(after.binding, before.binding);
  assert.equal(after.status, "ready");
  assert.throws(() => certifyTurnoverPriceSources(after, window), unavailable);
});

test("a swapped price header/child cannot disappear behind another valid scope", async () => {
  const { executor, manifest, recoveryJobs, jobs, digest } = ledgerFixture();
  const descriptor = recoveryJobs.at(-1)!, job = jobs.at(-1)!;
  const end = "2027-02-12";
  recoveryJobs.push({ ...descriptor, jobKey: "b".repeat(64), rangeEndExclusive: end,
    parentTable: descriptor.childTables[0]!, childTables: [descriptor.parentTable] });
  manifest.requiredRecoveryJobCount += 1;
  manifest.recoveryJobsSha256 = digest(recoveryJobs);
  jobs.push({ ...job, job_key: "b".repeat(64), range_end_exclusive: end,
    verified_manifest: { ...job.verified_manifest, jobKey: "b".repeat(64),
      scope: { ...job.verified_manifest.scope, rangeEndExclusive: end } } });
  const readiness = await readReloadReadiness(executor);
  assert.equal(readiness.status, "ready");
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("historical and procurement jobs have independent half-open bounds", () => {
  const readiness = fixture();
  const before = certifyTurnoverPriceSources(readiness, window);
  const recount = source(readiness, "document_pereschet_tovarov");
  const prices = source(readiness, priceDocuments);
  recount.jobs.push({ ...recount.jobs[0]!, key: "later-recount", from: window.to, to: "2027-02-17", verification: null });
  prices.jobs.push({ ...prices.jobs[0]!, key: "later-price", from: "2027-02-19", to: "2027-02-20", verification: null });
  assert.deepEqual(certifyTurnoverPriceSources(readiness, window), before);
  assert.throws(() => certifyTurnoverPriceSources(readiness, { ...window, cutoff: "2027-02-19 12:00:00" }), unavailable);
  prices.jobs[1]!.from = "2027-02-18";
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("the loader cutoff excludes unscheduled dates but uses every contiguous verified day", () => {
  const readiness = fixture();
  const prices = source(readiness, priceDocuments), recovery = prices.jobs[0]!;
  assert.equal(certifyTurnoverPriceSources(readiness, window).cutoff, "2027-02-16 00:00:00");
  const continuation = { ...recovery, key: "routine-prices", from: window.to, to: "2027-02-18" };
  prices.jobs.push(continuation);
  assert.equal(certifyTurnoverPriceSources(readiness, window).cutoff, "2027-02-18 00:00:00");
  continuation.from = "2027-02-17";
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
  continuation.from = window.to;
  continuation.to = "2027-02-20";
  const cutoff = "2027-02-19 10:00:00";
  assert.equal(certifyTurnoverPriceSources(readiness, { ...window, cutoff }).cutoff, cutoff);
  prices.jobs = [{ ...recovery, from: null, to: null }];
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("unverified inherited prices block even when the job ends before the report starts", () => {
  const readiness = fixture();
  const costs = source(readiness, costDocuments);
  const job = costs.jobs[0]!;
  costs.jobs = [
    { ...job, to: window.from, verification: null },
    { ...job, key: "report-dates-only", from: window.from }
  ];
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("verified intervals cannot bridge a history gap or claim dates before the retained floor", () => {
  const readiness = fixture();
  const costs = source(readiness, costDocuments);
  const job = costs.jobs[0]!;
  costs.jobs = [
    { ...job, to: "2027-02-11" },
    { ...job, key: "later", from: "2027-02-12" }
  ];
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
  costs.jobs[0]!.to = "2027-02-12";
  assert.match(certifyTurnoverPriceSources(readiness, window).revision, /^[a-f0-9]{64}$/);
  assert.throws(() => certifyTurnoverPriceSources(readiness, { ...window, from: "2027-02-09" }), unavailable);
  costs.jobs[1]!.to = "2027-02-15";
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("isolated audits before the retained floor do not block the verified period or extend it", () => {
  const readiness = fixture();
  const register = source(readiness, "information_register_sebestoimost_nomenklatury_record_type");
  register.jobs.push({ ...register.jobs[0]!, key: "prior-audit", from: "2027-01-01", to: "2027-01-02" });
  assert.equal(certifyTurnoverPriceSources(readiness, window).floors.register, floor);
  assert.throws(() => certifyTurnoverPriceSources(readiness, { ...window, from: "2027-01-02" }), unavailable);
});

test("each query reads from its own certified floor, including earlier proven history", () => {
  const readiness = fixture();
  const register = source(readiness, "information_register_sebestoimost_nomenklatury_record_type");
  const costs = source(readiness, costDocuments);
  register.jobs[0]!.from = "2027-02-09";
  costs.floor = null;
  costs.jobs[0]!.from = "2027-02-11";
  const prices = source(readiness, priceDocuments);
  prices.floor = "2027-02-12";
  prices.jobs[0]!.from = "2027-02-12";
  assert.deepEqual(certifyTurnoverPriceSources(readiness, window).floors, {
    register: "2027-02-09", costDocuments: "2027-02-11", recounts: "2027-02-10", purchaseDocuments: "2027-02-12"
  });
  register.jobs[0]!.from = register.jobs[0]!.to = null;
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("latest exact-scope reference replay supersedes older work but a newer pending replay blocks", () => {
  const readiness = fixture();
  const catalog = source(readiness, "catalog_vidy_tsen");
  const job = catalog.jobs[0]!;
  const replay = { ...job, key: "verified-catalog-refresh", scheduledAt: "2027-02-16T15:00:00+05:00" };
  catalog.jobs.push(replay, { ...job, key: "older-failure", scheduledAt: "2027-02-16T09:59:59Z", verification: null });
  const revision = certifyTurnoverPriceSources(readiness, window);
  catalog.jobs.reverse();
  assert.deepEqual(certifyTurnoverPriceSources(readiness, window), revision);
  catalog.jobs.push({ ...job, key: "later-catalog-refresh", scheduledAt: "2027-02-16T10:00:01Z", verification: null });
  assert.throws(() => certifyTurnoverPriceSources(readiness, window), unavailable);
});

test("a relevant proof change invalidates the revision even without a changed reload binding", () => {
  const readiness = fixture();
  const { revision: before } = certifyTurnoverPriceSources(readiness, window);
  readiness.priceSourceEvidence.reverse();
  assert.equal(certifyTurnoverPriceSources(readiness, window).revision, before);
  source(readiness, priceDocuments).jobs[0]!.verification!.sourceSha256 = "f".repeat(64);
  assert.notEqual(certifyTurnoverPriceSources(readiness, window).revision, before);
});

test("an unfinished re-read below the certified horizon does not take the report down", () => {
  const readiness = fixture();
  const costs = source(readiness, costDocuments);
  const [job] = costs.jobs;
  costs.jobs.push({ ...job!, key: "history", from: "2027-02-09", to: floor, verification: null });
  assert.match(certifyTurnoverPriceSources(readiness, window).revision, /^[a-f0-9]{64}$/);
  assert.throws(() => certifyTurnoverPriceSources(readiness, { ...window, from: "2027-02-09" }), unavailable,
    "but it certifies nothing for a report that needs that day");
});
