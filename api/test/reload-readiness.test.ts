import assert from "node:assert/strict";
import { test } from "node:test";
import { digest, id, fixture, oldContract, newContract, retailTable, returnTable, upgradeCycle, returnUpgrade, retailFixture, publishUpgradeCycle, supplierParent, extensionCycle, receiptExtensionFixture, supplierCoverage, readReloadReadiness, createReloadReadinessReader, evaluateCoverage, requireCoverage, ReloadIncompleteError, validReturnPriceUpgrade, supplierEntity } from "./reload-readiness-fixture.js";

test("missing marker wins over failed ledger and unreadable metadata fails closed", async () => {
  const f = fixture(); f.identity.has_layout = false;
  assert.equal((await readReloadReadiness(f.executor as never)).status, "needs_preparation");
  assert.equal((await readReloadReadiness({ $queryRaw: async () => [], $queryRawUnsafe: async () => { throw new Error("denied"); } } as never)).status, "blocked");
});
test("exact expected jobs and checked zero-row evidence certify an empty source", async () => {
  const f = fixture(); const result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready"); assert.equal(result.completedJobs, 2);
  assert.deepEqual(result.sources, [{ table: "document_chek_kkm", status: "empty", verifiedThrough: "2026-06-03" }, { table: "document_chek_kkm_tovary", status: "empty", verifiedThrough: "2026-06-03" }]);
});
test("missing jobs, mismatched descriptors and a second unfinished plan cannot inherit ready", async () => {
  const f = fixture(); f.jobs.pop(); assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
  const g = fixture(); g.jobs[0].range_end_exclusive = "2026-06-03"; assert.equal((await readReloadReadiness(g.executor as never)).status, "blocked");
  const h = fixture(); h.plan.status = "reloading"; const query = h.executor.$queryRawUnsafe; h.executor.$queryRawUnsafe = async sql => sql.includes("analytics_reload_plans\"") ? [h.plan, { ...h.plan, reload_id: "other" }] : query(sql); assert.equal((await readReloadReadiness(h.executor as never)).status, "blocked");
});
test("failure precedes capacity pause; a gap stops verifiedThrough before later successes", async () => {
  const f = fixture(); f.plan.status = "paused_capacity"; f.jobs[0].status = "pending";
  let result = await readReloadReadiness(f.executor as never); assert.equal(result.status, "paused_capacity"); assert.equal(result.sources[0].verifiedThrough, "2026-06-01"); assert.equal(result.sources[0].status, "partial");
  f.jobs[1].status = "failed"; result = await readReloadReadiness(f.executor as never); assert.equal(result.status, "blocked");
});
test("unverified canary and unknown zero rows remain reloading", async () => {
  const f = fixture(); f.plan.status = "reloading"; f.plan.canary_status = "pending"; f.jobs[0].status = "pending";
  const result = await readReloadReadiness(f.executor as never); assert.equal(result.status, "reloading"); assert.equal(result.sources[0].status, "partial");
});
test("one-second reader shares concurrent loads and never caches failures as complete", async () => {
  let now = 0, calls = 0; const f = fixture();
  const reader = createReloadReadinessReader(async () => { calls++; return readReloadReadiness(f.executor as never); }, () => now);
  await Promise.all([reader(), reader()]); assert.equal(calls, 1); await reader(); assert.equal(calls, 1);
  now = 1000; f.jobs.pop(); assert.equal((await reader()).status, "blocked"); assert.equal(calls, 2);
});
test("coverage never skips historical gaps and distinguishes open and pre-horizon periods", async () => {
  const f = fixture(); const state = await readReloadReadiness(f.executor as never); const today = "2026-06-03";
  const coverage = (from: string, to: string) => evaluateCoverage(state, "receipts", { from: new Date(from), to: new Date(to) }, today);
  assert.equal(coverage("2026-06-01", "2026-06-03").status, "verified");
  assert.deepEqual([coverage("2026-06-01", "2026-06-04").status, coverage("2026-06-01", "2026-06-04").reason], ["partial", "open_period"]);
  assert.equal(coverage("2025-06-01", "2025-06-02").status, "unavailable");
  assert.throws(() => requireCoverage(state, { kind: "receipts", from: new Date("2025-06-01"), to: new Date("2025-06-02") }, today), ReloadIncompleteError);
  assert.throws(() => requireCoverage(state, { kind: "receipts", from: new Date("2026-06-04"), to: new Date("2026-06-05") }, today), ReloadIncompleteError);
  assert.doesNotThrow(() => requireCoverage(state, { kind: "all" }, today));
});

