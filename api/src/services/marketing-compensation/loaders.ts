import { Prisma } from "@prisma/client";
import { prisma } from "../../prisma.js";
import type { CompensationActivity, CompensationBranch } from "../marketing-compensation-types.js";
import { type ReceiptPriceSnapshot } from "../marketing-compensation-purchase-price.js";
import type { Readiness, Json } from "./common.js";
import type { SourceTables } from "../legacy-history.js";
import { ZERO, names, table, ref, text, issue, totals } from "./common.js";

export const CANDIDATE_BATCH_SIZE = 4096;
export type Window = { from: string; to: string };
export type RateWindow = Window & { discountPct: string | null; conflict: boolean };
export type Schedule = RateWindow & { branchKeys: (string | null)[]; fallbackRate?: string | null };
export type Candidate = RateWindow & {
  id: number; branchKey: string | null; itemKey: string; characteristicKey: string | null;
  salesOnly?: true;
  fallbackRates?: RateWindow[];
  branch: CompensationBranch;
};
export type DiagnosticWindow = Window & { activityKey: string; segmentKey: string; branchKeys: (string | null)[] };
// Only SQL fragments owned by this module are identifiers; every scope value is bound.
export function loadRows(name: string, columns: Prisma.Sql, predicate: Prisma.Sql) {
  return prisma.$queryRaw<Json[]>`select ${columns} from ${table(name)} where ${predicate}`;
}
export function loadByKeys(name: string, columns: Prisma.Sql, key: Prisma.Sql, keys: Set<string | null>) {
  if (!keys.size) return Promise.resolve<Json[]>([]);
  const values: string[] = [];
  for (const value of keys) if (value !== null) values.push(value);
  // ref() groups the empty and zero 1C references with NULL. Keep that lookup semantics.
  if (keys.has(null)) values.push("", ZERO);
  return loadRows(name, columns, Prisma.sql`(${key} = any(${values}::text[]) ${keys.has(null) ? Prisma.sql`or ${key} is null` : Prisma.empty})`);
}
export function keysOf(rows: Json[], column: string) {
  const keys = new Set<string | null>();
  for (const row of rows) keys.add(ref(row[column]));
  return keys;
}
export function indexRows(rows: Json[]) {
  const index = new Map<string | null, Json>();
  for (const row of rows) index.set(ref(row.ref_key), row);
  return index;
}
export type Composition = {
  activity: Json; rules: Json[]; activityStores: Json[];
  storeByKey: Map<string | null, Json>; discountByKey: Map<string | null, Json>;
  segmentByKey: Map<string | null, Json>; membershipStats: Map<string, boolean>;
};
const withKeys = (rows: Json[], column: string, keys: Set<string | null>) => rows.filter(row => keys.has(ref(row[column])));
const unionOf = (sets: Iterable<Set<string | null>>) => {
  const union = new Set<string | null>();
  for (const set of sets) for (const key of set) union.add(key);
  return union;
};
function groupBy(rows: Json[], column: string) {
  const groups = new Map<string, Json[]>();
  for (const row of rows) {
    const key = String(row[column]);
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key, [row]);
  }
  return groups;
}
/**
 * Loads the 1C composition of many activities with a fixed number of queries and splits it per
 * activity. Every activity receives exactly the rows a query of its own keys would return.
 */
