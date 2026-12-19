import assert from "node:assert/strict";
import { test } from "node:test";
import { digest, id, newContract, stockEntryContract, stockEntryProof, receiptSku, historicalReceiptProof, returnTable, upgradeCycle, retailFixture, stockEntryFixture, lowLoadFixture, nativeStockEntryFixture, readReloadReadiness, evaluateCoverage } from "./reload-readiness-fixture.js";

test("a low-load worker edge leaves predecessor evidence intact and authorizes only the v2 stock inventory bounds", async () => {
  const f = lowLoadFixture();
  const proof = f.manifest.stockEntryCostBackfill;
  const edge = f.manifest.lowLoadWorkerUpgrade;
  Reflect.deleteProperty(f.manifest, "stockEntryCostBackfill");
  Reflect.deleteProperty(f.manifest, "lowLoadWorkerUpgrade");
  const predecessor = await readReloadReadiness(f.executor as never);
  Object.assign(f.manifest, { lowLoadWorkerUpgrade: edge });
  const adopted = await readReloadReadiness(f.executor as never);
  assert.equal(adopted.status, "ready");
  assert.equal(adopted.stockEntryCostAvailable, false);
  assert.equal(adopted.stockEntryCostCoverage, undefined);
  assert.deepEqual(adopted.returnPriceIntervals, predecessor.returnPriceIntervals);
  assert.notEqual(adopted.binding, predecessor.binding);

  Object.assign(f.manifest, { stockEntryCostBackfill: proof });
  const verified = await readReloadReadiness(f.executor as never);
  assert.equal(verified.status, "ready");
  assert.equal(verified.stockEntryCostAvailable, true);
  assert.deepEqual(verified.stockEntryCostCoverage, { from: "2026-05-20", toExclusive: "2026-11-26" });
  assert.equal(Object.keys(verified).includes("stockEntryCostCoverage"), false);
  assert.deepEqual(verified.returnPriceIntervals, predecessor.returnPriceIntervals);
  assert.notEqual(verified.binding, adopted.binding);
  proof.sourceInventorySha256 = "c".repeat(64);
  assert.notEqual((await readReloadReadiness(f.executor as never)).binding, verified.binding);
});

test("unapproved worker edges and v1/v2 stock certificate mixtures cannot authorize valuation", async () => {
  type Fixture = ReturnType<typeof lowLoadFixture>;
  const cases: Array<[string, (f: Fixture) => void]> = [
    ["v2 without edge", f => { Reflect.deleteProperty(f.manifest, "lowLoadWorkerUpgrade"); }],
    ["v1 with edge", f => { Object.assign(f.manifest, { stockEntryCostBackfill: stockEntryProof() }); }],
    ["unreviewed predecessor", f => {
      f.manifest.lowLoadWorkerUpgrade.fromSha256 = f.manifest.stockEntryCostUpgrade.workerSourceSha256 = "d".repeat(64);
    }],
    ["same worker", f => { f.manifest.lowLoadWorkerUpgrade.toSha256 = f.manifest.lowLoadWorkerUpgrade.fromSha256; }],
    ["noncanonical successor", f => { f.manifest.lowLoadWorkerUpgrade.toSha256 = "A".repeat(64); }],
    ["edge before stock activation", f => { f.manifest.lowLoadWorkerUpgrade.appliedAt = "2026-06-04T01:59:59Z"; }],
    ["extra edge field", f => { Object.assign(f.manifest.lowLoadWorkerUpgrade, { reason: "upgrade" }); }],
    ["unbound original return worker", f => { f.plan.source_sha256 = f.manifest.lowLoadWorkerUpgrade.toSha256; }],
    ["proof before edge", f => { f.manifest.stockEntryCostBackfill.verifiedAt = "2026-06-05T09:59:59Z"; }],
    ["proof from predecessor worker", f => { f.manifest.stockEntryCostBackfill.workerSourceSha256 = f.manifest.lowLoadWorkerUpgrade.fromSha256; }],
    ["wrong history cutoff", f => { f.manifest.stockEntryCostBackfill.toExclusive = "2026-11-27"; }],
    ["empty inventory interval", f => { f.manifest.stockEntryCostBackfill.from = "2026-11-26"; }],
    ["invalid inventory date", f => { f.manifest.stockEntryCostBackfill.from = "2026-02-29"; }],
    ["absent inventory fingerprint", f => { Reflect.deleteProperty(f.manifest.stockEntryCostBackfill, "sourceInventorySha256"); }],
    ["extra inventory field", f => { Object.assign(f.manifest.stockEntryCostBackfill, { partial: false }); }],
    ["invalid null count", f => { f.manifest.stockEntryCostBackfill.nullCounts.tsena = 4; }]
  ];
  for (const [why, mutate] of cases) {
    const f = lowLoadFixture();
    mutate(f);
    const result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "blocked", why);
    assert.equal(result.stockEntryCostCoverage, undefined, why);
  }
  const native = nativeStockEntryFixture();
  Object.assign(native.plan.manifest, { lowLoadWorkerUpgrade: lowLoadFixture().manifest.lowLoadWorkerUpgrade });
  assert.equal((await readReloadReadiness(native.executor as never)).status, "blocked");
});