test("a verified job cannot omit a declared child collection or change its evidence binding", async () => {
  const f = fixture();
  for (const descriptor of f.plan.manifest.recoveryJobs) descriptor.childTables = [];
  f.plan.manifest.recoveryJobsSha256 = digest(f.plan.manifest.recoveryJobs);
  for (const job of f.jobs) delete job.verified_manifest.tables.document_chek_kkm_tovary;
  assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
  const g = fixture(); g.jobs[0].verified_manifest.jobKey = "0".repeat(64);
  assert.equal((await readReloadReadiness(g.executor as never)).status, "blocked");
});

test("routine cycles extend certified days without lowering global readiness or trusting future gaps", async () => {
  const f = fixture();
  const cycle = "00000000-0000-4000-8000-000000000002";
  const descriptor = { ...f.plan.manifest.recoveryJobs[0], jobKey: "9".repeat(64), cycleId: cycle, phase: "incremental", rangeStart: "2026-06-03", rangeEndExclusive: "2026-06-04" };
  Object.assign(f.plan.manifest.routineCycles, { [cycle]: { createdAt: "2026-06-04T00:00:00Z", window: { from: "2026-06-03", toExclusive: "2026-06-04" }, jobs: [descriptor] } });
  const routine = { ...f.jobs[0], job_key: descriptor.jobKey, cycle_id: cycle, phase: "incremental", range_start: descriptor.rangeStart, range_end_exclusive: descriptor.rangeEndExclusive, status: "pending", verified_manifest: { ...f.jobs[0].verified_manifest, jobKey: descriptor.jobKey, scope: { ...f.jobs[0].verified_manifest.scope, rangeStart: descriptor.rangeStart, rangeEndExclusive: descriptor.rangeEndExclusive }, tables: { ...f.jobs[0].verified_manifest.tables, document_chek_kkm: { ...f.jobs[0].verified_manifest.tables.document_chek_kkm, rows: 1 } } } };
  f.jobs.push(routine);
  let result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.equal(evaluateCoverage(result, "receipts", { from: new Date("2026-06-03"), to: new Date("2026-06-04") }, "2026-06-05").status, "unavailable");
  routine.status = "verified"; result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready"); assert.equal(result.sources[0].verifiedThrough, "2026-06-04");
  assert.equal(result.sources[0].status, "verified");
  assert.equal(evaluateCoverage(result, "receipts", { from: new Date("2026-06-03"), to: new Date("2026-06-04") }, "2026-06-05").status, "verified");
  assert.equal(evaluateCoverage(result, "receipts", { from: new Date("2026-06-04"), to: new Date("2026-06-05") }, "2026-06-06").status, "unavailable");
});

test("a required source omitted from the declared recovery universe cannot be ready", async () => {
  const f = fixture();
  f.plan.manifest.sources.push({ ...f.plan.manifest.sources[0], key: "retail", entity: "Document_ОтчетОРозничныхПродажах" });
  assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
});


