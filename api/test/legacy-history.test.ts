import assert from "node:assert/strict";
import test from "node:test";
import type { ReloadReadinessState } from "../src/services/reload-readiness.js";
import { verifiedTurnoverPriceSources } from "./turnover-price-source-fixture.js";

process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
const { historyFor, sourceTables, withLegacyHistory } = await import("../src/services/legacy-history.js");
const { evaluateCoverage } = await import("../src/services/reload-readiness.js");
const { certifyTurnoverPriceSources } = await import("../src/services/turnover-price-source.js");

const source = (key: string, start: string) => ({
  source: { key, entity: key, kind: "dated" as const, tables: [key], floor: "2026-06-01", required: true },
  // An isolated audit before the verified run must not move the boundary.
  intervals: [{ from: "2026-02-01", to: "2026-02-02" }, { from: start, to: "2026-05-01" }, { from: "2026-05-01", to: "2026-12-01" }]
});
const state = (receiptsStart = "2026-04-08"): ReloadReadinessState => ({
  status: "ready", from: "2026-06-01", toExclusive: "2026-12-01", completedJobs: 1, totalJobs: 1, sources: [], databaseBytes: 1, pauseAtBytes: 2,
  binding: "live", returnPriceIntervals: [], coverageSources: [source("retail", "2026-04-08"), source("receipts", receiptsStart)],
  // Purchase price documents are verified from the beginning, accounting sources only from April.
  priceSourceEvidence: verifiedTurnoverPriceSources("2026-04-09", "2026-12-01").map(source => source.tables[0] !== "document_ustanovka_tsen_nomenklatury" ? source
    : { ...source, floor: "2019-12-01", jobs: source.jobs.map(job => ({ ...job, from: "2019-12-01" })) })
});
const status = (readiness: ReloadReadinessState, from: string, to: string) =>
  evaluateCoverage(readiness, "retail", { from: new Date(from), to: new Date(to) }, "2026-12-02").status;

test("the legacy period ends where both retail documents and cheques are verified without a gap", () => {
  const readiness = withLegacyHistory(state("2026-04-20"), "2019-12-26");
  assert.deepEqual(readiness.legacyHistory, { from: "2019-12-26", liveFrom: "2026-04-20" });
  assert.equal(status(readiness, "2026-01-01", "2026-05-15"), "verified");
  assert.equal(status(readiness, "2019-12-01", "2020-01-01"), "unavailable");
  assert.notEqual(readiness.binding, "live");
});

test("without a legacy schema old periods stay unavailable and nothing changes", () => {
  const live = state();
  assert.equal(withLegacyHistory(live, null), live);
  assert.equal(status(live, "2026-01-01", "2026-02-01"), "unavailable");
});

test("only a request that starts before the live documents reads the legacy schema", () => {
  const readiness = withLegacyHistory(state(), "2019-12-26");
  assert.equal(historyFor(readiness, "2026-04-08"), null);
  assert.deepEqual(historyFor(readiness, "2026-04-07"), { from: "2025-04-07", liveFrom: "2026-04-08" });
  assert.deepEqual(historyFor(readiness, "2020-01-10"), { from: "2019-12-26", liveFrom: "2026-04-08" });
  assert.equal(sourceTables(null).sameSchema("l", "r").sql, "");
  assert.match(sourceTables(historyFor(readiness, "2026-04-07")).sameSchema("l", "r").sql, /l\.is_legacy = r\.is_legacy/);
});

test("legacy costs open the old period but later days still need their proof", () => {
  const readiness = withLegacyHistory(state(), "2019-12-26"), cutoff = "2026-12-01 00:00:00";
  const old = { from: "2026-01-01", to: "2026-02-01", cutoff }, history = historyFor(readiness, old.from);
  assert.throws(() => certifyTurnoverPriceSources(readiness, old));
  assert.equal(certifyTurnoverPriceSources(readiness, old, history).legacyCostsBefore, "2026-04-09");
  const across = { from: "2026-04-01", to: "2026-05-01", cutoff };
  assert.equal(certifyTurnoverPriceSources(readiness, across, history).floors.register, "2026-04-09");
  const register = readiness.priceSourceEvidence!.find(({ tables }) => tables[0]!.startsWith("information_register"))!;
  register.jobs.push({ ...register.jobs[0]!, key: "pending", from: "2026-04-20", to: "2026-04-21", scheduledAt: "2026-12-01T00:00:00Z", verification: null });
  assert.throws(() => certifyTurnoverPriceSources(readiness, across, history));
});
