import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReloadReadinessState } from "../src/services/reload-readiness.js";

// Intentionally load the database consumer only after isolated test configuration;
// these coverage tests never connect to PostgreSQL or change a database.
process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:1/nalivdata";
process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
const { requireMonthReadiness } = await import("../src/services/turnover-month-source.js");
function ready(): ReloadReadinessState {
  const specs = [
    { key: "retail", entity: "Document_ОтчетОРозничныхПродажах", tables: ["document_otchet_o_roznichnyh_prodazhah", "document_otchet_o_roznichnyh_prodazhah_tovary", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"] },
    { key: "receipts", entity: "Document_ЧекККМ", tables: ["document_chek_kkm", "document_chek_kkm_tovary"] },
    { key: "document_postuplenie_tovarov", entity: "Document_ПоступлениеТоваров", tables: ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"] }
  ];
  return { status: "ready", from: "2026-06-01", toExclusive: "2026-12-02", binding: "test:1", completedJobs: 3, totalJobs: 3, databaseBytes: 1, pauseAtBytes: 12_000_000_000,
    sources: [...specs.flatMap(s => s.tables.map(table => ({ table, status: "verified" as const, verifiedThrough: "2026-12-02" }))),
      { table: "accumulation_register_tovary_na_skladah_balance", status: "verified", verifiedThrough: "2026-12-01" }],
    coverageSources: specs.map(s => ({ source: { ...s, kind: "dated" as const, required: true, floor: "2026-06-01" }, intervals: [{ from: "2026-06-01", to: "2026-12-02" }] })), returnPriceIntervals: [] };
}

test("November requires contiguous source proofs, not merely nonempty rows or a ready header", () => {
  const baseline = ready();
  requireMonthReadiness(baseline);
  for (const index of [0, 1, 2]) {
    const gap = ready();
    gap.coverageSources[index]!.intervals = [{ from: "2026-06-01", to: "2026-11-20" }, { from: "2026-11-21", to: "2026-12-02" }];
    assert.throws(() => requireMonthReadiness(gap), { statusCode: 503 });
    const wrongEntity = ready(); wrongEntity.coverageSources[index]!.source.entity = "Unrelated";
    assert.throws(() => requireMonthReadiness(wrongEntity), { statusCode: 503 });
  }
});

test("missing retained goods parts cannot certify absent movements as zero", () => {
  for (const index of [0, 1, 2]) {
    const state = ready(); state.coverageSources[index]!.source.tables.pop();
    assert.throws(() => requireMonthReadiness(state), { statusCode: 503 });
  }
});

test("uncertified December closing snapshot and unfinished reload fail closed", () => {
  const early = ready(); early.sources.at(-1)!.verifiedThrough = "2026-11-30";
  assert.throws(() => requireMonthReadiness(early), { statusCode: 503 });
  const missing = ready(); missing.sources.at(-1)!.status = "partial";
  assert.throws(() => requireMonthReadiness(missing), { statusCode: 503 });
  const reloading = ready(); reloading.status = "reloading";
  assert.throws(() => requireMonthReadiness(reloading), { statusCode: 503 });
});