test("return price upgrade accepts only the exact transition and authenticated parent shape", () => {
  const f = retailFixture();
  assert.equal(validReturnPriceUpgrade(f.plan.manifest, oldContract, newContract), true);
  assert.equal(validReturnPriceUpgrade(f.plan.manifest, newContract, newContract), false);
  assert.equal(validReturnPriceUpgrade(f.plan.manifest, oldContract, "0".repeat(64)), false);
  for (const patch of [
    { version: 2 }, { column: "summa" }, { table: retailTable }, { fromContractSha256: "0".repeat(64) },
    { rangeStart: "2026-02-30" }, { rangeEndExclusive: "2026-06-01" }, { canaryDay: "2026-06-03" },
    { cycleId: "not-a-uuid" }, { workerSourceSha256: "not-a-hash" }, { appliedAt: "2026-06-04" },
    { state: "verified", verifiedAt: "2026-06-04T01:00:00Z" },
    { canaryPasses: [{ sourceSha256: "a".repeat(64), targetSha256: "b".repeat(64) }] }
  ]) assert.equal(validReturnPriceUpgrade({ ...f.plan.manifest, returnPriceUpgrade: { ...returnUpgrade(), ...patch } }, oldContract, newContract), false, JSON.stringify(patch));
  for (const patch of [{ reloadId: "bad" }, { planSha256: "bad" }, { targetDatabase: { name: "nalivdata", oid: 1 } }, { sourceSchema: { name: "raw_1c", oid: 1 } }]) {
    assert.equal(validReturnPriceUpgrade({ ...f.plan.manifest, ...patch }, oldContract, newContract), false);
  }
  const upgrade = publishUpgradeCycle(f);
  upgrade.state = "verified"; upgrade.verifiedAt = "2026-06-04T01:00:00Z";
  assert.equal(validReturnPriceUpgrade(f.plan.manifest, oldContract, newContract), true);
  upgrade.canaryPasses[1].targetSha256 = "c".repeat(64);
  assert.equal(validReturnPriceUpgrade(f.plan.manifest, oldContract, newContract), false);
});

test("old ready plan remains bound to the upgraded layout without certifying old return prices", async () => {
  const f = retailFixture(), original = structuredClone(f.jobs);
  const result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.equal(result.completedJobs, 2);
  assert.deepEqual(result.returnPriceIntervals, []);
  assert.deepEqual(f.jobs, original);
  assert.equal(Object.keys(result).includes("returnPriceIntervals"), false);
  assert.equal(JSON.stringify(result).includes("returnPriceIntervals"), false);
  assert.equal(evaluateCoverage(result, "retail", { from: new Date("2026-06-01"), to: new Date("2026-06-03") }, "2026-06-04").status, "verified");
  f.plan.manifest.targetDatabase.oid = 1;
  assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
});

test("arbitrary hash transitions, wrong plan identity and missing retained children remain blocked", async () => {
  for (const mutate of [
    (f: ReturnType<typeof retailFixture>) => { f.layout.contract_sha256 = "0".repeat(64); },
    (f: ReturnType<typeof retailFixture>) => { f.layout.migration_id = upgradeCycle; },
    (f: ReturnType<typeof retailFixture>) => { f.plan.table_schema = "other"; },
    (f: ReturnType<typeof retailFixture>) => { f.plan.manifest.reloadId = upgradeCycle; },
    (f: ReturnType<typeof retailFixture>) => { delete f.jobs[0].verified_manifest.tables[returnTable]; }
  ]) {
    const f = retailFixture(); mutate(f);
    assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
  }
});

test("verified upgrade requires its complete daily cycle and retained price evidence", async () => {
  const f = retailFixture(), upgrade = publishUpgradeCycle(f);
  upgrade.state = "verified"; upgrade.verifiedAt = "2026-06-04T01:00:00Z";
  let result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.returnPriceIntervals, [{ from: "2026-06-01", to: "2026-06-02" }, { from: "2026-06-02", to: "2026-06-03" }]);
  for (const status of ["pending", "failed", "running", "paused_capacity"]) {
    f.jobs[3].status = status;
    result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "blocked", status);
    assert.deepEqual(result.returnPriceIntervals, []);
  }
  f.jobs[3].status = "verified";
  delete f.jobs[3].verified_manifest.tables[returnTable].nullCounts.tsena;
  assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
});

