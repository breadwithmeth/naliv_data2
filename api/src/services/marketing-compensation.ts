import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../config.js";
import { ReportUnavailableError } from "../lib/http.js";
import { prisma } from "../prisma.js";
import type { CompensationActivity, CompensationActivityOption, CompensationBranch, CompensationIssue, CompensationRow, CompensationTotals, MarketingCompensationReport, MarketingCompensationRequest } from "./marketing-compensation-types.js";
import { getReloadReadiness, readReloadReadiness, type ReloadReadinessState } from "./reload-readiness.js";
import { projectCompensationReport } from "./marketing-compensation-presentation.js";
import { parseCompensationTitlePercentage } from "./marketing-compensation-percentage.js";
import { loadReceiptPrices, purchasePriceCte, PURCHASE_PRICE_SOURCES, type ReceiptPriceSnapshot } from "./marketing-compensation-purchase-price.js";
import { getCertifiedRetailCoverage, RETAIL_REPORT_TABLES } from "./retail-report-coverage.js";

const ZERO = "00000000-0000-0000-0000-000000000000";
const DAY = 86_400_000;
const hasPercent = /[%％]/u;
const bonusMechanic = /(?<![\p{L}\p{N}_])(?<!\d[.,])(?:[1-9]\d*\s*)?[+＋]\s*[1-9]\d*(?![\p{L}\p{N}_]|[.,]\d)/u;
const nonCompensationPrograms = [
  "Накопительная система Бонусные Баллы", "Оптовые цены Темиртау Мира 104", "Бонусные баллы"
];
const names = {
  activities: "document_marketingovaya_aktsiya",
  rules: "document_marketingovaya_aktsiya_skidki_natsenki",
  activityStores: "document_marketingovaya_aktsiya_magaziny",
  discounts: "catalog_skidki_natsenki",
  segments: "catalog_segmenty_nomenklatury",
  membership: "information_register_nomenklatura_segmenta",
  stores: "catalog_magaziny",
  items: "catalog_nomenklatura",
  ...RETAIL_REPORT_TABLES
} as const;
function table(name: string) {
  return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`);
}
const dateField = z.coerce.date().refine(d => d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0, "Укажите календарную дату");
export const compensationPeriodSchema = z.object({ from: dateField, to: dateField })
  .refine(q => q.from < q.to, "Конец периода должен быть позже начала")
  .refine(q => q.to.getTime() - q.from.getTime() <= 366 * DAY, "Период не должен превышать 366 дней");
export const compensationQuerySchema = compensationPeriodSchema.and(z.object({
  activityKey: z.string().trim().min(1).max(100).optional(),
  calculationMode: z.enum(["purchase-title", "retail-rule"]).default("purchase-title"),
  includeIncomplete: z.preprocess(value => value === "true" ? true : value === "false" ? false : value, z.boolean().default(false))
}));
const calendarDay = z.string().date();
export const compensationWorkbookQuerySchema = compensationQuerySchema.and(z.union([
  z.object({ acceptedFrom: z.undefined(), acceptedToExclusive: z.undefined() }),
  z.object({ from: calendarDay, to: calendarDay, acceptedFrom: calendarDay, acceptedToExclusive: calendarDay })
    .refine(q => q.from <= q.acceptedFrom && q.acceptedFrom < q.acceptedToExclusive && q.acceptedToExclusive <= q.to,
      "Подтверждённые даты должны образовывать непустой интервал внутри запрошенного периода")
    .transform(({ acceptedFrom, acceptedToExclusive }) => ({ acceptedFrom, acceptedToExclusive }))
]));
type Period = { from: Date; to: Date };
type Params = Period & Omit<MarketingCompensationRequest, "from" | "to">;
type Readiness = Pick<ReloadReadinessState, "returnPriceIntervals" | "coverageSources" | "status"> & Partial<Pick<ReloadReadinessState, "binding" | "sources">>;
type Json = Record<string, unknown>;
const ref = (v: unknown): string | null => typeof v === "string" && v && v !== ZERO ? v : null;
const text = (v: unknown): string | null => typeof v === "string" && v.trim() ? v.trim() : null;
const issue = (code: string, message: string): CompensationIssue => ({ code, message });
const iso = (d: Date) => d.toISOString().slice(0, 10);
function boundary(v: unknown, end = false): number | null {
  if (typeof v !== "string" || v.slice(0, 10) <= "0001-01-01") return null;
  const n = Date.parse(`${v.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(n) ? n + (end ? DAY : 0) : null;
}
function decimal(v: unknown): Prisma.Decimal | null {
  if (v === null || v === undefined || v === "") return null;
  try { const d = new Prisma.Decimal(String(v)); return d.isFinite() ? d : null; } catch { return null; }
}
function parseCompensationPercentage(value: unknown): Prisma.Decimal | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+(?:[.,]\d+)?)\s*%/.exec(value.trimStart());
  if (!match) return null;
  const rate = decimal(match[1].replace(",", "."));
  return rate !== null && rate.gte(0) && rate.lte(100) ? rate : null;
}
const titlePercentageMessages = {
  missing_percentage: "В названии акции 1С нет корректного процента компенсации.",
  conflicting_percentage: "В названии акции 1С указаны разные проценты или диапазон."
} as const;
const money = (d: Prisma.Decimal) => d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
function totals(rows: Iterable<CompensationRow>, blocking = false): CompensationTotals {
  let incompleteRows = 0;
  let sum = new Prisma.Decimal(0);
  for (const row of rows) {
    if (row.compensation === null) incompleteRows++;
    else sum = sum.plus(row.compensation);
  }
  const knownCompensation = money(sum);
  return {
    compensation: blocking || incompleteRows > 0 ? null : knownCompensation,
    knownCompensation, incompleteRows
  };
}
function* financialRows(activities: Iterable<CompensationActivity>) {
  for (const a of activities) if (!a.salesOnly) for (const b of a.branches) yield* b.rows;
}
function addIssue(issues: CompensationIssue[], code: string, message: string) {
  if (!issues.some(i => i.code === code && i.message === message)) issues.push(issue(code, message));
}
async function availableSources(purchaseTitle = false) {
  const sources = purchaseTitle ? [...Object.values(names), ...Object.values(PURCHASE_PRICE_SOURCES)] : Object.values(names);
  const rows = await prisma.$queryRaw<Array<{ name: string; present: boolean }>>`
    select n as name, to_regclass(format('%I.%I', ${config.PGSCHEMA}, n)) is not null as present
    from unnest(${sources}::text[]) n
  `;
  return new Set(rows.filter(r => r.present).map(r => r.name));
}
async function activityOptions(params: Period, available: Set<string>, activityKey?: string): Promise<CompensationActivityOption[]> {
  if (!available.has(names.activities)) return [];
  return prisma.$queryRaw<CompensationActivityOption[]>`
    select ref_key as key, coalesce(nullif(naimenovanie_aktsii,''), number, ref_key) as name,
      number,
      case when data_nachala_deystviya::date > date '0001-01-01' then data_nachala_deystviya::date::text end as "startsOn",
      case when data_okonchaniya_deystviya::date > date '0001-01-01' then data_okonchaniya_deystviya::date::text end as "endsOn"
    from ${table(names.activities)}
    where posted is true and deletion_mark is not true
      and not (coalesce(btrim(naimenovanie_aktsii), '') = any(${nonCompensationPrograms}::text[]))
      ${activityKey ? Prisma.sql`and ref_key = ${activityKey}` : Prisma.empty}
      and (data_nachala_deystviya is null or data_nachala_deystviya < ${iso(params.to)}::timestamp)
      and (data_okonchaniya_deystviya is null or data_okonchaniya_deystviya::date <= date '0001-01-01' or data_okonchaniya_deystviya::date >= ${iso(params.from)}::date)
    order by naimenovanie_aktsii, ref_key
  `;
}
export async function getMarketingCompensationActivities(input: Params) {
  const params = compensationPeriodSchema.parse(input);
  return { activities: await activityOptions(params, await availableSources()) };
}
const CANDIDATE_BATCH_SIZE = 4096;
type Window = { from: string; to: string };
type RateWindow = Window & { discountPct: string | null; conflict: boolean };
type Schedule = RateWindow & { branchKeys: (string | null)[]; fallbackRate?: string | null };
type Candidate = RateWindow & {
  id: number; branchKey: string | null; itemKey: string; characteristicKey: string | null;
  salesOnly?: true;
  fallbackRates?: RateWindow[];
  branch: CompensationBranch;
};
type DiagnosticWindow = Window & { activityKey: string; segmentKey: string; branchKeys: (string | null)[] };
// Only SQL fragments owned by this module are identifiers; every scope value is bound.
function loadRows(name: string, columns: Prisma.Sql, predicate: Prisma.Sql) {
  return prisma.$queryRaw<Json[]>`select ${columns} from ${table(name)} where ${predicate}`;
}
function loadByKeys(name: string, columns: Prisma.Sql, key: Prisma.Sql, keys: Set<string | null>) {
  if (!keys.size) return Promise.resolve<Json[]>([]);
  const values: string[] = [];
  for (const value of keys) if (value !== null) values.push(value);
  // ref() groups the empty and zero 1C references with NULL. Keep that lookup semantics.
  if (keys.has(null)) values.push("", ZERO);
  return loadRows(name, columns, Prisma.sql`(${key} = any(${values}::text[]) ${keys.has(null) ? Prisma.sql`or ${key} is null` : Prisma.empty})`);
}
function keysOf(rows: Json[], column: string) {
  const keys = new Set<string | null>();
  for (const row of rows) keys.add(ref(row[column]));
  return keys;
}
function indexRows(rows: Json[]) {
  const index = new Map<string | null, Json>();
  for (const row of rows) index.set(ref(row.ref_key), row);
  return index;
}
async function loadComposition(activityKey: string) {
  const activityKeys = new Set([activityKey]);
  const key = Prisma.sql`ref_key`;
  const parent = Prisma.sql`coalesce(nullif(nullif(_parent_ref_key, ''), ${ZERO}), ref_key)`;
  const [activityRows, rules, activityStores] = await Promise.all([
    loadByKeys(names.activities, Prisma.sql`ref_key, naimenovanie_aktsii, dlya_vseh_magazinov`, key, activityKeys),
    loadByKeys(names.rules, Prisma.sql`${parent} as activity_key, skidka_natsenka_key, magazin_key,
      to_jsonb(data_nachala) as data_nachala, to_jsonb(data_okonchaniya) as data_okonchaniya`, parent, activityKeys),
    loadByKeys(names.activityStores, Prisma.sql`${parent} as activity_key, magazin_key`, parent, activityKeys)
  ]);
  const allStores = activityRows[0]?.dlya_vseh_magazinov === true && rules.some(r => !ref(r.magazin_key));
  const storeKeys = keysOf(activityStores, "magazin_key");
  for (const r of rules) storeKeys.add(ref(r.magazin_key));
  const [discounts, stores] = await Promise.all([
    loadByKeys(names.discounts, Prisma.sql`ref_key, description, segment_nomenklatury_predostavleniya_key, deletion_mark`, key, keysOf(rules, "skidka_natsenka_key")),
    allStores ? loadRows(names.stores, Prisma.sql`ref_key, description`, Prisma.sql`deletion_mark is not true`)
      : loadByKeys(names.stores, Prisma.sql`ref_key, description, deletion_mark`, key, storeKeys)
  ]);
  const segmentKeys = keysOf(discounts.filter(r => r.deletion_mark !== true), "segment_nomenklatury_predostavleniya_key");
  const segments = await loadByKeys(names.segments, Prisma.sql`ref_key, description, deletion_mark`, key, segmentKeys);
  const liveSegments = keysOf(segments.filter(r => r.deletion_mark !== true), "ref_key");
  liveSegments.delete(null); // Membership with no segment reference is never assigned to a rule.
  const membershipStats = liveSegments.size ? await prisma.$queryRaw<Array<{ segment_key: string; invalid_item: boolean }>>`
    select segment_key, bool_or(nomenklatura_key is null or nomenklatura_key in ('', ${ZERO})) as invalid_item
    from ${table(names.membership)} where segment_key = any(${[...liveSegments]}::text[]) group by segment_key
  ` : [];
  return {
    activity: activityRows[0], rules, activityStores,
    storeByKey: indexRows(stores.filter(r => r.deletion_mark !== true)), discountByKey: indexRows(discounts),
    segmentByKey: indexRows(segments), membershipStats: new Map(membershipStats.map(r => [r.segment_key, r.invalid_item]))
  };
}
/** Page whole item+characteristic keys, including every applicable segment before resolving a scope. */
async function* memberPages(segmentKeys: string[]) {
  type Member = { item: string; characteristic: string; segments: string[] };
  let last: Member | undefined;
  const characteristic = Prisma.sql`coalesce(nullif(harakteristika_key, ${ZERO}), '')`;
  while (segmentKeys.length) {
    const rows: Member[] = await prisma.$queryRaw`
      select nomenklatura_key as item, ${characteristic} as characteristic, array_agg(distinct segment_key) as segments
      from ${table(names.membership)} where segment_key = any(${segmentKeys}::text[]) and nomenklatura_key not in ('', ${ZERO})
        ${last ? Prisma.sql`and (nomenklatura_key, ${characteristic}) > (${last.item}, ${last.characteristic})` : Prisma.empty}
      group by 1, 2 order by 1, 2 limit ${CANDIDATE_BATCH_SIZE}
    `;
    yield rows;
    if (rows.length < CANDIDATE_BATCH_SIZE) return;
    last = rows[rows.length - 1];
  }
}