test("v2 historical supplier proofs require the same generation inside stage coverage without certifying the routine source", async t => {
  // Keep the out-of-stage case in the past so the open-day guard cannot hide a missing stage check.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-30T00:00:00Z") });
  const f = lowLoadFixture();
  // Narrow the stage to distinguish both proof bounds from the ordinary reload floor.
  f.manifest.stockEntryCostBackfill.from = "2026-06-02";
  const receipts = "document_postuplenie_tovarov";
  f.manifest.sources.push({
    key: receipts, entity: "Document_ПоступлениеТоваров", kind: "dated", tables: [receipts, `${receipts}_tovary`],
    floor: "2026-06-03", required: false
  });
  const proof = {
    ...historicalReceiptProof(), version: 2, workerSourceSha256: f.manifest.lowLoadWorkerUpgrade.toSha256,
    from: "2026-06-02", verifiedAt: "2026-11-26T02:00:00Z"
  };
  const before = await readReloadReadiness(f.executor as never);
  Object.assign(f.manifest, { stockEntryReceiptProofs: { [receiptSku]: proof } });
  const after = await readReloadReadiness(f.executor as never);
  assert.equal(after.status, "ready");
  assert.deepEqual(after.stockEntryHistoricalReceiptCoverage, [{ sku: receiptSku, from: "2026-06-02", toExclusive: "2026-06-03" }]);
  assert.notEqual(after.binding, before.binding);
  const window = { from: new Date("2026-06-02"), to: new Date("2026-06-03") };
  assert.equal(evaluateCoverage(after, receipts, window, "2026-11-26").reason, "before_horizon");
  for (const [why, entry] of [
    ["unversioned proof", historicalReceiptProof()],
    ["other worker", { ...proof, workerSourceSha256: f.plan.source_sha256 }],
    ["before stage", { ...proof, from: "2026-06-01" }],
    ["past stage", { ...proof, toExclusive: "2026-11-27", verifiedAt: "2026-11-28T02:00:00Z" }],
    ["before stage verification", { ...proof, verifiedAt: "2026-11-26T00:59:59Z" }],
    ["extra key", { ...proof, extra: true }]
  ] as const) {
    Object.assign(f.manifest, { stockEntryReceiptProofs: { [receiptSku]: entry } });
    const result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "blocked", why);
    assert.equal(result.stockEntryHistoricalReceiptCoverage, undefined, why);
  }
});

test("stock entry activation preserves the verified return generation and its price intervals", async () => {
  const f = stockEntryFixture();
  const result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.equal(result.stockEntryCostAvailable, true);
  assert.equal(result.stockEntryCostBackfillVerified, true);
  assert.equal(result.stockEntryCostCoverage, undefined);
  assert.equal(Object.keys(result).includes("stockEntryCostAvailable"), false);
  assert.match(result.binding, new RegExp(`^${id}:3:ready:verified:.+:${stockEntryContract}:ready$`));
  assert.deepEqual(result.returnPriceIntervals, [{ from: "2026-06-01", to: "2026-06-02" }, { from: "2026-06-02", to: "2026-06-03" }]);
});

test("prepared stock entry layout preserves ordinary readiness but cannot authorize valuation until hydration is verified", async () => {
  const f = stockEntryFixture();
  Reflect.deleteProperty(f.manifest, "stockEntryCostBackfill");
  const prepared = await readReloadReadiness(f.executor as never);
  assert.equal(prepared.status, "ready");
  assert.equal(prepared.stockEntryCostAvailable, false);
  assert.equal(prepared.stockEntryCostBackfillVerified, false);
  assert.equal(prepared.returnPriceIntervals.length, 2);
  Object.assign(f.manifest, { stockEntryCostBackfill: stockEntryProof() });
  f.plan.revision++;
  const completed = await readReloadReadiness(f.executor as never);
  assert.equal(completed.stockEntryCostAvailable, true);
  assert.equal(completed.stockEntryCostBackfillVerified, true);
  assert.notEqual(completed.binding, prepared.binding);
});

