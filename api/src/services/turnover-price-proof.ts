import { createHash } from "node:crypto";
import { ReportUnavailableError } from "../lib/http.js";
import type { LegacyHistory } from "./legacy-history.js";
import type { ReloadReadinessState } from "./reload-readiness.js";

type PriceSourceJob = {
  key: string;
  from: string | null;
  to: string | null;
  scheduledAt: string | null;
  invalidScope?: boolean;
  verification: { at: string; sourceSha256: string; businessSha256: string } | null;
};
export type PriceSourceEvidence = {
  tables: string[];
  kind: "reference" | "dated" | "records";
  floor: string | null;
  jobs: PriceSourceJob[];
};

const requirements = [
  { tables: ["catalog_nomenklatura"], bound: "reference", label: "номенклатура" },
  { tables: ["catalog_bazovye_edinitsy_izmereniya"], bound: "reference", label: "единицы измерения" },
  { tables: ["catalog_magaziny"], bound: "reference", label: "магазины" },
  { tables: ["catalog_vidy_tsen"], bound: "reference", label: "виды цен" },
  { tables: ["catalog_sklady"], bound: "reference", label: "склады" },
  { tables: ["catalog_tovarnye_gruppy"], bound: "reference", label: "товарные группы" },
  { tables: ["information_register_sebestoimost_nomenklatury_record_type"], bound: "history", floorKey: "register", kind: "records", label: "регистр себестоимости" },
  { tables: ["document_ustanovka_sebestoimosti", "document_ustanovka_sebestoimosti_tovary"], bound: "history", floorKey: "costDocuments", kind: "dated", label: "документы себестоимости" },
  { tables: ["document_pereschet_tovarov", "document_pereschet_tovarov_tovary"], bound: "history", floorKey: "recounts", kind: "dated", label: "пересчёты товаров" },
  { tables: ["document_ustanovka_tsen_nomenklatury", "document_ustanovka_tsen_nomenklatury_tovary"], bound: "cutoff", floorKey: "purchaseDocuments", kind: "dated", label: "документы закупочных цен" }
] as const;

type FloorKey = Extract<typeof requirements[number], { bound: "history" | "cutoff" }>["floorKey"];
type PriceHistoryFloors = Record<FloorKey, string>;
/** `legacyCostsBefore`: accounting prices effective before this day come from the legacy cost documents, not certified line by line. */
export type TurnoverPriceCertificate = { revision: string; cutoff: string; floors: PriceHistoryFloors; legacyCostsBefore?: string };

export function turnoverPriceSourceParent(tables: readonly string[]): string | undefined {
  return requirements.find(requirement => requirement.tables.some(table => tables.includes(table)))?.tables[0];
}

// Reload jobs certify whole days. A bound inside a day needs that day's proof;
// an exclusive midnight never requires jobs that start on that date.
function exclusiveDay(bound: string): string {
  const day = bound.slice(0, 10);
  if (bound.length === 10 || /^[ T]00:00:00(?:\.0+)?Z?$/.test(bound.slice(10))) return day;
  return new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
}

function timestamp(value: string | null | undefined): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}
function newer(a: PriceSourceJob, b: PriceSourceJob): boolean {
  // Recovery work precedes routine cycles. At equal scheduling times, pending
  // work must not be hidden by a finished job whose precedence is unknown.
  const order = timestamp(a.scheduledAt) - timestamp(b.scheduledAt)
    || Number(b.verification !== null) - Number(a.verification !== null)
    || timestamp(a.verification?.at) - timestamp(b.verification?.at);
  return order ? order > 0 : a.key > b.key;
}

/** First day of the contiguous verified jobs that contain the source horizon. */
function verifiedRunStart(source: PriceSourceEvidence): string | undefined {
  const { floor } = source;
  if (!floor) return undefined;
  let from = floor;
  const before = source.jobs.filter(job => job.verification && !job.invalidScope && job.from !== null && job.to !== null && job.from < job.to && job.from < floor)
    .sort((a, b) => b.to!.localeCompare(a.to!));
  for (const job of before) {
    if (job.to! < from) break;
    if (job.from! < from) from = job.from!;
  }
  return from;
}

/**
 * Certify the history to value and cap procurement at the end of verified work. With `history` the period before
 * the certified accounting days is accepted from the legacy documents; every later day still needs its proof.
 */