/** Equivalent duplicate rules never multiply movement quantities; contiguous equal-rate slices stay together. */
function* rateWindows(scope: RateWindow[]): Generator<RateWindow> {
  if (scope.length === 1) { yield scope[0]; return; }
  const boundaries = [...new Set(scope.flatMap(s => [s.from, s.to]))].sort();
  let pending: RateWindow | undefined;
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const from = boundaries[i], to = boundaries[i + 1];
    let first: RateWindow | undefined, conflict = false;
    for (const s of scope) if (s.from <= from && s.to >= to) {
      first ??= s;
      conflict ||= s.conflict || first.discountPct !== s.discountPct;
    }
    if (!first) continue;
    const discountPct = conflict ? null : first.discountPct;
    if (pending && pending.to === from && pending.discountPct === discountPct && pending.conflict === conflict) pending.to = to;
    else {
      if (pending) yield pending;
      pending = { from, to, discountPct, conflict };
    }
  }
  if (pending) yield pending;
}

async function queueCandidates(
  schedules: Map<string, Schedule[]>, activity: CompensationActivity, storeByKey: Map<string | null, Json>,
  batch: Candidate[], flush: () => Promise<void>
) {
  const branches = new Map<string | null, CompensationBranch>();
  for await (const page of memberPages([...schedules.keys()])) for (const member of page) {
    const byBranch = new Map<string | null, Schedule[]>();
    for (const segment of member.segments) for (const schedule of schedules.get(segment)!) {
      for (const branch of schedule.branchKeys) {
        const windows = byBranch.get(branch);
        if (windows) windows.push(schedule);
        else byBranch.set(branch, [schedule]);
      }
    }
    for (const [branchKey, windows] of byBranch) {
      const store = storeByKey.get(branchKey);
      let branch = branches.get(branchKey);
      if (!branch) {
        branch = { key: branchKey, name: text(store?.description) ?? (branchKey === null ? "Не определён филиал" : "Филиал без названия"), rows: [],
          hasSales: false, hasReturns: false, totals: totals([]), issues: [] };
        if (branchKey === null) branch.issues.push(issue("missing_branch", "Не определён филиал активности."));
        branches.set(branchKey, branch);
        activity.branches.push(branch);
      }
      // Keep purchase groups intact even when the retail rule changes mid-period.
      const fallbackRates = windows[0].fallbackRate === undefined ? undefined : [...rateWindows(windows.map(w => ({
        from: w.from, to: w.to, discountPct: w.fallbackRate ?? null, conflict: false
      })))];
      for (const { from, to, discountPct, conflict } of rateWindows(windows)) {
        batch.push({ id: batch.length, branchKey, itemKey: member.item, characteristicKey: member.characteristic || null,
          from, to, discountPct, conflict, branch, salesOnly: activity.salesOnly, fallbackRates });
        if (batch.length === CANDIDATE_BATCH_SIZE) await flush();
      }
    }
  }
}