test("historical receipt proof authorizes only its private SKU interval and changes the cache identity, not receipt source coverage", async () => {
  const f = stockEntryFixture();
  const receipts = "document_postuplenie_tovarov";
  f.manifest.sources.push({
    key: receipts, entity: "Document_ПоступлениеТоваров", kind: "dated", tables: [receipts, `${receipts}_tovary`],
    floor: "2026-06-03", required: false
  });
  const window = { from: new Date("2026-06-01"), to: new Date("2026-06-03") };
  const before = await readReloadReadiness(f.executor as never);
  assert.equal(before.stockEntryHistoricalReceiptCoverage, undefined);
  Object.assign(f.manifest, { stockEntryReceiptProofs: { [receiptSku]: historicalReceiptProof() } });
  const after = await readReloadReadiness(f.executor as never);
  assert.equal(after.status, "ready");
  assert.deepEqual(after.stockEntryHistoricalReceiptCoverage, [{ sku: receiptSku, from: "2026-06-01", toExclusive: "2026-06-03" }]);
  assert.equal(Object.keys(after).includes("stockEntryHistoricalReceiptCoverage"), false);
  assert.notEqual(after.binding, before.binding);
  assert.equal(evaluateCoverage(after, receipts, window, "2026-06-06").reason, "before_horizon");
  assert.deepEqual(evaluateCoverage(after, receipts, window, "2026-06-06"), evaluateCoverage(before, receipts, window, "2026-06-06"));
  const changedDigests = { ...historicalReceiptProof(), sourceSha256: "e".repeat(64), targetSha256: "e".repeat(64) };
  Object.assign(f.manifest, { stockEntryReceiptProofs: { [receiptSku]: changedDigests } });
  const replacement = await readReloadReadiness(f.executor as never);
  assert.deepEqual(replacement.stockEntryHistoricalReceiptCoverage, after.stockEntryHistoricalReceiptCoverage);
  assert.notEqual(replacement.binding, after.binding, "same scope with newer proof bytes must invalidate cached valuation");
});