test("a verified upgrade cannot substitute cycle scopes, worker adoption or a different canary result", async () => {
  for (const mutate of [
    (f: ReturnType<typeof retailFixture>) => { f.plan.source_sha256 = "0".repeat(64); },
    (f: ReturnType<typeof retailFixture>) => { f.plan.manifest.routineCycles[upgradeCycle].window.toExclusive = "2026-06-04"; },
    (f: ReturnType<typeof retailFixture>) => { f.plan.manifest.routineCycles[upgradeCycle].jobs = []; },
    (f: ReturnType<typeof retailFixture>) => { f.plan.manifest.returnPriceUpgrade!.canaryPasses.forEach(pass => { pass.sourceSha256 = "0".repeat(64); }); },
    (f: ReturnType<typeof retailFixture>) => { f.plan.manifest.returnPriceUpgrade!.canaryPasses.forEach(pass => { pass.targetSha256 = "0".repeat(64); }); }
  ]) {
    const f = retailFixture(), upgrade = publishUpgradeCycle(f);
    upgrade.state = "verified"; upgrade.verifiedAt = "2026-06-04T01:00:00Z";
    mutate(f);
    assert.equal((await readReloadReadiness(f.executor as never)).status, "blocked");
  }
});

test("price intervals are field-specific verified evidence on fresh layouts and partial backfills", async () => {
  const f = retailFixture(false);
  f.jobs[0].verified_manifest.tables[returnTable].nullCounts.tsena = 2;
  f.jobs[0].verified_manifest.tables[retailTable].rows = 1;
  f.jobs[0].verified_manifest.tables[returnTable].rows = 2;
  f.jobs[0].source_rows = 3n; f.jobs[0].written_rows = 3n;
  let result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.returnPriceIntervals, [{ from: "2026-06-01", to: "2026-06-02" }], "explicit source NULL prices certify the field, not a fabricated zero");
  const g = retailFixture();
  publishUpgradeCycle(g);
  g.jobs[2].status = "failed";
  result = await readReloadReadiness(g.executor as never);
  assert.equal(result.status, "ready", "a failed additive price backfill does not revoke old certified fields");
  assert.deepEqual(result.returnPriceIntervals, [{ from: "2026-06-02", to: "2026-06-03" }]);
});

test("new ordinary retail cycles extend return price certification only after verified field evidence", async () => {
  const f = retailFixture(false);
  const cycleId = "00000000-0000-4000-8000-000000000004";
  const descriptor = { ...f.plan.manifest.recoveryJobs[0], jobKey: "9".repeat(64), cycleId, phase: "incremental", rangeStart: "2026-06-03", rangeEndExclusive: "2026-06-04" };
  f.plan.manifest.routineCycles[cycleId] = { createdAt: "2026-06-04T00:00:00Z", window: { from: "2026-06-03", toExclusive: "2026-06-04" }, jobs: [descriptor] };
  const routine = {
    ...structuredClone(f.jobs[0]), job_key: descriptor.jobKey, cycle_id: cycleId, phase: "incremental",
    range_start: descriptor.rangeStart, range_end_exclusive: descriptor.rangeEndExclusive, status: "pending",
    verified_manifest: { ...structuredClone(f.jobs[0].verified_manifest), jobKey: descriptor.jobKey, scope: {
      kind: "dated", rangeStart: descriptor.rangeStart, rangeEndExclusive: descriptor.rangeEndExclusive, balancePeriod: null
    } }
  };
  routine.verified_manifest.tables[returnTable].nullCounts.tsena = 0;
  f.jobs.push(routine);
  assert.deepEqual((await readReloadReadiness(f.executor as never)).returnPriceIntervals, []);
  routine.status = "failed";
  assert.deepEqual((await readReloadReadiness(f.executor as never)).returnPriceIntervals, []);
  routine.status = "verified";
  const result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.returnPriceIntervals, [{ from: "2026-06-03", to: "2026-06-04" }]);
});

