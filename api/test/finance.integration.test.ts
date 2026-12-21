import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Opt-in: needs ANALYTICS_TEST_DATABASE_URL pointing at an EMPTY throwaway database.
// The test creates its own schema `fin` from naliv_data1/fin_schema.sql, refuses to run if
// `fin` already exists, and drops it afterwards. Fixtures are synthetic.
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const CASH = "aaaaaaaa-0000-0000-0000-000000000001";
const BANK = "aaaaaaaa-0000-0000-0000-000000000002";
const ART_OP = "bbbbbbbb-0000-0000-0000-000000000001";
const ART_INV = "bbbbbbbb-0000-0000-0000-000000000002";
const ART_INT = "bbbbbbbb-0000-0000-0000-000000000003";

function statements(sql: string) {
  const code = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return code.split(/;\s*\n/).map((part) => part.trim()).filter(Boolean);
}

let docNumber = 0;
const key = () => `dddddddd-0000-0000-0000-${String(++docNumber).padStart(12, "0")}`;

test("finance views report flows, snapshots and reconciliation without inventing data", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  process.env.DATABASE_URL = process.env.ANALYTICS_TEST_DATABASE_URL;
  process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
  process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
  process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
  process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
  process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";

  const { prisma } = await import("../src/prisma.js");
  const { config } = await import("../src/config.js");
  const { getFinanceCashFlow, getFinanceMoney, getFinanceReconciliation, EXPECTED_CHECKS, monthsBetween } =
    await import("../src/services/finance.js");

  const absent = await prisma.$queryRawUnsafe<Array<{ ok: boolean }>>("select to_regnamespace('fin') is null as ok");
  assert.equal(absent[0].ok, true, "schema fin already exists; the test never touches existing data");
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql);

  try {
    // schema absent: everything is "unavailable", nothing throws
    config.FIN_SCHEMA = "fin";
    assert.deepEqual(await getFinanceMoney({ to: new Date("2026-11-01") }), {
      available: false,
      reason: "Данные 1С Бухгалтерии ещё не загружены: схема fin не создана."
    });

    for (const statement of statements(readFileSync(new URL("../../../naliv_data1/fin_schema.sql", import.meta.url), "utf8"))) {
      await exec(statement);
    }
    await exec(`insert into fin.organization (org_key, name) values ('${ORG_A}', 'ИП A'), ('${ORG_B}', 'ИП B')`);
    await exec(`insert into fin.account (account_key, code, name) values ('${CASH}', '1010', 'Касса'), ('${BANK}', '1030', 'Банк')`);
    await exec(`insert into fin.cash_article (article_key, name, activity) values
      ('${ART_OP}', 'Аренда', 'operating'), ('${ART_INV}', 'Основные средства', 'investing'), ('${ART_INT}', 'Сдача в банк', 'operating')`);
    await exec(`insert into fin.flow_rule (rule_kind, value, flow, source) values
      ('operation_kind', 'ПереводНаДругойСчет', 'internal', 'rule'),
      ('article', '${ART_OP}', 'operating', 'from_1c_activity'),
      ('article', '${ART_INV}', 'investing', 'from_1c_activity'),
      ('article', '${ART_INT}', 'internal', 'rule')`);

    const doc = async (table: string, amount: number, article: string | null, kind = "ОплатаПоставщику", day = "2026-10-10") => {
      const docKey = key();
      await exec(`insert into fin.${table} (doc_key, doc_date, posted, deletion_mark, org_key, amount, operation_kind)
        values ('${docKey}', '${day} 12:00', true, false, '${ORG_A}', ${amount}, '${kind}')`);
      await exec(`insert into fin.${table}_line (doc_key, line_no, article_key, amount)
        values ('${docKey}', 1, ${article ? `'${article}'` : "null"}, ${amount})`);
    };
    await doc("cash_in", 50, ART_OP);
    await doc("cash_in", 10, null); // no article: unclassified
    await doc("cash_out", 20, ART_OP);
    await doc("payment_in", 200, ART_OP);
    await doc("payment_in", 40, ART_INT); // own transfer, incoming side (article rule)
    await doc("payment_out", 80, ART_OP);
    await doc("payment_out", 50, ART_INV);
    await doc("payment_out", 40, null, "ПереводНаДругойСчет"); // own transfer, outgoing side (kind rule)
    await doc("payment_out", 999, ART_OP, "ОплатаПоставщику", "2026-11-15"); // outside the window

    await exec(`insert into fin.ledger_balance_daily (snap_date, account_key, org_key, division_key, balance_dr, balance_cr) values
      ('2026-10-01', '${CASH}', '${ORG_A}', '${"00000000-0000-0000-0000-000000000000"}', 100, 0),
      ('2026-10-01', '${BANK}', '${ORG_A}', '${"00000000-0000-0000-0000-000000000000"}', 1000, 0),
      ('2026-11-01', '${CASH}', '${ORG_A}', '${"00000000-0000-0000-0000-000000000000"}', 140, 0),
      ('2026-11-01', '${BANK}', '${ORG_A}', '${"00000000-0000-0000-0000-000000000000"}', 1070, 0),
      ('2026-11-01', '${CASH}', '${ORG_B}', '${"00000000-0000-0000-0000-000000000000"}', 0, 56)`);
    for (const check of EXPECTED_CHECKS) {
      await exec(`insert into fin.reconcile_result (check_id, period, status) values
        ('${check}', '2026-10', '${check === "R3_lines:payment_out" ? "explained" : "ok"}')`);
    }
    await exec(`insert into fin.reconcile_result (check_id, period, status) values ('R1_count:payment_out', '2026-11-19', 'ok')`);
    await exec(`insert into fin.data_quality_flag (flag, scope, note) values ('negative_cash', 'ИП B', 'аномалия')`);
    await exec(`insert into fin.sync_run (mode, status, requests, bytes, seconds) values ('backfill', 'success', 88, 1000, 3.5)`);

    // ---- money: latest snapshot not after the end of the window; negative cash is shown, not hidden
    const money = (await getFinanceMoney({ to: new Date("2026-11-01") })) as Extract<
      Awaited<ReturnType<typeof getFinanceMoney>>, { available: true }
    >;
    assert.equal(money.snapshotDate, "2026-11-01");
    assert.deepEqual(money.summary, { cash: 84, bank: 1070, total: 1154 });
    const orgB = money.organizations.find((row) => row.orgName === "ИП B");
    assert.equal(orgB?.cash, -56);
    assert.equal(orgB?.cashNegative, true);
    assert.equal(money.period?.status, "verified");
    assert.equal(money.flags[0].flag, "negative_cash");
    const early = (await getFinanceMoney({ to: new Date("2026-09-15") })) as typeof money;
    assert.equal(early.snapshotDate, null);
    assert.equal(early.summary, null); // no snapshot: nothing is invented
    const mid = (await getFinanceMoney({ to: new Date("2026-10-20") })) as typeof money;
    assert.equal(mid.snapshotDate, "2026-10-01"); // latest not after the date, not the future one

    // ---- cash flow: October only, own transfers kept out of the three flows, unknown stays unclassified
    const flow = (await getFinanceCashFlow({ from: new Date("2026-10-01"), to: new Date("2026-11-01") })) as Extract<
      Awaited<ReturnType<typeof getFinanceCashFlow>>, { available: true }
    >;
    assert.deepEqual(
      { in: flow.flows.operating.inflow, out: flow.flows.operating.outflow, net: flow.flows.operating.net },
      { in: 250, out: 100, net: 150 }
    );
    assert.deepEqual({ out: flow.flows.investing.outflow, net: flow.flows.investing.net }, { out: 50, net: -50 });
    assert.deepEqual({ in: flow.flows.internal.inflow, out: flow.flows.internal.outflow }, { in: 40, out: 40 });
    assert.deepEqual({ in: flow.flows.unclassified.inflow, out: flow.flows.unclassified.outflow }, { in: 10, out: 0 });
    assert.equal(Math.round((flow.classifiedCoveragePct ?? 0) * 100) / 100, 97.56);
    assert.equal(flow.categorizedPct, 75);
    assert.equal(flow.markup.automaticRules, 4);
    assert.equal(flow.markup.approvedRules, 0);
    assert.equal(flow.articles.find((row) => row.articleName === "Аренда")?.net, 150);
    assert.deepEqual(flow.coverage.verified, ["2026-10"]);

    // ---- reconciliation 4.4: opening + documents = closing on the same documents, internal on both sides
    assert.equal(flow.reconciliation.status, "mismatch"); // ORG_B has a closing snapshot but no opening
    const recon = flow.reconciliation;
    assert.equal(recon.opening, 1100);
    assert.equal(recon.delta, 54);
    assert.equal(recon.documentNet, 110);
    assert.equal(recon.internalNet, 0);
    const orgAOnly = recon.organizations.find((row) => row.orgName === "ИП A");
    assert.equal(orgAOnly?.difference, 0);
    assert.equal(recon.organizations.find((row) => row.orgName === "ИП B")?.difference, -56);

    // a window with no snapshot at its start is unavailable, not a made-up zero difference
    const noOpening = (await getFinanceCashFlow({ from: new Date("2026-09-01"), to: new Date("2026-10-01") })) as typeof flow;
    assert.equal(noOpening.reconciliation.status, "unavailable");
    assert.equal(noOpening.flows.operating.inflow, 0); // nothing verified: the web shows "no data", not these zeros
    assert.deepEqual(noOpening.coverage.verified, []);
    assert.deepEqual(noOpening.coverage.periods.map((row) => row.status), ["missing"]);
    const mixed = (await getFinanceCashFlow({ from: new Date("2026-09-01"), to: new Date("2026-11-01") })) as typeof flow;
    assert.deepEqual(mixed.coverage.periods.map((row) => [row.period, row.status]), [["2026-09", "missing"], ["2026-10", "verified"]]);

    // a month without a clean reconciliation never leaks into the figures (the 999 of 15 Nov is not counted)
    const withUnverified = (await getFinanceCashFlow({ from: new Date("2026-10-01"), to: new Date("2026-12-01") })) as typeof flow;
    assert.deepEqual(withUnverified.coverage.verified, ["2026-10"]);
    assert.deepEqual(withUnverified.coverage.periods.map((row) => row.status), ["verified", "missing"]);
    assert.equal(withUnverified.flows.operating.outflow, 100);
    assert.equal(withUnverified.reconciliation.status, "unavailable");
    assert.match(withUnverified.reconciliation.reason ?? "", /Не все месяцы/);

    // ---- reconciliation screen: latest result per check, day-labelled pilot rows excluded, runs listed
    const screen = (await getFinanceReconciliation()) as Extract<Awaited<ReturnType<typeof getFinanceReconciliation>>, { available: true }>;
    assert.deepEqual(screen.periods.map((row) => row.period), ["2026-10"]);
    assert.equal(screen.periods[0].checks.length, EXPECTED_CHECKS.length);
    assert.equal(screen.runs[0].requests, 88);

    // an incomplete month is "failed", not verified
    await exec(`delete from fin.reconcile_result where period = '2026-10' and check_id = 'R2_sum:cash_out'`);
    const broken = (await getFinanceCashFlow({ from: new Date("2026-10-01"), to: new Date("2026-11-01") })) as typeof flow;
    assert.equal(broken.coverage.periods[0].status, "failed");
    assert.deepEqual(broken.coverage.periods[0].missingChecks, ["R2_sum:cash_out"]);

    assert.deepEqual(monthsBetween(new Date("2026-10-01"), new Date("2026-11-01")), ["2026-10"]);
    assert.deepEqual(monthsBetween(new Date("2026-12-15"), new Date("2027-02-01")), ["2026-12", "2027-01"]);
  } finally {
    await exec("drop schema if exists fin cascade");
    await prisma.$disconnect();
  }
});
