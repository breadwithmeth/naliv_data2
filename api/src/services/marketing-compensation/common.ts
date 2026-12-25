import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import type { CompensationActivity, CompensationActivityOption, CompensationIssue, CompensationRow, CompensationTotals, MarketingCompensationRequest } from "../marketing-compensation-types.js";
import { type ReloadReadinessState } from "../reload-readiness.js";
import { PURCHASE_PRICE_SOURCES } from "../marketing-compensation-purchase-price.js";
import { RETAIL_REPORT_TABLES } from "../retail-report-coverage.js";
import type { LegacyHistory } from "../legacy-history.js";

export const ZERO = "00000000-0000-0000-0000-000000000000";
export const DAY = 86_400_000;
export const hasPercent = /[%％]/u;
export const bonusMechanic = /(?<![\p{L}\p{N}_])(?<!\d[.,])(?:[1-9]\d*\s*)?[+＋]\s*[1-9]\d*(?![\p{L}\p{N}_]|[.,]\d)/u;
export const nonCompensationPrograms = [
  "Накопительная система Бонусные Баллы", "Оптовые цены Темиртау Мира 104", "Бонусные баллы"
];
export const names = {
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
export function table(name: string) {
  return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`);
}
export const dateField = z.coerce.date().refine(d => d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0, "Укажите календарную дату");
export const compensationPeriodSchema = z.object({ from: dateField, to: dateField })
  .refine(q => q.from < q.to, "Конец периода должен быть позже начала")
  .refine(q => q.to.getTime() - q.from.getTime() <= 366 * DAY, "Период не должен превышать 366 дней");
export const compensationQuerySchema = compensationPeriodSchema.and(z.object({
  activityKey: z.string().trim().min(1).max(100).optional(),
  calculationMode: z.enum(["purchase-title", "retail-rule"]).default("purchase-title"),
  includeIncomplete: z.preprocess(value => value === "true" ? true : value === "false" ? false : value, z.boolean().default(false))
}));
export const calendarDay = z.string().date();
export const compensationWorkbookQuerySchema = compensationQuerySchema.and(z.union([
  z.object({ acceptedFrom: z.undefined(), acceptedToExclusive: z.undefined() }),
  z.object({ from: calendarDay, to: calendarDay, acceptedFrom: calendarDay, acceptedToExclusive: calendarDay })
    .refine(q => q.from <= q.acceptedFrom && q.acceptedFrom < q.acceptedToExclusive && q.acceptedToExclusive <= q.to,
      "Подтверждённые даты должны образовывать непустой интервал внутри запрошенного периода")
    .transform(({ acceptedFrom, acceptedToExclusive }) => ({ acceptedFrom, acceptedToExclusive }))
]));
export type Period = { from: Date; to: Date };
export type Params = Period & Omit<MarketingCompensationRequest, "from" | "to">;
export type Readiness = Pick<ReloadReadinessState, "returnPriceIntervals" | "coverageSources" | "status"> & Partial<Pick<ReloadReadinessState, "binding" | "sources">> & { legacyHistory?: LegacyHistory };
export type Json = Record<string, unknown>;
export const ref = (v: unknown): string | null => typeof v === "string" && v && v !== ZERO ? v : null;
export const text = (v: unknown): string | null => typeof v === "string" && v.trim() ? v.trim() : null;
export const issue = (code: string, message: string): CompensationIssue => ({ code, message });
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export function boundary(v: unknown, end = false): number | null {
  if (typeof v !== "string" || v.slice(0, 10) <= "0001-01-01") return null;
  const n = Date.parse(`${v.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(n) ? n + (end ? DAY : 0) : null;
}
export function decimal(v: unknown): Prisma.Decimal | null {
  if (v === null || v === undefined || v === "") return null;
  try { const d = new Prisma.Decimal(String(v)); return d.isFinite() ? d : null; } catch { return null; }
}
export function parseCompensationPercentage(value: unknown): Prisma.Decimal | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+(?:[.,]\d+)?)\s*%/.exec(value.trimStart());
  if (!match) return null;
  const rate = decimal(match[1].replace(",", "."));
  return rate !== null && rate.gte(0) && rate.lte(100) ? rate : null;
}
export const titlePercentageMessages = {
  missing_percentage: "В названии акции 1С нет корректного процента компенсации.",
  conflicting_percentage: "В названии акции 1С указаны разные проценты или диапазон."
} as const;
export const money = (d: Prisma.Decimal) => d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
export function totals(rows: Iterable<CompensationRow>, blocking = false): CompensationTotals {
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
export function* financialRows(activities: Iterable<CompensationActivity>) {
  for (const a of activities) if (!a.salesOnly) for (const b of a.branches) yield* b.rows;
}
export function addIssue(issues: CompensationIssue[], code: string, message: string) {
  if (!issues.some(i => i.code === code && i.message === message)) issues.push(issue(code, message));
}
export async function availableSources(purchaseTitle = false) {
  const sources = purchaseTitle ? [...Object.values(names), ...Object.values(PURCHASE_PRICE_SOURCES)] : Object.values(names);
  const rows = await prisma.$queryRaw<Array<{ name: string; present: boolean }>>`
    select n as name, to_regclass(format('%I.%I', ${config.PGSCHEMA}, n)) is not null as present
    from unnest(${sources}::text[]) n
  `;
  return new Set(rows.filter(r => r.present).map(r => r.name));
}
export async function activityOptions(params: Period, available: Set<string>, activityKey?: string): Promise<CompensationActivityOption[]> {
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