/** One period-wide orphan check on compact rule windows, independent of batch boundaries, quantity and assigned store. */
// An explicitly assigned branch is valid by movement identity even if its display card is absent.
async function unassignedActivities(windows: DiagnosticWindow[], period: Window) {
  if (!windows.length) return new Set<string>();
  const rows = await prisma.$queryRaw<Array<{ key: string }>>`
    with orphan_reports as materialized (
      select r.ref_key, r.date, r.magazin_key as branch from ${table(names.reports)} r where r.posted is true and r.deletion_mark is not true
        and r.date >= ${period.from}::timestamp and r.date < ${period.to}::timestamp
        and not exists (select 1 from ${table(names.stores)} s where s.ref_key = r.magazin_key and s.deletion_mark is not true)
    ), orphan_movements as (
      select r.branch, r.date, l.nomenklatura_key as item, coalesce(nullif(l.harakteristika_key, ${ZERO}), '') as characteristic
      from orphan_reports r join ${table(names.sales)} l on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key
      union all
      select r.branch, r.date, l.nomenklatura_key, coalesce(nullif(l.harakteristika_key, ${ZERO}), '')
      from orphan_reports r join ${table(names.returns)} l on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key
    ), windows as (
      select distinct * from jsonb_to_recordset(${JSON.stringify(windows)}::jsonb)
        as w("activityKey" text, "segmentKey" text, "from" timestamp, "to" timestamp, "branchKeys" text[])
    )
    select distinct w."activityKey" as key from windows w join ${table(names.membership)} m on m.segment_key = w."segmentKey"
      join orphan_movements o on o.item = m.nomenklatura_key and o.characteristic = coalesce(nullif(m.harakteristika_key, ${ZERO}), '')
      and o.date >= w."from" and o.date < w."to" where m.nomenklatura_key not in ('', ${ZERO})
    group by w."activityKey", o.branch, o.date, o.item, o.characteristic
    having bool_or(o.branch = any(w."branchKeys")) is not true
  `;
  return new Set(rows.map(r => r.key));
}

