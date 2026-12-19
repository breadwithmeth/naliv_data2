import type { PrismaClient } from "@prisma/client";
import type { Args } from "./args.js";
import { buildRuleSql } from "./rule-sql.js";

export type PerPromotionRow = {
  promo_key: string;
  promo_name: string | null;
  promo_number: string | null;
  report_count: bigint;
  line_count: bigint;
  item_count: bigint;
  quantity: number;
  revenue: number;
  list_revenue: number;
  discount_pct: number;
};

export type TotalsRow = {
  report_count: bigint;
  line_count: bigint;
  item_count: bigint;
  store_count: bigint;
  promotion_count: bigint;
  quantity: number;
  revenue: number;
  list_revenue: number;
};

export type LineRow = {
  line_id: bigint;
  document_date: Date;
  report_key: string;
  store_key: string;
  item_key: string;
  quantity: number;
  revenue: number;
  list_revenue: number;
  implied_pct: number;
  promo_key: string;
  rule_pct: number;
};

export type NearMissRow = {
  line_id: bigint;
  document_date: Date;
  store_key: string;
  item_key: string;
  promo_key: string;
  rule_pct: number;
  implied_pct: number;
  deviation: number;
  near_miss_count: bigint;
};

export const round = (value: number, digits = 4) => Number(value.toFixed(digits));

export function createLoaders(prisma: Pick<PrismaClient, "$queryRawUnsafe">, schema: string, args: Args) {
  const ruleSql = buildRuleSql(schema);

  async function loadPerPromotion(): Promise<PerPromotionRow[]> {
    return prisma.$queryRawUnsafe<PerPromotionRow[]>(
      `with ${ruleSql}
       select
         m.promo_key,
         max(p.naimenovanie_aktsii) as promo_name,
         max(p.number) as promo_number,
         count(distinct m.report_key) as report_count,
         count(*) as line_count,
         count(distinct m.item_key) as item_count,
         coalesce(sum(m.quantity), 0)::float8 as quantity,
         coalesce(sum(m.revenue), 0)::float8 as revenue,
         coalesce(sum(m.list_revenue), 0)::float8 as list_revenue,
         max(m.pct)::float8 as discount_pct
       from matched m
       join promo p on p.ref_key = m.promo_key
       group by m.promo_key
       order by revenue desc`,
      args.from,
      args.to,
      args.tolerance
    );
  }

  async function loadTotals(): Promise<TotalsRow> {
    const rows = await prisma.$queryRawUnsafe<TotalsRow[]>(
      `with ${ruleSql}
       select
         count(distinct m.report_key) as report_count,
         count(*) as line_count,
         count(distinct m.item_key) as item_count,
         count(distinct m.store_key) as store_count,
         count(distinct m.promo_key) as promotion_count,
         coalesce(sum(m.quantity), 0)::float8 as quantity,
         coalesce(sum(m.revenue), 0)::float8 as revenue,
         coalesce(sum(m.list_revenue), 0)::float8 as list_revenue
       from matched m`,
      args.from,
      args.to,
      args.tolerance
    );
    const first = rows[0];
    if (!first) {
      throw new Error("Агрегат по строкам не вернул ни одной строки.");
    }
    return first;
  }

  async function loadLines(): Promise<LineRow[]> {
    return prisma.$queryRawUnsafe<LineRow[]>(
      `with ${ruleSql}
       select
         m.line_id,
         m.document_date,
         m.report_key,
         m.store_key,
         m.item_key,
         m.quantity,
         m.revenue,
         m.list_revenue,
         (1 - m.revenue / m.list_revenue) * 100 as implied_pct,
         m.promo_key,
         m.pct as rule_pct
       from matched m
       order by m.document_date, m.line_id
       limit $4`,
      args.from,
      args.to,
      args.tolerance,
      args.lineLimit
    );
  }

  // Lines that almost matched: their closest rule percentage sits just outside
  // the tolerance. They are the population the tolerance choice can silently drop.
  // The report counts the promotions whose own document period overlaps the
  // requested range, not the ones that produced sales; a promotion without
  // start or end date overlaps everything.
  async function loadPeriodPromotionCount(): Promise<number> {
    const rows = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `with ${ruleSql}
       select count(distinct r.promo_key) as n
       from rule r
       join promo p on p.ref_key = r.promo_key
       where coalesce(not (p.data_nachala_deystviya::date >= $2::date), true)
         and coalesce(not (p.data_okonchaniya_deystviya::date <= $1::date), true)`,
      args.from,
      args.to,
      args.tolerance
    );
    return Number(rows[0]?.n ?? 0);
  }

  async function loadNearMisses(limit = 50): Promise<NearMissRow[]> {
    return prisma.$queryRawUnsafe<NearMissRow[]>(
      `with ${ruleSql},
       candidate as (
         select
           l.line_id, l.document_date, l.store_key, l.item_key,
           (1 - l.revenue / l.list_revenue) * 100 as implied_pct,
           picked.promo_key, picked.pct as rule_pct, picked.deviation
         from line l
         cross join lateral (
           select r.promo_key, r.pct, abs((1 - l.revenue / l.list_revenue) * 100 - r.pct) as deviation
           from rule r
           join rule_store rs
             on rs.promo_key = r.promo_key and rs.discount_key = r.discount_key
            and rs.store_key = l.store_key
           join rule_item ri
             on ri.promo_key = r.promo_key and ri.discount_key = r.discount_key
            and ri.item_key = l.item_key
           where l.document_date >= r.window_start
             and l.document_date < r.window_end
             and abs((1 - l.revenue / l.list_revenue) * 100 - r.pct) <= $3 + 0.5
           order by deviation, r.pct desc, r.promo_key
           limit 1
         ) picked
       )
       select *, count(*) over () as near_miss_count
       from candidate
       where deviation > $3 and deviation <= $3 + 0.5
       order by deviation desc
       limit $4`,
      args.from,
      args.to,
      args.tolerance,
      limit
    );
  }

  return { loadPerPromotion, loadTotals, loadLines, loadPeriodPromotionCount, loadNearMisses };
}
