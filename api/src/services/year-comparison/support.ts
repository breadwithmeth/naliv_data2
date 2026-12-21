import { Prisma } from "@prisma/client";
import { config } from "../../config.js";
import { canonicalItemCostsCtes } from "../../lib/cost-sql.js";
import { businessToday } from "../reload-readiness.js";
import type { ReloadCoverage } from "../reload-readiness.js";
import { type ComparisonPeriod, type DateWindow, previousCalendarYear, type YearComparisonReport, type YearComparisonOptions, reloadReader } from "./types.js";

export function table(name: string) {
  return Prisma.raw(`"${config.PGSCHEMA.replaceAll('"', '""')}"."${name}"`);
}

export function costsForWindow(period: ComparisonPeriod, to: string) {
  return Prisma.sql`
    with ${canonicalItemCostsCtes(new Date(`${to}T00:00:00Z`))}
    select p.period, p.store_key, p.item_key,
      coalesce(l.unit_cost, d.unit_cost, g.unit_cost, b.unit_cost)::numeric as unit_cost,
      case when l.unit_cost is not null then 'live-store-register'
        when d.unit_cost is not null then 'store-cost-document'
        when g.unit_cost is not null then 'global-cost-document'
        when b.unit_cost is not null then 'purchase-90d' else 'unavailable' end as source
    from item_pair_facts p
    left join live_store_costs l on l.magazin_key = p.store_key and l.nomenklatura_key = p.item_key and p.item_key <> ''
    left join document_store_costs d on d.magazin_key = p.store_key and d.nomenklatura_key = p.item_key and p.item_key <> ''
    left join latest_global_costs g on g.nomenklatura_key = p.item_key and p.item_key <> ''
    left join purchase_costs_90d b on b.nomenklatura_key = p.item_key and p.item_key <> ''
    where p.period = ${period}
  `;
}

// Some source databases use C collation, whose case folding is ASCII-only.
// Keep outlet/category/operation normalization independent of server locale.
export function russianLower(expression: Prisma.Sql) {
  return Prisma.sql`translate(lower(${expression}),
    'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
    'абвгдеёжзийклмнопрстуфхцчшщъыьэюя')`;
}

/** The same certification gate is used before report reads and warm cache hits. */
export async function certifyYearComparisonReload(
  input: DateWindow, options: Pick<YearComparisonOptions, "reloadReader"> = {}
): Promise<{ periods: YearComparisonReport["periods"]; coverage: Record<ComparisonPeriod, ReloadCoverage> }> {
  const periods = {
    current: { from: input.from, to: input.to },
    previous: { from: previousCalendarYear(input.from), to: previousCalendarYear(input.to) }
  };
  const reader = options.reloadReader ?? reloadReader;
  const [current, previous, readiness] = await Promise.all([
    reader.evaluateReloadCoverage("receipts", {
      from: new Date(`${periods.current.from}T00:00:00Z`), to: new Date(`${periods.current.to}T00:00:00Z`)
    }),
    periods.previous.from === periods.previous.to
      ? Promise.resolve<ReloadCoverage>({
        status: "unavailable", requestedFrom: periods.previous.from, requestedToExclusive: periods.previous.to,
        verifiedThrough: null, reason: null
      })
      : reader.evaluateReloadCoverage("receipts", {
        from: new Date(`${periods.previous.from}T00:00:00Z`), to: new Date(`${periods.previous.to}T00:00:00Z`)
      }),
    reader.getReloadReadiness()
  ]);
  if (readiness.from && readiness.toExclusive && readiness.status !== "blocked" && readiness.status !== "needs_preparation") {
    // Guard only closed recovery days. The financial query and its cost
    // boundaries always retain the original, independently shifted windows.
    const guardFrom = periods.current.from > readiness.from ? periods.current.from : readiness.from;
    const horizonTo = periods.current.to < readiness.toExclusive ? periods.current.to : readiness.toExclusive;
    const today = businessToday();
    const guardTo = horizonTo < today ? horizonTo : today;
    if (guardFrom < guardTo) {
      await reader.assertReloadReady({
        kind: "receipts", from: new Date(`${guardFrom}T00:00:00Z`), to: new Date(`${guardTo}T00:00:00Z`)
      });
    }
  } else {
    // Missing ledger/binding evidence must fail closed, not expose raw facts.
    await reader.assertReloadReady({
      kind: "receipts", from: new Date(`${periods.current.from}T00:00:00Z`), to: new Date(`${periods.current.to}T00:00:00Z`)
    });
  }
  return { periods, coverage: { current, previous } };
}

/** One statement keeps dates, receipts, catalogs, costing and both windows on the same snapshot. */
