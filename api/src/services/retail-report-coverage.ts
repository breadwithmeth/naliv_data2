import { businessToday } from "../lib/business-day.js";
import type { ReloadReadinessState } from "./reload-readiness.js";

export const RETAIL_REPORT_TABLES = {
  reports: "document_otchet_o_roznichnyh_prodazhah",
  sales: "document_otchet_o_roznichnyh_prodazhah_tovary",
  returns: "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"
} as const;
const retailTables = Object.values(RETAIL_REPORT_TABLES);
const DAY = 86_400_000;

/** `legacyBefore`: days of the period before this date come from the legacy schema and were not compared with 1C. */
type RequestedRetailPeriod = { requestedFrom: string; requestedToExclusive: string; legacyBefore?: string };
export type RetailReportCoverage = RequestedRetailPeriod & (
  { status: "verified" | "partial"; from: string; toExclusive: string }
  | { status: "unavailable"; from: null; toExclusive: null }
);

/** Select only whole closed days, starting with the first certified overlap. Never bridge a gap. */
export function getCertifiedRetailCoverage(
  readiness: Pick<ReloadReadinessState, "status" | "coverageSources">,
  window: { from: Date; to: Date },
  today = businessToday()
): RetailReportCoverage {
  const first = window.from.toISOString().slice(0, 10);
  const end = window.to.toISOString().slice(0, 10);
  const requestedToExclusive = window.to.getTime() === Date.parse(end) ? end
    : new Date(Date.parse(end) + DAY).toISOString().slice(0, 10);
  const unavailable = { status: "unavailable", requestedFrom: first, requestedToExclusive, from: null, toExclusive: null } as const;
  if (readiness.status !== "ready" && readiness.status !== "reloading" && readiness.status !== "paused_capacity") return unavailable;
  const retail = readiness.coverageSources.find(({ source }) => source.key === "retail" && source.kind === "dated" && !source.unavailable
    && retailTables.every(table => source.tables.includes(table)));
  const floor = retail?.source.floor;
  if (!retail || !floor) return unavailable;

  const completeStart = window.from.getTime() === Date.parse(first) ? first : new Date(Date.parse(first) + DAY).toISOString().slice(0, 10);
  const lower = floor > completeStart ? floor : completeStart;
  const upper = end < today ? end : today;
  if (lower >= upper) return unavailable;

  let from: string | undefined, toExclusive: string | undefined;
  // Reload readiness validates the manifests and sorts verified intervals by start.
  for (const interval of retail.intervals) {
    const start = interval.from > lower ? interval.from : lower;
    const stop = interval.to < upper ? interval.to : upper;
    if (start >= stop) continue;
    if (toExclusive !== undefined && start > toExclusive) break;
    from ??= start;
    if (toExclusive === undefined || stop > toExclusive) toExclusive = stop;
    if (toExclusive === upper) break;
  }
  if (from === undefined || toExclusive === undefined) return unavailable;
  return { status: from === first && toExclusive === requestedToExclusive ? "verified" : "partial",
    requestedFrom: first, requestedToExclusive, from, toExclusive };
}