test("return price evidence must belong to the dated retail source, not an entity-name lookalike", async () => {
  const f = retailFixture(false);
  f.jobs[0].verified_manifest.tables[returnTable].nullCounts.tsena = 0;
  f.plan.manifest.sources[0].kind = "snapshot";
  for (const job of f.jobs) job.verified_manifest.scope.kind = "snapshot";
  assert.deepEqual((await readReloadReadiness(f.executor as never)).returnPriceIntervals, []);
  const g = retailFixture(), upgrade = publishUpgradeCycle(g);
  upgrade.state = "verified"; upgrade.verifiedAt = "2026-06-04T01:00:00Z";
  g.plan.manifest.sources[0].kind = "snapshot";
  for (const job of g.jobs) job.verified_manifest.scope.kind = "snapshot";
  assert.equal((await readReloadReadiness(g.executor as never)).status, "blocked");
});

test("upgrade dates reject year zero and timestamps cannot predate application or omit their timezone", () => {
  const f = retailFixture(), upgrade = publishUpgradeCycle(f);
  upgrade.state = "verified"; upgrade.verifiedAt = "2026-06-04T01:00:00Z";
  for (const patch of [
    { rangeStart: "0000-01-01" }, { appliedAt: "0000-01-01T00:00:00Z" },
    { verifiedAt: "2026-06-03T23:59:59Z" }, { verifiedAt: "2026-06-04T01:00:00" },
    { canaryPasses: [upgrade.canaryPasses[0], { ...upgrade.canaryPasses[1], sourceSha256: "0".repeat(64) }] }
  ]) assert.equal(validReturnPriceUpgrade({ ...f.plan.manifest, returnPriceUpgrade: { ...upgrade, ...patch } }, oldContract, newContract), false);
});

test("a fully verified supplier-receipt extension lowers only that source's horizon", async () => {
  const f = receiptExtensionFixture();
  const extended = await readReloadReadiness(f.executor as never);
  assert.equal(extended.status, "ready");
  assert.equal(supplierCoverage(extended, "2026-06-01", "2026-06-03").status, "verified");
  assert.equal(supplierCoverage(extended, "2026-05-31", "2026-06-01").reason, "before_horizon", "nothing earlier than the proven extension");
  assert.equal(evaluateCoverage(extended, "receipts", { from: new Date("2026-05-31"), to: new Date("2026-06-01") }, "2026-06-04").reason, "before_horizon");
  assert.equal(extended.sources.find(source => source.table === supplierParent)?.verifiedThrough, "2026-06-03");
  Reflect.deleteProperty(f.manifest, "supplierReceiptCoverageUpgrade");
  const plain = await readReloadReadiness(f.executor as never);
  assert.equal(plain.status, "ready");
  assert.equal(supplierCoverage(plain, "2026-06-01", "2026-06-03").reason, "before_horizon", "without the proof the plan horizon stands");
  assert.equal(supplierCoverage(plain, "2026-06-02", "2026-06-03").status, "verified");
});

test("an unverified, tampered or incomplete supplier-receipt extension is ignored without blocking the ledger", async () => {
  const mutations: Array<[string, (f: ReturnType<typeof receiptExtensionFixture>) => void]> = [
    ["still extending", f => { f.marker.state = "extending"; f.marker.verifiedAt = null; }],
    ["a day not verified", f => { f.jobs.at(-1)!.status = "pending"; }],
    ["evidence checksum altered", f => { f.jobs.at(-1)!.business_sha256 = "0".repeat(64); }],
    ["range starts before the plan", f => { f.marker.rangeStart = "2026-05-01"; }],
    ["range does not end at the source floor", f => { f.marker.rangeEndExclusive = "2026-06-03"; }],
    ["declared cycle is missing", f => { f.marker.cycleId = "00000000-0000-4000-8000-000000000009"; }],
    ["window does not match the proof", f => { f.manifest.routineCycles[extensionCycle].window.from = "2026-06-02"; }],
    ["job key is not its identity", f => { f.extensionDay.jobKey = "9".repeat(64); f.manifest.routineCycles[extensionCycle].jobs[0].jobKey = "9".repeat(64); f.jobs.at(-1)!.job_key = "9".repeat(64); f.jobs.at(-1)!.verified_manifest.jobKey = "9".repeat(64); }],
    ["wrong phase", f => {
      const key = digest({ reloadId: id, cycleId: extensionCycle, phase: "incremental", sourceEntity: supplierEntity, rangeStart: "2026-06-01", rangeEndExclusive: "2026-06-02", balancePeriod: null });
      const [descriptor] = f.manifest.routineCycles[extensionCycle].jobs, job = f.jobs.at(-1)!;
      Object.assign(descriptor, { phase: "incremental", jobKey: key });
      Object.assign(job, { phase: "incremental", job_key: key });
      job.verified_manifest.jobKey = key;
    }],
    ["unknown field", f => { Object.assign(f.marker, { extra: 1 }); }],
    ["marker is not an object", f => { Object.assign(f.manifest, { supplierReceiptCoverageUpgrade: "verified" }); }]
  ];
  for (const [name, mutate] of mutations) {
    const f = receiptExtensionFixture();
    mutate(f);
    const result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "ready", `${name}: the ledger itself stays readable`);
    assert.equal(supplierCoverage(result, "2026-06-01", "2026-06-02").reason, "before_horizon", `${name}: the extension must not be trusted`);
    assert.equal(supplierCoverage(result, "2026-06-02", "2026-06-03").status, "verified", `${name}: ordinary coverage is unchanged`);
  }
});

