import { createHash } from "node:crypto";
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/nalivdata";
process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
// Config intentionally reads the test environment at module evaluation.
export const { readReloadReadiness, createReloadReadinessReader, evaluateCoverage, requireCoverage, ReloadIncompleteError, validReturnPriceUpgrade } = await import("../src/services/reload-readiness.js");
export const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && !Array.isArray(item) && typeof item === "object" ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
export const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export const id = "00000000-0000-4000-8000-000000000001";
export function fixture() {
  const descriptors = ["2026-06-01", "2026-06-02"].map((day, i) => ({ jobKey: String(i + 1).repeat(64), cycleId: id, phase: "recovery", source: "receipts", sourceEntity: "Document_ЧекККМ", rangeStart: day, rangeEndExclusive: i === 0 ? "2026-06-02" : "2026-06-03", balancePeriod: null, required: true, parentTable: "document_chek_kkm", childTables: ["document_chek_kkm_tovary"] }));
  const manifest = { manifestVersion: 1, reloadId: id, targetDatabase: { name: "nalivdata", oid: 1208710 }, sourceSchema: { name: "raw_1c", oid: 55 }, planSha256: "b".repeat(64), preDdlSummarySha256: "c".repeat(64), from: "2026-06-01", toExclusive: "2026-06-03", canaryDay: "2026-06-01", sources: [{ key: "receipts", entity: "Document_ЧекККМ", kind: "dated", tables: ["document_chek_kkm", "document_chek_kkm_tovary"], floor: "2026-06-01", required: true, recovery: true }], requiredRecoveryJobCount: 2, recoveryJobs: descriptors, recoveryJobsSha256: digest(descriptors), routineCycles: {} };
  const identity = { database_name: "nalivdata", database_oid: 1208710n, schema_name: "raw_1c", schema_oid: 55n, database_bytes: 5269000000n, has_layout: true, has_plans: true, has_jobs: true, tables: ["document_chek_kkm", "document_chek_kkm_tovary"], stock_entry_columns: false };
  const layout = { table_schema: "raw_1c", layout_version: 1, contract_sha256: "a".repeat(64), plan_sha256: "b".repeat(64), migration_id: id, ddl_frozen: false };
  const plan = { reload_id: id, table_schema: "raw_1c", plan_sha256: layout.plan_sha256, contract_sha256: layout.contract_sha256, index_manifest_sha256: "d".repeat(64), source_sha256: "e".repeat(64), from_date: "2026-06-01", to_exclusive: "2026-06-03", canary_status: "verified", status: "ready", manifest, revision: 3n, updated_at: new Date() };
  const jobs = descriptors.map(d => ({ reload_id: id, job_key: d.jobKey, cycle_id: id, phase: d.phase, source_entity: d.sourceEntity, range_start: d.rangeStart, range_end_exclusive: d.rangeEndExclusive, status: "verified", required: true, source_rows: 0n, written_rows: 0n, business_sha256: "f".repeat(64), verified_at: new Date(), source_sha256: plan.source_sha256, verified_manifest: { manifestVersion: 1, jobKey: d.jobKey, scope: { kind: "dated", rangeStart: d.rangeStart, rangeEndExclusive: d.rangeEndExclusive, balancePeriod: null }, sourceSha256: plan.source_sha256, tables: { document_chek_kkm: { rows: 0, nullCounts: {}, resourceTotals: {}, sha256: "f".repeat(64), targetOnlyRows: 0 }, document_chek_kkm_tovary: { rows: 0, nullCounts: {}, resourceTotals: {}, sha256: "f".repeat(64), targetOnlyRows: 0 } } } }));
  const executor = { $queryRaw: async () => [], $queryRawUnsafe: async (sql: string) => sql.includes("pg_database_size") ? [identity] : sql.includes("analytics_storage_layout\"") ? [layout] : sql.includes("analytics_reload_plans\"") ? [plan] : jobs };
  return { identity, layout, plan, jobs, executor };
}