test("historical receipt proof fails closed for an unapproved layout, invalid range, or altered parity", async () => {
  const good = historicalReceiptProof();
  for (const [why, sku, patch] of [
    ["uppercase SKU", receiptSku.toUpperCase(), {}], ["blank SKU", "00000000-0000-0000-0000-000000000000", {}],
    ["invalid leap day", receiptSku, { from: "2026-02-29" }],
    ["before immutable floor", receiptSku, { from: "2026-05-31" }],
    ["empty range", receiptSku, { toExclusive: good.from }],
    ["range over 366 days", receiptSku, { toExclusive: "2027-06-03", verifiedAt: "2027-06-06T00:00:00Z" }],
    ["after last completed day at verification", receiptSku, { toExclusive: "2026-06-07" }],
    ["proof before verified hydration", receiptSku, { verifiedAt: "2026-06-04T23:59:59Z" }],
    ["digest mismatch", receiptSku, { targetSha256: "0".repeat(64) }],
    ["unexpected field", receiptSku, { workerSourceSha256: "d".repeat(64) }]
  ] as const) {
    const f = stockEntryFixture();
    Object.assign(f.manifest, { stockEntryReceiptProofs: { [sku]: { ...good, ...patch } } });
    const result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "blocked", why);
    assert.equal(result.stockEntryHistoricalReceiptCoverage, undefined, why);
  }
  const empty = stockEntryFixture();
  Object.assign(empty.manifest, { stockEntryReceiptProofs: {} });
  assert.equal((await readReloadReadiness(empty.executor as never)).status, "blocked");
  const oversized = stockEntryFixture();
  Object.assign(oversized.manifest, {
    stockEntryReceiptProofs: Object.fromEntries(Array.from({ length: 257 }, (_, index) =>
      [`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, good]))
  });
  assert.equal((await readReloadReadiness(oversized.executor as never)).status, "blocked");
  const prepared = stockEntryFixture();
  Reflect.deleteProperty(prepared.manifest, "stockEntryCostBackfill");
  const native = retailFixture(false);
  native.layout.contract_sha256 = native.plan.contract_sha256 = stockEntryContract;
  const old = retailFixture();
  for (const f of [prepared, native, old]) {
    Object.assign(f.plan.manifest, { stockEntryReceiptProofs: { [receiptSku]: good } });
    const result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "blocked");
    assert.equal(result.stockEntryHistoricalReceiptCoverage, undefined);
  }
});

test("old compact layouts remain readable without stock entry capability; native stock layouts do not need upgrades", async () => {
  const old = retailFixture();
  const prior = await readReloadReadiness(old.executor as never);
  assert.equal(prior.status, "ready");
  assert.equal(prior.stockEntryCostAvailable, false);
  const fresh = retailFixture(false);
  fresh.layout.contract_sha256 = fresh.plan.contract_sha256 = stockEntryContract;
  fresh.identity.stock_entry_columns = true;
  fresh.jobs[0].verified_manifest.tables[returnTable].nullCounts.tsena = 0;
  const ready = await readReloadReadiness(fresh.executor as never);
  assert.equal(ready.status, "ready");
  assert.equal(ready.stockEntryCostAvailable, false, "native DDL is not historical hydration evidence");
  assert.deepEqual(ready.returnPriceIntervals, [{ from: "2026-06-01", to: "2026-06-02" }]);
  fresh.identity.stock_entry_columns = false;
  const missingOptionalTable = await readReloadReadiness(fresh.executor as never);
  assert.equal(missingOptionalTable.status, "ready");
  assert.equal(missingOptionalTable.stockEntryCostAvailable, false);
  const stale = stockEntryFixture();
  stale.layout.contract_sha256 = newContract;
  assert.equal((await readReloadReadiness(stale.executor as never)).status, "blocked");
});


test("native stock-entry authorization is limited to the completely verified original replay window", async () => {
  const f = nativeStockEntryFixture(), child = f.stockEntryChild;
  let result = await readReloadReadiness(f.executor as never);
  assert.equal(result.stockEntryCostBackfillVerified, true);
  assert.deepEqual(result.stockEntryCostCoverage, { from: "2026-06-01", toExclusive: "2026-06-03" });
  const last = f.jobs.at(-1)!;
  delete last.verified_manifest.tables[child].nullCounts.tsena;
  last.business_sha256 = digest(last.verified_manifest.tables);
  result = await readReloadReadiness(f.executor as never);
  assert.equal(result.status, "ready");
  assert.equal(result.stockEntryCostAvailable, false);
  assert.equal(result.stockEntryCostCoverage, undefined);
});

test("native stock-entry coverage extends through contiguous bound routine days, but not through gaps or incomplete evidence", async () => {
  const f = nativeStockEntryFixture();
  const cycleId = "00000000-0000-4000-8000-000000000006";
  const cycle: (typeof f.plan.manifest.routineCycles)[string] = {
    createdAt: "2026-06-06T00:00:00Z", window: { from: "2026-06-03", toExclusive: "2026-06-06" }, jobs: []
  };
  f.plan.manifest.routineCycles[cycleId] = cycle;
  const addDay = (rangeStart: string, rangeEndExclusive: string) => {
    const original = f.jobs[2];
    const identity = { reloadId: id, cycleId, phase: "incremental", sourceEntity: f.stockEntryEntity, rangeStart, rangeEndExclusive, balancePeriod: null };
    const jobKey = digest(identity);
    const descriptor = { ...f.plan.manifest.recoveryJobs[2], ...identity, jobKey };
    const job = {
      ...structuredClone(original), cycle_id: cycleId, range_start: rangeStart, range_end_exclusive: rangeEndExclusive, job_key: jobKey,
      verified_manifest: { ...structuredClone(original.verified_manifest), jobKey, scope: { kind: "dated", rangeStart, rangeEndExclusive, balancePeriod: null } }
    };
    cycle.jobs.push(descriptor);
    f.jobs.push(job);
    f.plan.revision++;
    return job;
  };
  const initial = await readReloadReadiness(f.executor as never);
  addDay("2026-06-03", "2026-06-04");
  addDay("2026-06-05", "2026-06-06");
  const gap = await readReloadReadiness(f.executor as never);
  assert.deepEqual(gap.stockEntryCostCoverage, { from: "2026-06-01", toExclusive: "2026-06-04" });
  assert.notEqual(gap.binding, initial.binding);
  const middle = addDay("2026-06-04", "2026-06-05");
  const lines = middle.verified_manifest.tables[f.stockEntryChild];
  lines.resourceTotals = { kolichestvo: "0" };
  middle.business_sha256 = digest(middle.verified_manifest.tables);
  assert.deepEqual((await readReloadReadiness(f.executor as never)).stockEntryCostCoverage, gap.stockEntryCostCoverage);
  lines.resourceTotals = { kolichestvo: "0", tsena: "0" };
  middle.business_sha256 = digest(middle.verified_manifest.tables);
  cycle.window.from = "2026-06-05";
  assert.deepEqual((await readReloadReadiness(f.executor as never)).stockEntryCostCoverage, initial.stockEntryCostCoverage);
  cycle.window.from = "2026-06-03";
  assert.deepEqual((await readReloadReadiness(f.executor as never)).stockEntryCostCoverage, { from: "2026-06-01", toExclusive: "2026-06-06" });
});

test("stock entry layout fails closed without the exact reviewed edge, historical worker and verified predecessor", async () => {
  type Fixture = ReturnType<typeof stockEntryFixture>;
  const cases: Array<[string, (f: Fixture) => void]> = [
    ["missing explicit binding", f => { Reflect.deleteProperty(f.manifest, "stockEntryCostUpgrade"); }],
    ["missing physical columns", f => { f.identity.stock_entry_columns = false; }],
    ["plan not ready", f => { f.plan.status = "reloading"; }],
    ["missing predecessor", f => { f.manifest.returnPriceUpgrade = undefined; }],
    ["direct from predecessor contract without verified upgrade", f => { f.plan.contract_sha256 = newContract; f.manifest.returnPriceUpgrade = undefined; }],
    ["native plan with stale upgrade fields", f => { f.plan.contract_sha256 = stockEntryContract; }],
    ["unverified predecessor", f => { f.manifest.returnPriceUpgrade!.state = "backfilling"; f.manifest.returnPriceUpgrade!.verifiedAt = null; }],
    ["wrong worker", f => { f.manifest.stockEntryCostUpgrade.previousWorkerSourceSha256 = "0".repeat(64); }],
    ["same worker", f => { f.manifest.stockEntryCostUpgrade.workerSourceSha256 = f.plan.source_sha256; }],
    ["earlier activation", f => { f.manifest.stockEntryCostUpgrade.appliedAt = "2026-06-04T00:00:00Z"; }],
    ["activation predates verification within one millisecond", f => {
      f.manifest.returnPriceUpgrade!.verifiedAt = "2026-06-04T01:00:00.000002Z";
      f.manifest.stockEntryCostUpgrade.appliedAt = "2026-06-04T01:00:00.000001Z";
    }],
    ["hydration predates activation", f => { f.manifest.stockEntryCostBackfill.verifiedAt = "2026-06-04T01:30:00Z"; }],
    ["hydration null count exceeds rows", f => { f.manifest.stockEntryCostBackfill.nullCounts.tsena = 4; }],
    ["hydration has no linked document", f => { f.manifest.stockEntryCostBackfill.documents = 0; }],
    ["hydration has no value fingerprint", f => { Reflect.deleteProperty(f.manifest.stockEntryCostBackfill, "valuesSha256"); }],
    ["changed column type", f => { f.manifest.stockEntryCostUpgrade.columns.tsena = "double precision"; }],
    ["unexpected column", f => { Object.assign(f.manifest.stockEntryCostUpgrade.columns, { summa: "numeric" }); }],
    ["missing predecessor cycle", f => { delete f.manifest.routineCycles[upgradeCycle]; }],
    ["predecessor day not verified", f => { f.jobs[2].status = "failed"; }],
    ["predecessor table proof changed", f => { f.jobs[2].business_sha256 = "b".repeat(64); }],
    ["missing retained price total", f => {
      const job = f.jobs[2];
      job.verified_manifest.tables[returnTable].resourceTotals = {};
      job.business_sha256 = digest(job.verified_manifest.tables);
    }],
    ["predecessor canary not bound", f => { f.manifest.returnPriceUpgrade!.canaryPasses.forEach(pass => { pass.targetSha256 = "0".repeat(64); }); }]
  ];
  for (const [why, mutate] of cases) {
    const f = stockEntryFixture();
    mutate(f);
    const result = await readReloadReadiness(f.executor as never);
    assert.equal(result.status, "blocked", why);
    assert.equal(result.stockEntryCostAvailable, false, why);
    assert.deepEqual(result.returnPriceIntervals, [], why);
  }
});