export async function loadCompositions(activityKeys: string[]): Promise<Map<string, Composition>> {
  const result = new Map<string, Composition>();
  if (!activityKeys.length) return result;
  const keys = new Set<string | null>(activityKeys);
  const key = Prisma.sql`ref_key`;
  const parent = Prisma.sql`coalesce(nullif(nullif(_parent_ref_key, ''), ${ZERO}), ref_key)`;
  const [activityRows, ruleRows, storeRows] = await Promise.all([
    loadByKeys(names.activities, Prisma.sql`ref_key, naimenovanie_aktsii, dlya_vseh_magazinov`, key, keys),
    loadByKeys(names.rules, Prisma.sql`${parent} as activity_key, skidka_natsenka_key, magazin_key,
      to_jsonb(data_nachala) as data_nachala, to_jsonb(data_okonchaniya) as data_okonchaniya`, parent, keys),
    loadByKeys(names.activityStores, Prisma.sql`${parent} as activity_key, magazin_key`, parent, keys)
  ]);
  const activityByKey = new Map(activityRows.map(row => [String(row.ref_key), row] as const));
  const rulesByKey = groupBy(ruleRows, "activity_key");
  const storesByKey = groupBy(storeRows, "activity_key");
  const scopes = activityKeys.map(activityKey => {
    const activity = activityByKey.get(activityKey) as Json; // Absent when 1C no longer lists it, as before.
    const rules = rulesByKey.get(activityKey) ?? [];
    const activityStores = storesByKey.get(activityKey) ?? [];
    const allStores = activity?.dlya_vseh_magazinov === true && rules.some(r => !ref(r.magazin_key));
    const storeKeys = keysOf(activityStores, "magazin_key");
    for (const r of rules) storeKeys.add(ref(r.magazin_key));
    return { activityKey, activity, rules, activityStores, allStores, storeKeys, discountKeys: keysOf(rules, "skidka_natsenka_key") };
  });
  const everyStore = scopes.some(scope => scope.allStores);
  const [discountRows, storeCards] = await Promise.all([
    loadByKeys(names.discounts, Prisma.sql`ref_key, description, segment_nomenklatury_predostavleniya_key, deletion_mark`, key, unionOf(scopes.map(scope => scope.discountKeys))),
    everyStore ? loadRows(names.stores, Prisma.sql`ref_key, description, deletion_mark`, Prisma.sql`true`)
      : loadByKeys(names.stores, Prisma.sql`ref_key, description, deletion_mark`, key, unionOf(scopes.map(scope => scope.storeKeys)))
  ]);
  const discountsOf = scopes.map(scope => withKeys(discountRows, "ref_key", scope.discountKeys));
  const segmentKeysOf = discountsOf.map(discounts => keysOf(discounts.filter(r => r.deletion_mark !== true), "segment_nomenklatury_predostavleniya_key"));
  const segmentRows = await loadByKeys(names.segments, Prisma.sql`ref_key, description, deletion_mark`, key, unionOf(segmentKeysOf));
  const segmentsOf = segmentKeysOf.map(segmentKeys => withKeys(segmentRows, "ref_key", segmentKeys));
  const liveOf = segmentsOf.map(segments => {
    const live = keysOf(segments.filter(r => r.deletion_mark !== true), "ref_key");
    live.delete(null); // Membership with no segment reference is never assigned to a rule.
    return live;
  });
  const allLive = unionOf(liveOf);
  const membership = allLive.size ? await prisma.$queryRaw<Array<{ segment_key: string; invalid_item: boolean }>>`
    select segment_key, bool_or(nomenklatura_key is null or nomenklatura_key in ('', ${ZERO})) as invalid_item
    from ${table(names.membership)} where segment_key = any(${[...allLive]}::text[]) group by segment_key
  ` : [];
  scopes.forEach((scope, index) => {
    // An activity listing every store sees all live cards; otherwise only the stores it names.
    const cards = scope.allStores ? storeCards : withKeys(storeCards, "ref_key", scope.storeKeys);
    result.set(scope.activityKey, {
      activity: scope.activity, rules: scope.rules, activityStores: scope.activityStores,
      storeByKey: indexRows(cards.filter(r => r.deletion_mark !== true)),
      discountByKey: indexRows(discountsOf[index]!), segmentByKey: indexRows(segmentsOf[index]!),
      membershipStats: new Map(membership.filter(r => liveOf[index]!.has(r.segment_key)).map(r => [r.segment_key, r.invalid_item]))
    });
  });
  return result;
}
export async function loadComposition(activityKey: string): Promise<Composition> {
  return (await loadCompositions([activityKey])).get(activityKey)!;
}
type Member = { item: string; characteristic: string; segments: string[] };
const memberCharacteristic = Prisma.sql`coalesce(nullif(harakteristika_key, ${ZERO}), '')`;
function fetchMemberPage(segmentKeys: string[], last?: Member): Promise<Member[]> {
  return prisma.$queryRaw<Member[]>`
    select nomenklatura_key as item, ${memberCharacteristic} as characteristic, array_agg(distinct segment_key) as segments
    from ${table(names.membership)} where segment_key = any(${segmentKeys}::text[]) and nomenklatura_key not in ('', ${ZERO})
      ${last ? Prisma.sql`and (nomenklatura_key, ${memberCharacteristic}) > (${last.item}, ${last.characteristic})` : Prisma.empty}
    group by 1, 2 order by 1, 2 limit ${CANDIDATE_BATCH_SIZE}
  `;
}
/** Starts the first member page early; `memberPages` takes it over, so an activity pays no waiting. */
export function prefetchMemberPage(segmentKeys: string[]): Promise<Member[]> | undefined {
  if (!segmentKeys.length) return undefined;
  const page = fetchMemberPage(segmentKeys);
  page.catch(() => undefined); // The consumer awaits it in order and sees the failure there.
  return page;
}
/** Page whole item+characteristic keys, including every applicable segment before resolving a scope. */
export async function* memberPages(segmentKeys: string[], firstPage?: Promise<Member[]>) {
  let last: Member | undefined;
  let first = firstPage;
  while (segmentKeys.length) {
    const rows: Member[] = await (first ?? fetchMemberPage(segmentKeys, last));
    first = undefined;
    yield rows;
    if (rows.length < CANDIDATE_BATCH_SIZE) return;
    last = rows[rows.length - 1];
  }
}