/** A window needs a posted report, not an item movement. Reuse this compact branch/day calendar across all batches. */
async function reportDays(period: Window) {
  const rows = await prisma.$queryRaw<Array<{ branch: string; days: string[] }>>`
    select branch, array_agg(day order by day) as days from (
      select distinct magazin_key as branch, date::date::text as day from ${table(names.reports)}
      where posted is true and deletion_mark is not true and ref_key is not null and magazin_key is not null
        and date >= ${period.from}::timestamp and date < ${period.to}::timestamp
    ) calendar group by branch
  `;
  return new Map(rows.map(r => [r.branch, r.days]));
}

function hasReport(days: string[] | undefined, window: Window) {
  if (!days) return false;
  let low = 0, high = days.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (days[mid] < window.from) low = mid + 1;
    else high = mid;
  }
  return low < days.length && days[low] < window.to;
}

type CalculatedSource = {
  id: number; quantity: string | null; missing_quantity: boolean;
  price: string | null; has_sales: boolean; has_returns: boolean;
  unverified_return: boolean; missing_price: boolean;
  sold?: string | null; returned?: string | null; net_amount?: string | null;
  retail_fallback?: boolean | null; fallback_rate?: string | null; fallback_conflict?: boolean | null;
  fallback_from?: string | null; fallback_to?: string | null;
};
type BatchContext = {
  purchaseTitle: boolean; available: Set<string>; readiness: Readiness;
  daysByBranch: Map<string, string[]>; receiptPrices?: ReceiptPriceSnapshot;
};

function refuseUncertifiedWorkbook(): never {
  throw new ReportUnavailableError("Не удалось подтвердить данные за расчётный период. Обновите отчёт перед выгрузкой Excel.");
}

