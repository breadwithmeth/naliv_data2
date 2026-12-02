import assert from "node:assert/strict";
import { test } from "node:test";
import { certifyMonthJobs, certifyMonthPhysicalSources, type MonthSourceJob, type PhysicalMonthSources } from "../src/services/turnover-month-proof.js";
const dates = Array.from({ length: 31 }, (_, i) => i === 30 ? "2026-12-01" : `2026-11-${String(i + 1).padStart(2, "0")}`);
const evidence = (rows: number, quantities = "0", money = "0") => ({ rows, nullCounts: { kolichestvo: 0, summa: 0 }, resourceTotals: { kolichestvo: quantities, summa: money } });
function fixture() {
  const catalogs = ["catalog_nomenklatura", "catalog_bazovye_edinitsy_izmereniya", "catalog_magaziny", "catalog_vidy_tsen", "catalog_sklady", "catalog_tovarnye_gruppy"];
  const job = (table: string, changes: Partial<MonthSourceJob> = {}): MonthSourceJob => ({ jobKey: table, parentTable: table, childTables: [], rangeStart: null, rangeEndExclusive: null, balancePeriod: null, status: "verified", verifiedAt: "2026-12-02T12:00:00Z", sourceSha256: "a".repeat(64), evidence: { tables: { [table]: evidence(1) } }, ...changes });
  const jobs = catalogs.map(t => job(t));
  for (const table of ["document_ustanovka_tsen_nomenklatury", "document_ustanovka_sebestoimosti", "information_register_sebestoimost_nomenklatury_record_type", "document_pereschet_tovarov"])
    jobs.push(job(table, { rangeStart: "2026-10-01", rangeEndExclusive: "2026-10-02" }));
  for (let i = 0; i < 31; i++) jobs.push(job("accumulation_register_tovary_na_skladah_balance", { jobKey: `stock-${i}`, balancePeriod: `${dates[i]}T00:00:00` }));
  for (let i = 0; i < 30; i++) jobs.push(job("document_postuplenie_tovarov", { jobKey: `receipts-${i}`, childTables: ["document_postuplenie_tovarov_tovary"], rangeStart: dates[i]!, rangeEndExclusive: dates[i + 1]!, evidence: { tables: { document_postuplenie_tovarov: evidence(1), document_postuplenie_tovarov_tovary: evidence(1, "1.25", "2.55") } } }));
  const physical: PhysicalMonthSources = { receiptNumeric: true, snapshots: dates.map(date => ({ date, rows: 1 })), receipts: dates.slice(0, 30).map(date => ({ date, headers: 1, rows: 1, nullQuantity: 0, nullAmount: 0, quantity: "1.25", amount: "2.55" })), unresolvedCheques: 0, unresolvedShifts: 0 };
  return { jobs, physical };
}

test("valuation cannot run between incomplete routine catalog/price/accounting jobs", () => {
  for (const table of ["catalog_nomenklatura", "document_ustanovka_tsen_nomenklatury", "document_ustanovka_sebestoimosti", "information_register_sebestoimost_nomenklatury_record_type"]) for (const status of ["pending", "running", "failed"]) {
    const f = fixture(); f.jobs.find(j => j.parentTable === table)!.status = status;
    assert.throws(() => certifyMonthJobs(f.jobs), { statusCode: 503 });
  }
});

test("one surviving row cannot certify a partially deleted stock snapshot", () => {
  const f = fixture(); f.jobs.find(j => j.jobKey === "stock-15")!.evidence!.tables.accumulation_register_tovary_na_skladah_balance.rows = 2;
  assert.throws(() => certifyMonthPhysicalSources(certifyMonthJobs(f.jobs), f.physical), /сним/i);
});

test("integer receipt fields and truncated subtotals cannot be certified as exact decimal purchases", () => {
  const f = fixture(); f.physical.receiptNumeric = false;
  assert.throws(() => certifyMonthPhysicalSources(certifyMonthJobs(f.jobs), f.physical), /поступ/i);
  f.physical.receiptNumeric = true; f.physical.receipts[29]!.amount = "2";
  assert.throws(() => certifyMonthPhysicalSources(certifyMonthJobs(f.jobs), f.physical), /поступ/i);
});

test("unresolved November cheque references are explicit missing coverage, not zero out-of-month shifts", () => {
  const f = fixture(); f.physical.unresolvedCheques = 365; f.physical.unresolvedShifts = 26;
  assert.throws(() => certifyMonthPhysicalSources(certifyMonthJobs(f.jobs), f.physical), /365.*26/);
});

test("receipt proof row count and null counts are independent of matching money totals", () => {
  for (const changes of [{ rows: 2 }, { nullQuantity: 1 }, { nullAmount: 1 }]) {
    const f = fixture(); Object.assign(f.physical.receipts[0]!, changes);
    assert.throws(() => certifyMonthPhysicalSources(certifyMonthJobs(f.jobs), f.physical), /поступ/i);
  }
});

test("a source proof change invalidates generation even without a plan revision change", () => {
  const f = fixture(), before = certifyMonthJobs(f.jobs);
  f.jobs[0]!.sourceSha256 = "b".repeat(64);
  const after = certifyMonthJobs(f.jobs);
  assert.notEqual(before.generation, after.generation);
  assert.deepEqual(certifyMonthPhysicalSources(after, f.physical), dates);
});

test("a newer verified exact-scope replay supersedes an old failed job, but newer pending work blocks", () => {
  const f = fixture(), old = f.jobs.find(j => j.parentTable === "catalog_nomenklatura")!;
  old.status = "failed"; old.scheduledAt = "2026-12-02T14:00:00+03:00";
  const newer = { ...old, jobKey: "new-reference", status: "verified", scheduledAt: "2026-12-02T12:00:00Z" };
  f.jobs.push(newer);
  assert.ok(certifyMonthJobs(f.jobs).jobs.some(j => j.jobKey === "new-reference"));
  newer.status = "pending";
  assert.throws(() => certifyMonthJobs(f.jobs), { statusCode: 503 });
});

test("numeric widening alone cannot certify unreplayed November receipts", () => {
  const f = fixture(), after = "2026-12-02T13:00:00Z";
  assert.throws(() => certifyMonthPhysicalSources(certifyMonthJobs(f.jobs, after), f.physical), /поступ/i);
  for (const job of f.jobs) if (job.parentTable === "document_postuplenie_tovarov") job.verifiedAt = "2026-12-02T14:00:00Z";
  assert.deepEqual(certifyMonthPhysicalSources(certifyMonthJobs(f.jobs, after), f.physical), dates);
});

test("valuation scopes after the approved December cutoff do not block November", () => {
  const f = fixture();
  f.jobs.push({ ...f.jobs.find(j => j.parentTable === "document_ustanovka_tsen_nomenklatury")!, jobKey: "future-prices", rangeStart: "2026-12-03", rangeEndExclusive: "2026-12-04", status: "pending" });
  assert.deepEqual(certifyMonthPhysicalSources(certifyMonthJobs(f.jobs), f.physical), dates);
});