/** Equivalent duplicate rules never multiply movement quantities; contiguous equal-rate slices stay together. */
export function* rateWindows(scope: RateWindow[]): Generator<RateWindow> {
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

export async function queueCandidates(
  schedules: Map<string, Schedule[]>, activity: CompensationActivity, storeByKey: Map<string | null, Json>,
  batch: Candidate[], flush: () => Promise<void>, firstPage?: Promise<Array<{ item: string; characteristic: string; segments: string[] }>>
) {
  const branches = new Map<string | null, CompensationBranch>();
  for await (const page of memberPages([...schedules.keys()], firstPage)) for (const member of page) {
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
export async function unassignedActivities(windows: DiagnosticWindow[], period: Window, source: SourceTables) {
  if (!windows.length) return new Set<string>();
  const rows = await prisma.$queryRaw<Array<{ key: string }>>`
    with orphan_reports as materialized (
      select r.ref_key, r.date, r.magazin_key as branch${source.schemaColumn("r")} from ${source.table(names.reports)} r where r.posted is true and r.deletion_mark is not true
        and r.date >= ${period.from}::timestamp and r.date < ${period.to}::timestamp
        and not exists (select 1 from ${table(names.stores)} s where s.ref_key = r.magazin_key and s.deletion_mark is not true)
    ), orphan_movements as (
      select r.branch, r.date, l.nomenklatura_key as item, coalesce(nullif(l.harakteristika_key, ${ZERO}), '') as characteristic
      from orphan_reports r join ${source.table(names.sales)} l on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key${source.sameSchema("l", "r")}
      union all
      select r.branch, r.date, l.nomenklatura_key, coalesce(nullif(l.harakteristika_key, ${ZERO}), '')
      from orphan_reports r join ${source.table(names.returns)} l on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key${source.sameSchema("l", "r")}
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
export async function reportDays(period: Window, source: SourceTables) {
  const rows = await prisma.$queryRaw<Array<{ branch: string; days: string[] }>>`
    select branch, array_agg(day order by day) as days from (
      select distinct magazin_key as branch, date::date::text as day from ${source.table(names.reports)} r
      where posted is true and deletion_mark is not true and ref_key is not null and magazin_key is not null
        and date >= ${period.from}::timestamp and date < ${period.to}::timestamp
    ) calendar group by branch
  `;
  return new Map(rows.map(r => [r.branch, r.days]));
}

export function hasReport(days: string[] | undefined, window: Window) {
  if (!days) return false;
  let low = 0, high = days.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (days[mid] < window.from) low = mid + 1;
    else high = mid;
  }
  return low < days.length && days[low] < window.to;
}

export type CalculatedSource = {
  id: number; quantity: string | null; missing_quantity: boolean;
  price: string | null; has_sales: boolean; has_returns: boolean;
  unverified_return: boolean; missing_price: boolean;
  sold?: string | null; returned?: string | null; net_amount?: string | null;
  retail_fallback?: boolean | null; fallback_rate?: string | null; fallback_conflict?: boolean | null;
  fallback_from?: string | null; fallback_to?: string | null;
};
export type BatchContext = {
  purchaseTitle: boolean; available: Set<string>; readiness: Readiness; source: SourceTables;
  daysByBranch: Map<string, string[]>; receiptPrices?: ReceiptPriceSnapshot;
};
