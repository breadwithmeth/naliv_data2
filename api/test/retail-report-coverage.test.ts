import assert from "node:assert/strict";
import test from "node:test";
import { getCertifiedRetailCoverage } from "../src/services/retail-report-coverage.js";
import { compensationReadiness } from "./marketing-compensation-fixture.js";

const window = (from: string, to: string) => ({ from: new Date(from), to: new Date(to) });
const readiness = compensationReadiness([
  { from: "2026-05-31", to: "2026-06-02" },
  { from: "2026-06-02", to: "2026-06-03" },
  { from: "2026-06-04", to: "2026-06-10" }
]);

test("retail coverage clips to the source floor and does not bridge an interior gap", () => {
  const coverage = getCertifiedRetailCoverage(readiness, window("2026-05-29", "2026-06-12"), "2026-06-20");
  assert.deepEqual(coverage, { status: "partial", requestedFrom: "2026-05-29", requestedToExclusive: "2026-06-12", from: "2026-06-01", toExclusive: "2026-06-03" });
});

test("retail coverage can start after an earlier gap but never includes the current business day", () => {
  assert.deepEqual(getCertifiedRetailCoverage(readiness, window("2026-06-03", "2026-06-09"), "2026-06-06"), {
    status: "partial", requestedFrom: "2026-06-03", requestedToExclusive: "2026-06-09", from: "2026-06-04", toExclusive: "2026-06-06"
  });
  assert.deepEqual(getCertifiedRetailCoverage(readiness, window("2026-06-04", "2026-06-06"), "2026-06-06"), {
    status: "verified", requestedFrom: "2026-06-04", requestedToExclusive: "2026-06-06", from: "2026-06-04", toExclusive: "2026-06-06"
  });
});

test("retail coverage is unavailable when only open days or incomplete source tables are certified", () => {
  const unavailable = { status: "unavailable", requestedFrom: "2026-06-06", requestedToExclusive: "2026-06-08", from: null, toExclusive: null };
  const requested = window("2026-06-06", "2026-06-08");
  assert.deepEqual(getCertifiedRetailCoverage(readiness, requested, "2026-06-06"), unavailable);
  const [retail] = readiness.coverageSources;
  const incomplete = { ...readiness, coverageSources: [{ ...retail, source: { ...retail.source, tables: retail.source.tables.slice(0, 2) } }] };
  assert.deepEqual(getCertifiedRetailCoverage(incomplete, requested, "2026-06-20"), unavailable);
});