export const oldContract = "a6f5f51899a2d2c14508b0203eb3cf0f3a0368f506fb9a0449ad100933a81871";
export const newContract = "64f140bdcfbb1d5944677d96f9842804199ca8931ffb6fd2b34ea41016c85c54";
export const stockEntryContract = "43c6ce8d697b88bb8782ac39cfa777cacefa95267c8af95c1d49501d228d8e54";
export const stockEntryUpgrade = () => ({
  version: 1, fromContractSha256: newContract, toContractSha256: stockEntryContract,
  table: "document_oprihodovanie_tovarov_tovary",
  columns: { nomenklatura_key: "text", harakteristika_key: "text", kolichestvo: "numeric", tsena: "numeric" },
  previousWorkerSourceSha256: "e".repeat(64), workerSourceSha256: "d".repeat(64),
  appliedAt: "2026-06-04T02:00:00Z"
});
export const stockEntryProof = () => ({
  version: 1, verifiedAt: "2026-06-05T00:00:00Z", throughId: 9, documents: 2, lines: 3, orphanLines: 7,
  nullCounts: { nomenklatura_key: 0, harakteristika_key: 3, kolichestvo: 0, tsena: 1 },
  valuesSha256: "c".repeat(64)
});
export const receiptSku = "1469aa80-276b-4a76-90d6-72319e47cc92";
export const historicalReceiptProof = () => ({
  from: "2026-06-01", toExclusive: "2026-06-03", sourceSha256: "a".repeat(64), targetSha256: "a".repeat(64),
  verifiedAt: "2026-06-06T00:00:00Z"
});
export const retailEntity = "Document_ОтчетОРозничныхПродажах";
export const retailTable = "document_otchet_o_roznichnyh_prodazhah";
export const returnTable = `${retailTable}_vozvraschennye_tovary`;
export const upgradeCycle = "00000000-0000-4000-8000-000000000003";
export function returnUpgrade() {
  return {
    version: 1, fromContractSha256: oldContract, toContractSha256: newContract, table: returnTable, column: "tsena",
    workerSourceSha256: "e".repeat(64), rangeStart: "2026-06-01", rangeEndExclusive: "2026-06-03",
    cycleId: upgradeCycle, canaryDay: "2026-06-02", canaryPasses: [] as Array<{ sourceSha256: string; targetSha256: string }>,
    state: "backfilling", appliedAt: "2026-06-04T00:00:00Z", verifiedAt: null as string | null
  };
}
export function retailFixture(withUpgrade = true) {
  const f = fixture();
  f.identity.schema_oid = 1247771n;
  f.identity.tables = [retailTable, `${retailTable}_tovary`, returnTable];
  f.layout.contract_sha256 = newContract;
  const descriptors = f.plan.manifest.recoveryJobs.map(d => ({
    ...d, source: "retail", sourceEntity: retailEntity, parentTable: retailTable, childTables: [`${retailTable}_tovary`, returnTable]
  }));
  const manifest = {
    ...f.plan.manifest, sourceSchema: { name: "raw_1c", oid: 1247771 },
    sources: [{ key: "retail", entity: retailEntity, kind: "dated", tables: [...f.identity.tables], floor: "2026-06-01", required: true }],
    recoveryJobs: descriptors, recoveryJobsSha256: digest(descriptors), returnPriceUpgrade: withUpgrade ? returnUpgrade() : undefined,
    routineCycles: {} as Record<string, { createdAt: string; window: { from: string; toExclusive: string }; jobs: typeof descriptors }>
  };
  const plan = { ...f.plan, contract_sha256: withUpgrade ? oldContract : newContract, manifest };
  const jobs = f.jobs.map((job, i) => ({
    ...job, source_entity: retailEntity,
    verified_manifest: { ...job.verified_manifest, tables: Object.fromEntries(f.identity.tables.map(table => [table, { rows: 0, nullCounts: {} as Record<string, number>, resourceTotals: {}, sha256: "f".repeat(64), targetOnlyRows: 0 }])) }
  }));
  const executor = { $queryRaw: async () => [], $queryRawUnsafe: async (sql: string) => sql.includes("pg_database_size") ? [f.identity] : sql.includes("analytics_storage_layout\"") ? [f.layout] : sql.includes("analytics_reload_plans\"") ? [plan] : jobs };
  return { ...f, plan, jobs, executor };
}
export function publishUpgradeCycle(f: ReturnType<typeof retailFixture>) {
  const descriptors = f.plan.manifest.recoveryJobs.map((job, i) => ({ ...job, jobKey: String(i + 7).repeat(64), cycleId: upgradeCycle, phase: "deep_reread" }));
  f.plan.manifest.routineCycles[upgradeCycle] = { createdAt: "2026-06-04T00:00:00Z", window: { from: "2026-06-01", toExclusive: "2026-06-03" }, jobs: descriptors };
  f.jobs.push(...f.jobs.slice(0, 2).map((job, i) => ({
    ...structuredClone(job), job_key: descriptors[i].jobKey, cycle_id: upgradeCycle, phase: "deep_reread",
    verified_manifest: { ...structuredClone(job.verified_manifest), jobKey: descriptors[i].jobKey, tables: {
      ...structuredClone(job.verified_manifest.tables), [returnTable]: { ...job.verified_manifest.tables[returnTable], nullCounts: { tsena: 0 } }
    } }
  })));
  const upgrade = f.plan.manifest.returnPriceUpgrade!;
  const canary = f.jobs.find(job => job.cycle_id === upgradeCycle && job.range_start === upgrade.canaryDay)!;
  const target = { tables: Object.fromEntries(Object.entries(canary.verified_manifest.tables).map(([table, { targetOnlyRows: _targetOnlyRows, ...summary }]) => [table, summary])) };
  upgrade.canaryPasses = [{ sourceSha256: canary.source_sha256, targetSha256: digest(target) }, { sourceSha256: canary.source_sha256, targetSha256: digest(target) }];
  return upgrade;
}