/** Segments come from the materialized 1C membership register, not guessed XML conditions. */
export async function getMarketingCompensationReport(
  input: Params & { acceptedPeriod?: Window },
  reloadReader: () => Promise<Readiness> = getReloadReadiness,
  receiptPrices?: ReceiptPriceSnapshot
): Promise<MarketingCompensationReport> {
  const params = compensationQuerySchema.parse(input);
  const purchaseTitle = params.calculationMode === "purchase-title";
  const readiness = await reloadReader();
  const accepted = input.acceptedPeriod;
  const scope = accepted ? { from: new Date(accepted.from), to: new Date(accepted.to) } : params;
  const certified = getCertifiedRetailCoverage(readiness, scope);
  if (accepted && certified.status !== "verified") refuseUncertifiedWorkbook();
  const available = certified.status === "unavailable" ? new Set<string>() : await availableSources(purchaseTitle);
  let coverage: MarketingCompensationReport["coverage"] = certified;
  if (!Object.values(RETAIL_REPORT_TABLES).every(name => available.has(name))) {
    if (accepted) refuseUncertifiedWorkbook();
    coverage = { ...certified, status: "unavailable", from: null, toExclusive: null };
  } else if (accepted && certified.status === "verified") {
    const requestedFrom = iso(params.from), requestedToExclusive = iso(params.to);
    coverage = { ...certified, requestedFrom, requestedToExclusive,
      status: requestedFrom === accepted.from && requestedToExclusive === accepted.to ? "verified" : "partial" };
  }
  const report: MarketingCompensationReport = {
    from: coverage.from ?? coverage.requestedFrom, to: coverage.toExclusive ?? coverage.requestedToExclusive,
    coverage, activityKey: params.activityKey ?? null, includeIncomplete: params.includeIncomplete,
    calculationMode: params.calculationMode,
    activities: [], totals: { compensation: null, knownCompensation: null, incompleteRows: 0 }, issues: []
  };
  if (coverage.status === "unavailable") {
    report.issues.push(issue("retail_coverage_unavailable", "В запрошенном периоде нет подтверждённых закрытых дней розничных продаж и возвратов."));
    return projectCompensationReport(report);
  }
  const effective = accepted ? scope : { from: new Date(coverage.from), to: new Date(coverage.toExclusive) };
  const finish = async () => {
    if (readiness.binding !== undefined) {
      // Bypass the short-lived metadata cache: a reload during the last batch must invalidate the result.
      const latest = await (reloadReader === getReloadReadiness ? readReloadReadiness() : reloadReader());
      if (latest.binding !== readiness.binding) throw Object.assign(new Error("Данные изменились во время расчёта. Обновите отчёт."), { statusCode: 503 });
    }
    return projectCompensationReport(report);
  };
  const required = [names.activities, names.rules, names.activityStores, names.discounts, names.segments, names.membership, names.stores];
  // An unavailable optional refresh does not invalidate the retained current membership snapshot.
  const retainedMembership = readiness.coverageSources.some(({ source }) =>
    source.kind === "membership" && !source.required && source.tables.includes(names.membership));
  const missing = required.filter(name => !available.has(name) || readiness.sources?.some(source =>
    source.table === name && source.status !== "verified" && source.status !== "empty"
    && !(name === names.membership && source.status === "unavailable" && retainedMembership)));
  if (accepted && missing.length) refuseUncertifiedWorkbook();
  for (const name of missing) {
    report.issues.push(issue("missing_source", `Источник 1С не загружен или не подтверждён: ${name}.`));
  }
  const options = await activityOptions(effective, available, params.activityKey);
  if (params.activityKey && !options.length) report.issues.push(issue("activity_not_found", "Активность не найдена в расчётном периоде."));
  if (missing.length) {
    report.activities = options.map(a => ({ ...a, from: report.from, to: report.to, branches: [], totals: totals([], true), issues: [issue("missing_source", "Расчёт недоступен: состав активности или сегмента не загружен.")] }));
    report.totals = totals([], true);
    return finish();
  }
  if (!options.length) {
    report.totals = totals([], report.issues.length > 0);
    return finish();
  }
  const orphanWindows: DiagnosticWindow[] = [];
  // Keep activity resolution separate, but share the expensive history scan across small scopes.
  // Pending candidates retain their output branch, not the activity's composition or membership pages.
  const batch: Candidate[] = [];
  let batchContext: BatchContext | undefined;
  const flush = async () => {
    batchContext ??= {
      readiness, purchaseTitle, available,
      daysByBranch: await reportDays(report)
    };
    if (purchaseTitle && !batchContext.receiptPrices && batch.some(c => !c.salesOnly)) {
      batchContext.receiptPrices = receiptPrices ?? await loadReceiptPrices(readiness.binding);
    }
    await appendBatch(batch, batchContext);
    batch.length = 0;
  };
  for (const option of options) {
    const { activity: raw, rules: activityRules, activityStores, storeByKey, discountByKey, segmentByKey, membershipStats } = await loadComposition(option.key);
    const allStoreKeys = [...storeByKey.keys()].filter((k): k is string => k !== null);
    const start = boundary(option.startsOn);
    const end = boundary(option.endsOn, true);
    const from = Math.max(effective.from.getTime(), start ?? effective.from.getTime());
    const to = Math.min(effective.to.getTime(), end ?? effective.to.getTime());
    const activity: CompensationActivity = { ...option, from: iso(new Date(from)), to: iso(new Date(to)), branches: [], totals: totals([]), issues: [] };
    report.activities.push(activity);
    if (start === null || end === null) activity.issues.push(issue("missing_activity_dates", "Не определён период действия активности."));
    if (from >= to) continue;
    const rawTitle = text(raw.naimenovanie_aktsii);
    if (!hasPercent.test(rawTitle ?? "")) {
      let hasPercentRule = false;
      let hasBonusRule = false;
      let hasOtherRule = false;
      for (const rule of activityRules) {
        if (Math.max(from, boundary(rule.data_nachala) ?? from) >= Math.min(to, boundary(rule.data_okonchaniya, true) ?? to)) continue;
        const discount = discountByKey.get(ref(rule.skidka_natsenka_key));
        if (discount?.deletion_mark === true) continue;
        const description = text(discount?.description) ?? "";
        if (hasPercent.test(description)) {
          hasPercentRule = true;
          break;
        }
        if (bonusMechanic.test(description)) hasBonusRule = true;
        else hasOtherRule = true;
      }
      if (!hasPercentRule && (bonusMechanic.test(rawTitle ?? "") || (hasBonusRule && !hasOtherRule))) activity.salesOnly = true;
    }
    const titlePercentage = purchaseTitle && !activity.salesOnly ? parseCompensationTitlePercentage(rawTitle) : null;
    if (titlePercentage?.issue) activity.issues.push(issue(titlePercentage.issue, titlePercentageMessages[titlePercentage.issue]));
    const listedStores = [...new Set(activityStores.map(r => ref(r.magazin_key)).filter((k): k is string => k !== null))];
    if (!activityRules.length) activity.issues.push(issue("missing_rule", "У активности нет правил скидки."));
    const schedules = new Map<string, Schedule[]>();
    for (const rule of activityRules) {
      const windowFrom = Math.max(from, boundary(rule.data_nachala) ?? from);
      const windowTo = Math.min(to, boundary(rule.data_okonchaniya, true) ?? to);
      if (windowFrom >= windowTo) continue;
      const discount = discountByKey.get(ref(rule.skidka_natsenka_key));
      if (!discount || discount.deletion_mark === true) { activity.issues.push(issue("missing_rule", "Не найдено действующее правило скидки.")); continue; }
      const ruleRate = activity.salesOnly ? null : parseCompensationPercentage(discount.description);
      const rate = titlePercentage ? titlePercentage.rate : ruleRate;
      if (!activity.salesOnly && !purchaseTitle && rate === null) activity.issues.push(issue("missing_percentage", "В начале названия правила 1С нет корректного процента компенсации."));
      const segmentKey = ref(discount.segment_nomenklatury_predostavleniya_key);
      const segment = segmentByKey.get(segmentKey);
      if (!segment || segment.deletion_mark === true) { activity.issues.push(issue("missing_segment", "Не найден сегмент номенклатуры правила скидки.")); continue; }
      if (!segmentKey || !membershipStats.has(segmentKey)) { activity.issues.push(issue("empty_segment", `В сегменте «${text(segment.description) ?? segmentKey}» нет загруженной номенклатуры.`)); continue; }
      const explicitStore = ref(rule.magazin_key);
      const branchKeys = explicitStore ? [explicitStore] : raw.dlya_vseh_magazinov === true
        ? allStoreKeys : listedStores;
      if (!branchKeys.length) activity.issues.push(issue("missing_branch", "Не определён филиал активности."));
      const fromDay = iso(new Date(windowFrom)), toDay = iso(new Date(windowTo));
      const discountPct = rate?.toString() ?? null;
      if (membershipStats.get(segmentKey)) addIssue(activity.issues, "missing_item", "В составе сегмента отсутствует ссылка на номенклатуру.");
      const schedule = { branchKeys: branchKeys.length ? branchKeys : [null], from: fromDay, to: toDay, discountPct,
        conflict: titlePercentage?.issue === "conflicting_percentage",
        fallbackRate: purchaseTitle && !activity.salesOnly ? ruleRate?.toString() ?? null : undefined };
      const existing = schedules.get(segmentKey);
      if (existing) existing.push(schedule);
      else schedules.set(segmentKey, [schedule]);
      orphanWindows.push({ activityKey: option.key, segmentKey, from: fromDay, to: toDay, branchKeys });
    }
    await queueCandidates(schedules, activity, storeByKey, batch, flush);
    activity.issues = [...new Map(activity.issues.map(i => [i.code + i.message, i])).values()];
  }
  if (batch.length) await flush();
  const unassigned = await unassignedActivities(orphanWindows, report);
  for (const activity of report.activities) if (unassigned.has(activity.key)) {
    activity.issues.push(issue("missing_branch", "Есть движения товаров активности с неопределённым филиалом за её расчётный интервал."));
  }
  if (report.activities.some(a => !a.salesOnly && unassigned.has(a.key))) {
    report.issues.push(issue("missing_branch", "Есть движения товаров отчёта с неопределённым филиалом; полный общий итог недоступен."));
  }
  for (const a of report.activities) {
    a.branches.sort((x, y) => x.name.localeCompare(y.name, "ru") || (x.key ?? "").localeCompare(y.key ?? ""));
    for (const b of a.branches) {
      b.rows.sort((x, y) => x.name.localeCompare(y.name, "ru") || x.itemKey.localeCompare(y.itemKey)
        || (x.characteristicKey ?? "").localeCompare(y.characteristicKey ?? "") || x.from.localeCompare(y.from) || x.to.localeCompare(y.to)
        || (x.price === null ? y.price === null ? 0 : 1 : y.price === null ? -1 : x.price - y.price)
        || Number(!!x.retailFallback) - Number(!!y.retailFallback));
      b.totals = totals(a.salesOnly ? [] : b.rows, b.issues.length > 0);
    }
    if (purchaseTitle && a.issues.some(i => i.code === "missing_percentage" || i.code === "conflicting_percentage")
        && a.branches.some(b => b.rows.length > 0) && a.branches.every(b => b.rows.every(r => r.retailFallback))) {
      a.issues = a.issues.filter(i => i.code !== "missing_percentage" && i.code !== "conflicting_percentage");
    }
    const blockingIssue = a.issues.some(i => i.code !== "missing_percentage" && (!purchaseTitle || i.code !== "conflicting_percentage"));
    a.totals = totals(financialRows([a]), blockingIssue || a.branches.some(b => b.totals.compensation === null));
  }
  report.totals = totals(financialRows(report.activities), report.issues.length > 0 || report.activities.some(a => !a.salesOnly && a.totals.compensation === null));
  return finish();
}

