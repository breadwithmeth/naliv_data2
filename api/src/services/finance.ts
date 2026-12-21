// Read-only view of the `fin` schema loaded from 1C Accounting by
// naliv_data1/fin_buh_sync.py. Nothing here writes, and nothing falls back to
// retail data: an absent schema, month or snapshot is reported as unavailable,
// never as zero.
//
// Dates: `fin` stores 1C local time without a zone, and `snap_date` is the START
// of that day (1C `Balance` at 00:00:00). A snapshot dated D is therefore the state
// at the end of D-1, i.e. at the exclusive end of a report window ending on D.

import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

export type FinanceRange = { from?: Date; to?: Date };

type Flow = "operating" | "investing" | "financing" | "internal" | "unclassified";
const FLOWS: Flow[] = ["operating", "investing", "financing", "internal", "unclassified"];

// Every month needs exactly these results from the worker before it is shown as verified:
// R1 (count) and R2 (sum) for each of the five document kinds, R3 (lines vs header) for the four with lines.
const DOC_KINDS = ["payment_out", "payment_in", "cash_in", "cash_out", "supplier_receipt"] as const;
const LINE_KINDS = ["payment_out", "payment_in", "cash_in", "cash_out"] as const;
export const EXPECTED_CHECKS: string[] = [
  ...DOC_KINDS.flatMap((kind) => [`R1_count:${kind}`, `R2_sum:${kind}`]),
  ...LINE_KINDS.map((kind) => `R3_lines:${kind}`)
];

const CASH_ACCOUNT = "1010";
const BANK_ACCOUNT = "1030";

function fin(table: string) {
  return Prisma.raw(`"${config.FIN_SCHEMA}"."${table}"`);
}

function day(value: Date) {
  return value.toISOString().slice(0, 10);
}