export function stockEntryFixture() {
  const f = retailFixture(), predecessor = publishUpgradeCycle(f);
  predecessor.state = "verified"; predecessor.verifiedAt = "2026-06-04T01:00:00Z";
  for (const job of f.jobs.filter(job => job.cycle_id === upgradeCycle)) {
    job.verified_manifest.tables[returnTable].resourceTotals = { tsena: "0" };
    job.business_sha256 = digest(job.verified_manifest.tables);
  }
  const canary = f.jobs.find(job => job.cycle_id === upgradeCycle && job.range_start === predecessor.canaryDay)!;
  const target = { tables: Object.fromEntries(Object.entries(canary.verified_manifest.tables).map(([table, { targetOnlyRows: _, ...summary }]) => [table, summary])) };
  predecessor.canaryPasses.forEach(pass => { pass.targetSha256 = digest(target); });
  f.layout.contract_sha256 = stockEntryContract;
  f.identity.stock_entry_columns = true;
  return { ...f, manifest: Object.assign(f.plan.manifest, { stockEntryCostUpgrade: stockEntryUpgrade(), stockEntryCostBackfill: stockEntryProof() }) };
}

export function lowLoadFixture() {
  const f = stockEntryFixture();
  const prior = "0996f642aeccf2c19c6c1c3ee6ad888b98b42a2c5275eaa97a1c0a752adeef6a";
  const next = "a".repeat(64);
  f.manifest.stockEntryCostUpgrade.workerSourceSha256 = prior;
  const manifest = Object.assign(f.manifest, {
    lowLoadWorkerUpgrade: { version: 1, fromSha256: prior, toSha256: next, appliedAt: "2026-06-05T10:00:00Z" },
    stockEntryCostBackfill: {
      ...stockEntryProof(), version: 2, verifiedAt: "2026-11-26T01:00:00Z", workerSourceSha256: next,
      from: "2026-05-20", toExclusive: "2026-11-26", sourceInventorySha256: "b".repeat(64)
    }
  });
  return { ...f, manifest };
}

export function nativeStockEntryFixture() {
  const f = retailFixture(false);
  f.layout.contract_sha256 = f.plan.contract_sha256 = stockEntryContract;
  f.identity.stock_entry_columns = true;
  const table = "document_oprihodovanie_tovarov", child = `${table}_tovary`, entity = "Document_ОприходованиеТоваров";
  f.identity.tables.push(table, child);
  f.plan.manifest.sources.push({ key: table, entity, kind: "dated", tables: [table, child], floor: "2026-06-01", required: true });
  const jobs = f.plan.manifest.recoveryJobs.map((job, index) => ({
    ...job, jobKey: String(index + 4).repeat(64), source: table, sourceEntity: entity, phase: "incremental", parentTable: table, childTables: [child]
  }));
  f.plan.manifest.recoveryJobs.push(...jobs);
  f.plan.manifest.requiredRecoveryJobCount += jobs.length;
  f.plan.manifest.recoveryJobsSha256 = digest(f.plan.manifest.recoveryJobs);
  f.jobs.push(...jobs.map((job, index) => {
    const original = f.jobs[index];
    const tables = {
      [table]: { ...original.verified_manifest.tables[retailTable] },
      [child]: { ...original.verified_manifest.tables[returnTable], nullCounts: { nomenklatura_key: 0, harakteristika_key: 0, kolichestvo: 0, tsena: 0 }, resourceTotals: { kolichestvo: "0", tsena: "0" } }
    };
    return { ...original, phase: job.phase, job_key: job.jobKey, source_entity: entity, business_sha256: digest(tables),
      verified_manifest: { ...original.verified_manifest, jobKey: job.jobKey, tables } };
  }));
  return { ...f, stockEntryChild: child, stockEntryEntity: entity };
}