test("pending-source errors name the requested business source in Russian", async () => {
  const f = fixture(); f.jobs[0].status = "pending"; f.plan.status = "reloading";
  const result = await readReloadReadiness(f.executor as never);
  assert.throws(() => requireCoverage(result, { kind: "receipts", from: new Date("2026-06-01"), to: new Date("2026-06-02") }), (error: unknown) => {
    assert.ok(error instanceof ReloadIncompleteError); assert.match(error.message, /чеки ККМ/); assert.doesNotMatch(error.message, /document_/); return true;
  });
});

test("a verified history extension moves a horizon earlier than the receipt extension; anything less is ignored", async () => {
  const f = receiptExtensionFixture();
  const historyCycle = "00000000-0000-4000-8000-000000000008";
  const identity = { reloadId: id, cycleId: historyCycle, phase: "deep_reread", sourceEntity: supplierEntity,
    rangeStart: "2026-05-31", rangeEndExclusive: "2026-06-01", balancePeriod: null };
  const day = { ...f.extensionDay, jobKey: digest(identity), cycleId: historyCycle, rangeStart: "2026-05-31", rangeEndExclusive: "2026-06-01" };
  f.manifest.routineCycles[historyCycle] = { createdAt: "2026-06-04T00:00:00Z", window: { from: "2026-05-31", toExclusive: "2026-06-01" }, jobs: [day as never] };
  const marker = { version: 1, cycleId: historyCycle, rangeStart: "2026-05-31", ends: { [supplierParent]: "2026-06-01" },
    workerSourceSha256: "e".repeat(64), appliedAt: "2026-06-04T00:00:00+00:00", state: "verified", verifiedAt: "2026-06-04T01:00:00+00:00" };
  Object.assign(f.manifest, { historyCoverageUpgrade: marker });
  const previous = f.jobs.find(job => job.job_key === f.extensionDay.jobKey)!;
  const manifestOf = (previous as unknown as { verified_manifest: { scope: object } }).verified_manifest;
  const row = { ...previous, job_key: day.jobKey, cycle_id: historyCycle, range_start: "2026-05-31", range_end_exclusive: "2026-06-01",
    verified_manifest: { ...manifestOf, jobKey: day.jobKey, scope: { ...manifestOf.scope, rangeStart: "2026-05-31", rangeEndExclusive: "2026-06-01" } } };
  f.jobs.push(row as never);
  const extended = await readReloadReadiness(f.executor as never);
  assert.equal(extended.status, "ready");
  assert.equal(supplierCoverage(extended, "2026-05-31", "2026-06-03").status, "verified");
  assert.equal(supplierCoverage(extended, "2026-05-30", "2026-06-01").reason, "before_horizon");
  marker.state = "extending";
  const pending = await readReloadReadiness(f.executor as never);
  assert.equal(pending.status, "ready");
  assert.equal(supplierCoverage(pending, "2026-05-31", "2026-06-03").reason, "before_horizon");
});