function valueBatch(candidates: Candidate[], { purchaseTitle, available, readiness, receiptPrices }: BatchContext) {
  const itemKeys = new Set<string>(), branchKeys = new Set<string>();
  const showSales = candidates.some(c => c.salesOnly);
  const showCompensation = candidates.some(c => !c.salesOnly);
  let from = candidates[0].from, to = candidates[0].to;
  for (const c of candidates) {
    itemKeys.add(c.itemKey);
    if (c.branchKey !== null) branchKeys.add(c.branchKey);
    if (c.from < from) from = c.from;
    if (c.to > to) to = c.to;
  }
  const itemKeyList = [...itemKeys];
  const inScope = Prisma.sql`m.magazin_key = c."branchKey" and m.nomenklatura_key = c."itemKey"
    and m.characteristic = coalesce(c."characteristicKey", '') and m.date >= c."from" and m.date < c."to"`;
  const nonzero = Prisma.sql`(m.quantity <> 0 or m.quantity is null)`;
  const hasSales = Prisma.sql`coalesce(bool_or(kind = 'sale' and quantity > 0), false)`;
  const hasReturns = Prisma.sql`coalesce(bool_or((kind = 'return' and quantity <> 0) or (kind = 'sale' and quantity < 0)), false)`;
  const salesCte = Prisma.sql`
      reports as materialized (
        select r.ref_key, r.magazin_key, r.date from ${table(names.reports)} r
        where r.posted is true and r.deletion_mark is not true and r.date >= ${from}::timestamp and r.date < ${to}::timestamp
          and r.magazin_key = any(${[...branchKeys]}::text[])
          and exists (select 1 from branch_windows w where w."branchKey" = r.magazin_key
            and r.date >= w."from" and r.date < w."to")
      ),
      movements as (
        select r.magazin_key, r.date, l.nomenklatura_key, coalesce(nullif(l.harakteristika_key, ${ZERO}), '') as characteristic,
          l.kolichestvo as quantity, ${showCompensation ? Prisma.sql`l.tsena` : Prisma.sql`null::numeric`} as price,
          ${showSales ? Prisma.sql`l.summa as amount,` : Prisma.empty} 'sale'::text as kind
        from ${table(names.sales)} l join reports r on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key
        where l.nomenklatura_key = any(${itemKeyList}::text[])
        union all
        select r.magazin_key, r.date, l.nomenklatura_key, coalesce(nullif(l.harakteristika_key, ${ZERO}), ''),
          -abs(l.kolichestvo), ${showCompensation ? Prisma.sql`(to_jsonb(l)->>'tsena')::numeric` : Prisma.sql`null::numeric`},
          ${showSales ? Prisma.sql`-abs(l.summa),` : Prisma.empty} 'return'::text
        from ${table(names.returns)} l join reports r on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key
        where l.nomenklatura_key = any(${itemKeyList}::text[])
      )`;
  const badRetailPrice = Prisma.sql`m.price is null or m.price < 0 or m.price::text in ('NaN','Infinity','-Infinity')`;
  const retailPrice = Prisma.sql`case when not (m.unverified_return or ${badRetailPrice}) then m.price end`;
  const fallbackNeeded = Prisma.sql`p.known_price is null`;
  const pricedCte = !showCompensation ? Prisma.empty : purchaseTitle
      ? purchasePriceCte({ table, available, zero: ZERO, itemKeys, branchKeys, from, to,
        coverageSources: readiness.coverageSources, receiptPrices: receiptPrices ?? new Map() })
      : Prisma.sql`
        priced as (
          select m.*, ${retailPrice} as known_price, ${badRetailPrice} as missing_price from matched m
        )`;
  const unverifiedReturn = Prisma.sql`m.kind = 'return' and not exists (
    select 1 from jsonb_to_recordset(${JSON.stringify(readiness.returnPriceIntervals)}::jsonb) as i("from" text, "to" text)
    where m.date >= i."from"::timestamp and m.date < i."to"::timestamp)`;
  // Preserve flags and unknown quantities before netting. Price each physical
  // timestamp group before attributing it to any number of matching activities.
  const matched = purchaseTitle ? Prisma.sql`
        select m.magazin_key, m.date, m.nomenklatura_key, m.characteristic, sum(quantity) as quantity,
          bool_or(quantity is null) as missing_quantity, ${hasSales} as has_sales, ${hasReturns} as has_returns
        from movements m where ${nonzero} and exists (select 1 from candidates c where c."salesOnly" is not true and ${inScope})
        group by m.magazin_key, m.date, m.nomenklatura_key, m.characteristic
      ` : Prisma.sql`
        select c.id, m.*, ${unverifiedReturn} as unverified_return
        from candidates c join movements m on ${inScope} where c."salesOnly" is not true and ${nonzero}
      `;
  const attributed = purchaseTitle ? Prisma.sql`priced p join candidates c on
    p.magazin_key = c."branchKey" and p.nomenklatura_key = c."itemKey" and p.characteristic = coalesce(c."characteristicKey", '')
    and p.date >= c."from" and p.date < c."to"
    where c."salesOnly" is not true and p.known_price is not null` : Prisma.sql`priced`;
  const salesFields = showSales ? Prisma.sql`, null::text as sold, null::text as returned, null::text as net_amount` : Prisma.empty;
  const noFallback = purchaseTitle ? Prisma.sql`, null::boolean as retail_fallback, null::text as fallback_rate,
    null::boolean as fallback_conflict, null::text as fallback_from, null::text as fallback_to` : Prisma.empty;
  const compensationRows = Prisma.sql`
      select id, known_price::text as price, sum(quantity)::text as quantity,
        ${purchaseTitle ? Prisma.sql`bool_or(missing_quantity)` : Prisma.sql`bool_or(quantity is null)`} as missing_quantity,
        ${purchaseTitle ? Prisma.sql`bool_or(has_sales)` : hasSales} as has_sales,
        ${purchaseTitle ? Prisma.sql`bool_or(has_returns)` : hasReturns} as has_returns,
        bool_or(unverified_return) as unverified_return, bool_or(missing_price) as missing_price
        ${salesFields} ${noFallback}
      from ${attributed} group by id, known_price`;
  const fallbackRows = Prisma.sql`
      select id, (${retailPrice})::text as price, sum(quantity)::text as quantity,
        bool_or(quantity is null) as missing_quantity, ${hasSales} as has_sales, ${hasReturns} as has_returns,
        bool_or(unverified_return) as unverified_return, bool_or(${badRetailPrice}) as missing_price
        ${salesFields}, true as retail_fallback, fallback_rate, fallback_conflict, fallback_from::date::text, fallback_to::date::text
      from (
        select c.id, m.*, ${unverifiedReturn} as unverified_return, rule."discountPct" as fallback_rate,
          coalesce(rule.conflict, false) as fallback_conflict, greatest(c."from", rule."from") as fallback_from,
          least(c."to", rule."to") as fallback_to
        from priced p
        join movements m using (magazin_key, nomenklatura_key, characteristic, date)
        join candidates c on ${inScope} and c."salesOnly" is not true
        left join lateral jsonb_to_recordset(c."fallbackRates") as rule("from" timestamp, "to" timestamp, "discountPct" text, conflict boolean)
          on m.date >= rule."from" and m.date < rule."to"
        where ${fallbackNeeded} and ${nonzero}
      ) m
      group by id, ${retailPrice}, fallback_rate, fallback_conflict, fallback_from, fallback_to`;
  const salesRows = Prisma.sql`
      select c.id, null::text as price, sum(m.quantity)::text as quantity,
        bool_or(m.quantity is null or m.quantity::text in ('NaN','Infinity','-Infinity')) as missing_quantity,
        ${hasSales} as has_sales, ${hasReturns} as has_returns,
        false as unverified_return, false as missing_price,
        coalesce(sum(m.quantity) filter (where m.quantity > 0), 0)::text as sold,
        (-coalesce(sum(m.quantity) filter (where m.quantity < 0), 0))::text as returned,
        case when bool_and(m.amount is not null and m.amount::text not in ('NaN','Infinity','-Infinity'))
          then sum(m.amount)::text end as net_amount
        ${noFallback}
      from candidates c join movements m on ${inScope}
      where c."salesOnly" is true and ${nonzero} group by c.id`;
  return prisma.$queryRaw<CalculatedSource[]>`
      with candidates as materialized (
        select * from jsonb_to_recordset(${JSON.stringify(candidates, ["id", "branchKey", "itemKey", "characteristicKey", "from", "to", "salesOnly", "fallbackRates", "discountPct", "conflict"])}::jsonb)
          as c(id int, "branchKey" text, "itemKey" text, "characteristicKey" text, "from" timestamp, "to" timestamp,
            "salesOnly" boolean, "fallbackRates" jsonb)
      ), branch_windows as (
        select distinct "branchKey", "from", "to" from candidates where "branchKey" is not null
      ), ${salesCte}
      ${showCompensation ? Prisma.sql`, matched as materialized (${matched}), ${pricedCte} ${compensationRows}` : Prisma.empty}
      ${showCompensation && purchaseTitle ? Prisma.sql`union all ${fallbackRows}` : Prisma.empty}
      ${showSales ? Prisma.sql`${showCompensation ? Prisma.sql`union all` : Prisma.empty} ${salesRows}` : Prisma.empty}
  `;
}