export function monthsBetween(from: Date, to: Date): string[] {
  const months: string[] = [];
  let year = from.getUTCFullYear();
  let month = from.getUTCMonth();
  const last = new Date(to.getTime() - 1);
  const endYear = last.getUTCFullYear();
  const endMonth = last.getUTCMonth();
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month + 1).padStart(2, "0")}`);
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
  }
  return months;
}

async function schemaReady() {
  const rows = await prisma.$queryRaw<Array<{ ready: boolean }>>`
    select (to_regclass(${`${config.FIN_SCHEMA}.sync_run`}) is not null
        and to_regclass(${`${config.FIN_SCHEMA}.cash_movement_v`}) is not null) as ready
  `;
  return rows[0]?.ready === true;
}

const UNAVAILABLE_SCHEMA = "Данные 1С Бухгалтерии ещё не загружены: схема fin не создана.";

export type PeriodStatus = {
  period: string;
  status: "verified" | "failed" | "missing";
  failedChecks: string[];
  missingChecks: string[];
};

export async function getPeriodStatuses(months: string[]): Promise<PeriodStatus[]> {
  if (months.length === 0) return [];
  const rows = await prisma.$queryRaw<Array<{ period: string; check_id: string; status: string }>>`
    select period, check_id, status from (
      select distinct on (period, check_id) period, check_id, status
      from ${fin("reconcile_result")}
      where period = any(${months}::text[])
      order by period, check_id, result_id desc
    ) latest
  `;
  return months.map((period) => {
    const mine = new Map(rows.filter((row) => row.period === period).map((row) => [row.check_id, row.status]));
    const failedChecks = [...mine].filter(([, status]) => status !== "ok" && status !== "explained").map(([id]) => id);
    const missingChecks = EXPECTED_CHECKS.filter((id) => !mine.has(id));
    const status = mine.size === 0 ? "missing" : failedChecks.length > 0 || missingChecks.length > 0 ? "failed" : "verified";
    return { period, status, failedChecks, missingChecks: mine.size === 0 ? [] : missingChecks };
  });
}

async function openFlags() {
  const rows = await prisma.$queryRaw<Array<{ flag: string; scope: string; since: Date; status: string; note: string | null }>>`
    select flag, scope, since, status, note from ${fin("data_quality_flag")} order by since
  `;
  return rows.map((row) => ({ flag: row.flag, scope: row.scope, since: row.since.toISOString(), status: row.status, note: row.note }));
}

// ---------------------------------------------------------------- money (handbook 3.1, cash and bank part)

export async function getFinanceMoney(params: { to?: Date }) {
  if (!(await schemaReady())) return { available: false as const, reason: UNAVAILABLE_SCHEMA };
  const asOf = day(params.to ?? new Date());
  const snapshot = await prisma.$queryRaw<Array<{ snap_date: Date | null }>>`
    select max(b.snap_date) as snap_date
    from ${fin("ledger_balance_daily")} b
    join ${fin("account")} a on a.account_key = b.account_key
    where a.code in (${CASH_ACCOUNT}, ${BANK_ACCOUNT}) and b.snap_date <= ${asOf}::date
  `;
  const snapDate = snapshot[0]?.snap_date ?? null;
  if (!snapDate) {
    return { available: true as const, asOf, snapshotDate: null, organizations: [], summary: null, period: null, flags: await openFlags() };
  }
  const rows = await prisma.$queryRaw<Array<{ org_key: string; org_name: string; cash: number | null; bank: number | null }>>`
    select o.org_key::text as org_key, o.name as org_name,
      sum(b.balance) filter (where a.code = ${CASH_ACCOUNT})::float8 as cash,
      sum(b.balance) filter (where a.code = ${BANK_ACCOUNT})::float8 as bank
    from ${fin("ledger_balance_daily")} b
    join ${fin("account")} a on a.account_key = b.account_key
    join ${fin("organization")} o on o.org_key = b.org_key
    where b.snap_date = ${day(snapDate)}::date and a.code in (${CASH_ACCOUNT}, ${BANK_ACCOUNT})
    group by o.org_key, o.name
    order by o.name
  `;
  const organizations = rows.map((row) => {
    const cash = row.cash ?? 0;
    const bank = row.bank ?? 0;
    return { orgKey: row.org_key, orgName: row.org_name, cash, bank, total: cash + bank, cashNegative: cash < 0, bankNegative: bank < 0 };
  });
  const sum = (key: "cash" | "bank" | "total") => organizations.reduce((total, row) => total + row[key], 0);
  // The snapshot closes the previous day, so it belongs to the month that day is in.
  const closed = new Date(snapDate.getTime() - 24 * 3600 * 1000);
  const [period] = await getPeriodStatuses(monthsBetween(closed, new Date(closed.getTime() + 1)));
  return {
    available: true as const,
    asOf,
    snapshotDate: day(snapDate),
    organizations,
    summary: { cash: sum("cash"), bank: sum("bank"), total: sum("total") },
    period: period ?? null,
    flags: await openFlags()
  };
}

// ---------------------------------------------------------------- cash flow (handbook 4.1-4.4)

type FlowRow = { flow: string; direction: string; lines: number; amount: number };

function emptyFlows() {
  return Object.fromEntries(FLOWS.map((flow) => [flow, { inflow: 0, outflow: 0, net: 0, lines: 0 }])) as Record<
    Flow,
    { inflow: number; outflow: number; net: number; lines: number }
  >;
}

function foldFlows(rows: FlowRow[]) {
  const flows = emptyFlows();
  for (const row of rows) {
    const bucket = flows[row.flow as Flow];
    if (!bucket) continue;
    if (row.direction === "in") bucket.inflow += Number(row.amount);
    else bucket.outflow += Number(row.amount);
    bucket.lines += Number(row.lines);
  }
  for (const flow of FLOWS) flows[flow].net = flows[flow].inflow - flows[flow].outflow;
  return flows;
}

export async function getFinanceCashFlow(params: FinanceRange) {
  if (!(await schemaReady())) return { available: false as const, reason: UNAVAILABLE_SCHEMA };
  const from = params.from ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const to = params.to ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1));
  const [fromDay, toDay] = [day(from), day(to)];
  const months = monthsBetween(from, to);
  // Only months whose reconciliation is complete and clean feed the figures: a half-loaded or
  // unchecked month would otherwise look like a small, plausible number.
  const periods = await getPeriodStatuses(months);
  const verified = periods.filter((item) => item.status === "verified").map((item) => item.period);
  const verifiedMonths = Prisma.sql`to_char(doc_date, 'YYYY-MM') = any(${verified}::text[])`;

  const movements = fin("cash_movement_v");
  const total = await prisma.$queryRaw<FlowRow[]>`
    select coalesce(flow, 'unclassified') as flow, direction, count(*)::int as lines, sum(amount)::float8 as amount
    from ${movements}
    where doc_date >= ${fromDay}::timestamp and doc_date < ${toDay}::timestamp and ${verifiedMonths}
    group by 1, 2
  `;
  const byOrganization = await prisma.$queryRaw<Array<FlowRow & { org_key: string; org_name: string }>>`
    select o.org_key::text as org_key, o.name as org_name, coalesce(m.flow, 'unclassified') as flow, m.direction,
      count(*)::int as lines, sum(m.amount)::float8 as amount
    from ${movements} m
    join ${fin("organization")} o on o.org_key = m.org_key
    where m.doc_date >= ${fromDay}::timestamp and m.doc_date < ${toDay}::timestamp
      and to_char(m.doc_date, 'YYYY-MM') = any(${verified}::text[])
    group by 1, 2, 3, 4
    order by 2
  `;
  const coverage = await prisma.$queryRaw<Array<{ with_article: number; all_lines: number }>>`
    select count(*) filter (where article_key is not null)::int as with_article, count(*)::int as all_lines
    from ${movements}
    where doc_date >= ${fromDay}::timestamp and doc_date < ${toDay}::timestamp and not from_header and ${verifiedMonths}
  `;
  const articles = await prisma.$queryRaw<
    Array<{ article_key: string | null; article_name: string | null; flow: string; inflow: number; outflow: number; lines: number }>
  >`
    select m.article_key::text as article_key, a.name as article_name, coalesce(m.flow, 'unclassified') as flow,
      coalesce(sum(m.amount) filter (where m.direction = 'in'), 0)::float8 as inflow,
      coalesce(sum(m.amount) filter (where m.direction = 'out'), 0)::float8 as outflow,
      count(*)::int as lines
    from ${movements} m
    left join ${fin("cash_article")} a on a.article_key = m.article_key
    where m.doc_date >= ${fromDay}::timestamp and m.doc_date < ${toDay}::timestamp
      and to_char(m.doc_date, 'YYYY-MM') = any(${verified}::text[])
    group by m.article_key, a.name, coalesce(m.flow, 'unclassified')
    order by sum(m.amount) desc
    limit 60
  `;
  const rules = await prisma.$queryRaw<Array<{ approved: number; automatic: number }>>`
    select count(*) filter (where approved)::int as approved, count(*) filter (where not approved)::int as automatic
    from ${fin("flow_rule")}
  `;

  const flows = foldFlows(total);
  const external = (["operating", "investing", "financing"] as const).reduce(
    (sum, flow) => sum + flows[flow].inflow + flows[flow].outflow,
    0
  );
  const turnoverUnclassified = flows.unclassified.inflow + flows.unclassified.outflow;
  return {
    available: true as const,
    from: fromDay,
    to: toDay,
    flows,
    classifiedCoveragePct: external + turnoverUnclassified === 0 ? null : (external / (external + turnoverUnclassified)) * 100,
    categorizedPct: coverage[0]?.all_lines ? (coverage[0].with_article / coverage[0].all_lines) * 100 : null,
    lineCount: coverage[0]?.all_lines ?? 0,
    organizations: [...new Set(byOrganization.map((row) => row.org_key))].map((orgKey) => {
      const mine = byOrganization.filter((row) => row.org_key === orgKey);
      return { orgKey, orgName: mine[0].org_name, flows: foldFlows(mine) };
    }),
    articles: articles.map((row) => ({
      articleKey: row.article_key,
      articleName: row.article_name,
      flow: row.flow as Flow,
      inflow: Number(row.inflow),
      outflow: Number(row.outflow),
      net: Number(row.inflow) - Number(row.outflow),
      lines: Number(row.lines)
    })),
    markup: { approvedRules: rules[0]?.approved ?? 0, automaticRules: rules[0]?.automatic ?? 0 },
    coverage: {
      months,
      verified,
      periods
    },
    reconciliation:
      verified.length === months.length
        ? await getMoneyReconciliation(fromDay, toDay)
        : { ...UNAVAILABLE_RECONCILIATION, reason: "Не все месяцы периода подтверждены сверкой: сравнение денег на начало и конец неполно." }
  };
}

// Handbook 4.4: money at the start + external flows = money at the end. Cash (1010) and bank (1030)
// are compared with the external cash/bank documents of the period. Internal transfers are NOT
// netted here: part of them goes to accounts outside 1010/1030 (deposits, ...) whose other side is
// not loaded, so `internalNet` (internal in - internal out) is reported separately and the
// difference stays visible instead of being hidden by a made-up balance.
const UNAVAILABLE_RECONCILIATION = {
  status: "unavailable" as const,
  reason: null as string | null,
  opening: null as number | null,
  closing: null as number | null,
  delta: null as number | null,
  documentNet: null as number | null,
  internalNet: null as number | null,
  difference: null as number | null,
  organizations: [] as Array<{
    orgKey: string; orgName: string; opening: number; closing: number; delta: number; documentNet: number;
    internalNet: number; difference: number;
  }>
};

async function getMoneyReconciliation(fromDay: string, toDay: string) {
  const rows = await prisma.$queryRaw<Array<{ snap_date: Date; org_key: string; org_name: string; money: number }>>`
    select b.snap_date, o.org_key::text as org_key, o.name as org_name, sum(b.balance)::float8 as money
    from ${fin("ledger_balance_daily")} b
    join ${fin("account")} a on a.account_key = b.account_key
    join ${fin("organization")} o on o.org_key = b.org_key
    where a.code in (${CASH_ACCOUNT}, ${BANK_ACCOUNT}) and b.snap_date in (${fromDay}::date, ${toDay}::date)
    group by b.snap_date, o.org_key, o.name
  `;
  const opening = rows.filter((row) => day(row.snap_date) === fromDay);
  const closing = rows.filter((row) => day(row.snap_date) === toDay);
  if (opening.length === 0 || closing.length === 0) {
    return {
      ...UNAVAILABLE_RECONCILIATION,
      reason:
        opening.length === 0 && closing.length === 0
          ? "Нет снимков остатков на начало и на конец периода."
          : opening.length === 0
            ? "Нет снимка остатков на начало периода."
            : "Нет снимка остатков на конец периода."
    };
  }
  const moved = await prisma.$queryRaw<Array<{ org_key: string; net: number; internal_net: number }>>`
    select org_key::text as org_key,
      (coalesce(sum(amount) filter (where direction = 'in' and not is_internal), 0)
        - coalesce(sum(amount) filter (where direction = 'out' and not is_internal), 0))::float8 as net,
      (coalesce(sum(amount) filter (where direction = 'in' and is_internal), 0)
        - coalesce(sum(amount) filter (where direction = 'out' and is_internal), 0))::float8 as internal_net
    from ${fin("cash_movement_v")}
    where doc_date >= ${fromDay}::timestamp and doc_date < ${toDay}::timestamp
    group by org_key
  `;
  const keys = new Map<string, string>([...opening, ...closing].map((row) => [row.org_key, row.org_name]));
  const organizations = [...keys].map(([orgKey, orgName]) => {
    const open = opening.find((row) => row.org_key === orgKey)?.money ?? 0;
    const close = closing.find((row) => row.org_key === orgKey)?.money ?? 0;
    const documentNet = moved.find((row) => row.org_key === orgKey)?.net ?? 0;
    const internalNet = moved.find((row) => row.org_key === orgKey)?.internal_net ?? 0;
    return {
      orgKey, orgName, opening: open, closing: close, delta: close - open, documentNet, internalNet,
      difference: close - open - documentNet
    };
  });
  const sum = (key: "opening" | "closing" | "delta" | "documentNet" | "internalNet" | "difference") =>
    organizations.reduce((total, row) => total + row[key], 0);
  const difference = sum("difference");
  return {
    status: Math.abs(difference) < 1 ? ("ok" as const) : ("mismatch" as const),
    reason: null,
    opening: sum("opening"),
    closing: sum("closing"),
    delta: sum("delta"),
    documentNet: sum("documentNet"),
    internalNet: sum("internalNet"),
    difference,
    organizations
  };
}

// ---------------------------------------------------------------- reconciliation screen

export async function getFinanceReconciliation() {
  if (!(await schemaReady())) return { available: false as const, reason: UNAVAILABLE_SCHEMA };
  const checks = await prisma.$queryRaw<
    Array<{
      period: string; check_id: string; status: string; value_1c: number | null; value_pg: number | null;
      diff: number | null; note: string | null; checked_at: Date
    }>
  >`
    select period, check_id, status, value_1c::float8 as value_1c, value_pg::float8 as value_pg, diff::float8 as diff,
      note, checked_at
    from (
      select distinct on (period, check_id) *
      from ${fin("reconcile_result")}
      order by period, check_id, result_id desc
    ) latest
    where period ~ '^[0-9]{4}-[0-9]{2}$'
    order by period desc, check_id
  `;
  const runs = await prisma.$queryRaw<
    Array<{
      run_id: number; mode: string; status: string; started: Date; finished: Date | null; requests: number;
      bytes: number; seconds: number | null; note: string | null
    }>
  >`
    select run_id, mode, status, started, finished, requests, bytes::float8 as bytes, seconds::float8 as seconds, note
    from ${fin("sync_run")}
    order by run_id desc
    limit 15
  `;
  const periods = [...new Set(checks.map((row) => row.period))];
  const statuses = await getPeriodStatuses(periods);
  return {
    available: true as const,
    periods: statuses.map((status) => ({
      ...status,
      checks: checks
        .filter((row) => row.period === status.period)
        .map((row) => ({
          checkId: row.check_id,
          status: row.status,
          value1c: row.value_1c === null ? null : Number(row.value_1c),
          valuePg: row.value_pg === null ? null : Number(row.value_pg),
          diff: row.diff === null ? null : Number(row.diff),
          note: row.note,
          checkedAt: row.checked_at.toISOString()
        }))
    })),
    runs: runs.map((row) => ({
      runId: Number(row.run_id),
      mode: row.mode,
      status: row.status,
      startedAt: row.started.toISOString(),
      finishedAt: row.finished ? row.finished.toISOString() : null,
      requests: Number(row.requests),
      bytes: Number(row.bytes),
      seconds: row.seconds === null ? null : Number(row.seconds),
      note: row.note
    })),
    flags: await openFlags()
  };
}