export function certifyTurnoverPriceSources(
  readiness: ReloadReadinessState, window: { from: string; to: string; cutoff: string }, history: LegacyHistory | null = null
): TurnoverPriceCertificate {
  const historyEnd = exclusiveDay(window.to), cutoffEnd = exclusiveDay(window.cutoff);
  const revision = createHash("sha256").update("turnover-price-proof-v3");
  // Each required historical source must contribute its own floor or throw.
  const floors: Partial<PriceHistoryFloors> = {};
  let cutoff = window.cutoff;
  let legacyCostsBefore: string | undefined;
  for (const requirement of requirements) {
    const { tables, bound, label } = requirement;
    const unavailable = () => new ReportUnavailableError(`Отчёт недоступен: не подтверждена загрузка источника «${label}» для расчёта стоимости.`);
    const matches = readiness.priceSourceEvidence?.filter(source => source.tables.includes(tables[0]));
    const source = matches?.[0];
    if (matches?.length !== 1 || !source || source.tables.length !== tables.length ||
        !tables.every(table => source.tables.includes(table)) ||
        source.kind !== (bound === "reference" ? "reference" : requirement.kind)) throw unavailable();
    const limit = bound === "cutoff" ? cutoffEnd : historyEnd;
    const liveStart = history && bound === "history" ? verifiedRunStart(source) : undefined;
    if (bound === "history" && liveStart) {
      floors[requirement.floorKey] = liveStart;
      if (requirement.floorKey === "register") legacyCostsBefore = liveStart;
      revision.update(JSON.stringify([tables[0], "legacy", liveStart]));
      // The whole valued period precedes the certified days: nothing of this source is left to prove.
      if (historyEnd <= liveStart) continue;
    }
    const scopes = new Map<string, PriceSourceJob>();
    for (const job of source.jobs) {
      // Accounting/recounts contribute at historical instants, while the latest
      // procurement assignment can use later documents, up to its own cutoff.
      if (bound !== "reference" && job.from !== null && job.from >= limit) continue;
      // An unfinished history re-read below the certified horizon proves nothing and revokes
      // nothing: it must not take the report down while it runs.
      if (bound !== "reference" && !job.verification && job.to !== null && source.floor && job.to <= source.floor) continue;
      if (job.invalidScope || (bound === "reference"
        ? job.from !== null || job.to !== null
        : job.from === null || job.to === null || job.from >= job.to)) throw unavailable();
      if (job.scheduledAt !== null && timestamp(job.scheduledAt) === Number.NEGATIVE_INFINITY) throw unavailable();
      const key = bound === "reference" ? "reference" : `${job.from ?? ""}/${job.to ?? ""}`;
      const previous = scopes.get(key);
      if (!previous || newer(job, previous)) scopes.set(key, job);
    }
    const jobs = [...scopes.values()].sort((a, b) => (a.from ?? "").localeCompare(b.from ?? "") || a.key.localeCompare(b.key));
    if (!jobs.length) throw unavailable();
    const requiredEnd = bound === "cutoff"
      ? (readiness.toExclusive && readiness.toExclusive > historyEnd ? readiness.toExclusive : historyEnd)
      : historyEnd;
    const requiredThrough = requiredEnd < limit ? requiredEnd : limit;
    // Targeted audits before the retained floor do not fill any gaps.
    const intervals: { from: string; to: string }[] = [];
    revision.update(JSON.stringify([tables[0], source.kind, source.floor]));
    for (const { key, from, to, verification } of jobs) {
      if (!verification) throw unavailable();
      if (from !== null && to !== null) {
        const last = intervals.at(-1);
        if (!last || from > last.to) intervals.push({ from, to });
        else if (to > last.to) last.to = to;
      }
      revision.update(JSON.stringify([key, from, to, verification.at, verification.sourceSha256, verification.businessSha256]));
    }
    if (bound !== "reference") {
      const requestedFrom = liveStart && window.from < liveStart ? liveStart : window.from;
      const requiredFrom = source.floor && source.floor < requestedFrom ? source.floor : requestedFrom;
      const certified = intervals.find(interval => interval.from <= requiredFrom && interval.to >= requiredThrough);
      if (!certified) throw unavailable();
      floors[requirement.floorKey] = certified.from;
      if (bound === "cutoff") {
        // A gap to later scheduled work cannot earn a complete latest-price lookup.
        if (certified !== intervals.at(-1)) throw unavailable();
        if (certified.to < limit) cutoff = `${certified.to} 00:00:00`;
      }
    }
  }
  return { revision: revision.digest("hex"), cutoff, floors: floors as PriceHistoryFloors, ...(legacyCostsBefore ? { legacyCostsBefore } : {}) };
}