export const supplierParent = "document_postuplenie_tovarov", supplierChild = `${supplierParent}_tovary`, supplierEntity = "Document_ПоступлениеТоваров";
export const extensionCycle = "00000000-0000-4000-8000-000000000007";
export interface ReceiptCoverageMarker {
  version: number; source: string; entity: string; cycleId: string; rangeStart: string; rangeEndExclusive: string;
  workerSourceSha256: string; appliedAt: string; state: string; verifiedAt: string | null;
}
/** The supplier source's own horizon starts on 2026-06-02; one earlier day, 2026-06-01, is re-read in a declared cycle. */
export function receiptExtensionFixture(state: "verified" | "extending" = "verified") {
  const f = fixture();
  f.identity.tables.push(supplierParent, supplierChild);
  const zero = () => ({ rows: 0, nullCounts: {} as Record<string, number>, resourceTotals: {}, sha256: "f".repeat(64), targetOnlyRows: 0 });
  const jobRow = (descriptor: { jobKey: string; cycleId: string; phase: string; rangeStart: string; rangeEndExclusive: string }) => {
    const tables = { [supplierParent]: zero(), [supplierChild]: zero() };
    return { reload_id: id, job_key: descriptor.jobKey, cycle_id: descriptor.cycleId, phase: descriptor.phase, source_entity: supplierEntity,
      range_start: descriptor.rangeStart, range_end_exclusive: descriptor.rangeEndExclusive, status: "verified", required: true, source_rows: 0n, written_rows: 0n,
      business_sha256: digest(tables), verified_at: new Date(), source_sha256: f.plan.source_sha256,
      verified_manifest: { manifestVersion: 1, jobKey: descriptor.jobKey, scope: { kind: "dated", rangeStart: descriptor.rangeStart, rangeEndExclusive: descriptor.rangeEndExclusive, balancePeriod: null }, sourceSha256: f.plan.source_sha256, tables } };
  };
  const supplier = { parentTable: supplierParent, childTables: [supplierChild], source: supplierParent, sourceEntity: supplierEntity, balancePeriod: null, required: true };
  const catchup = { jobKey: "5".repeat(64), cycleId: id, phase: "incremental", rangeStart: "2026-06-02", rangeEndExclusive: "2026-06-03", ...supplier };
  const identity = { reloadId: id, cycleId: extensionCycle, phase: "deep_reread", sourceEntity: supplierEntity, rangeStart: "2026-06-01", rangeEndExclusive: "2026-06-02", balancePeriod: null };
  const extensionDay = { jobKey: digest(identity), cycleId: extensionCycle, phase: "deep_reread", rangeStart: "2026-06-01", rangeEndExclusive: "2026-06-02", ...supplier };
  const manifest = f.plan.manifest;
  manifest.sources.push({ key: supplierParent, entity: supplierEntity, kind: "dated", tables: [supplierParent, supplierChild], floor: "2026-06-02", required: true, recovery: false });
  manifest.recoveryJobs.push(catchup as never);
  manifest.requiredRecoveryJobCount += 1;
  manifest.recoveryJobsSha256 = digest(manifest.recoveryJobs);
  manifest.routineCycles[extensionCycle] = { createdAt: "2026-06-04T00:00:00Z", window: { from: "2026-06-01", toExclusive: "2026-06-02" }, jobs: [extensionDay as never] };
  const marker: ReceiptCoverageMarker = { version: 1, source: supplierParent, entity: supplierEntity, cycleId: extensionCycle, rangeStart: "2026-06-01",
    rangeEndExclusive: "2026-06-02", workerSourceSha256: "e".repeat(64), appliedAt: "2026-06-04T00:00:00+00:00", state,
    verifiedAt: state === "verified" ? "2026-06-04T01:00:00+00:00" : null };
  Object.assign(manifest, { supplierReceiptCoverageUpgrade: marker });
  f.jobs.push(jobRow(catchup) as never, jobRow(extensionDay) as never);
  return { ...f, manifest, marker, extensionDay };
}
export const supplierCoverage = (state: Awaited<ReturnType<typeof readReloadReadiness>>, from: string, to: string) =>
  evaluateCoverage(state, "document_postuplenie_tovarov", { from: new Date(from), to: new Date(to) }, "2026-06-04");