async function appendBatch(candidates: Candidate[], context: BatchContext) {
  const { daysByBranch, purchaseTitle, available } = context;
  const calculated = await valueBatch(candidates, context);
  calculated.sort((a, b) => a.id - b.id);
  const movedItems = new Set<string | null>();
  for (const source of calculated) movedItems.add(candidates[source.id].itemKey);
  const itemByKey = available.has(names.items) ? indexRows(await loadByKeys(names.items, Prisma.sql`ref_key, description, naimenovanie_polnoe,
    to_jsonb(catalog_nomenklatura)->>'shtrihkod' as shtrihkod, to_jsonb(catalog_nomenklatura)->>'barcode' as barcode`, Prisma.sql`ref_key`, movedItems)) : undefined;
  let sourceIndex = 0;
  for (const c of candidates) {
    const { branch } = c;
    if (!hasReport(c.branchKey === null ? undefined : daysByBranch.get(c.branchKey), c)) {
      addIssue(branch.issues, "missing_quantity", `Нет отчётов продаж филиала за интервал [${c.from}, ${c.to}); отсутствие движений не подтверждено.`);
    }
    while (calculated[sourceIndex]?.id === c.id) {
      const source = calculated[sourceIndex++];
      branch.hasSales ||= source.has_sales;
      branch.hasReturns ||= source.has_returns;
      const item = itemByKey?.get(c.itemKey);
      const issues: CompensationIssue[] = [];
      const barcode = text(item?.shtrihkod) ?? text(item?.barcode);
      const quantity = source.missing_quantity ? null : decimal(source.quantity);
      if (quantity === null) issues.push(issue("missing_quantity", "Количество движения не определено."));
      if (c.salesOnly) {
        const netAmount = decimal(source.net_amount);
        if (netAmount === null) issues.push(issue("missing_sales_amount", "Для части движений нет суммы продажи или возврата; сумма нетто не определена."));
        branch.rows.push({
          itemKey: c.itemKey, characteristicKey: c.characteristicKey,
          name: text(item?.naimenovanie_polnoe) ?? text(item?.description) ?? c.itemKey, barcode,
          price: null, discountPct: null, unitCompensation: null, compensation: null, quantity: quantity?.toNumber() ?? null,
          sales: { sold: quantity === null ? null : decimal(source.sold)?.toNumber() ?? null,
            returned: quantity === null ? null : decimal(source.returned)?.toNumber() ?? null, netAmount: netAmount === null ? null : money(netAmount) },
          from: c.from, to: c.to, issues
        });
        continue;
      }
      const rate = decimal(source.retail_fallback ? source.fallback_rate : c.discountPct);
      if (purchaseTitle && !source.retail_fallback) {
        const code = c.conflict ? "conflicting_percentage" : rate === null ? "missing_percentage" : null;
        if (code) issues.push(issue(code, titlePercentageMessages[code]));
      } else if (source.retail_fallback ? source.fallback_conflict : c.conflict) issues.push(issue("conflicting_percentage", "Для товара действуют пересекающиеся правила с разными процентами компенсации."));
      else if (rate === null) issues.push(issue("missing_percentage", "Нет корректного процентного префикса названия правила."));
      const price = decimal(source.price);
      if (source.missing_price) issues.push(issue("missing_price", "Нет корректной цены до скидки в строке продажи/возврата 1С."));
      if (source.unverified_return) issues.push(issue("return_price_unverified", "Цена возврата за этот день ещё не подтверждена сверкой источника и назначения."));
      const unit = price !== null && rate !== null ? price.mul(rate).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP) : null;
      const compensation = unit !== null && quantity !== null ? money(quantity.mul(unit)) : null;
      branch.rows.push({ itemKey: c.itemKey, characteristicKey: c.characteristicKey,
        name: text(item?.naimenovanie_polnoe) ?? text(item?.description) ?? c.itemKey, barcode,
        price: price?.toNumber() ?? null, discountPct: rate?.toNumber() ?? null,
        unitCompensation: unit?.toNumber() ?? null, quantity: quantity?.toNumber() ?? null, compensation,
        retailFallback: source.retail_fallback ? true : undefined,
        from: source.fallback_from ?? c.from, to: source.fallback_to ?? c.to, issues });
    }
  }
}
