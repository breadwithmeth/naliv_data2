import { canonicalItemCostsCtes } from "../../lib/cost-sql.js";
import { lossMovementsCtes } from "../../lib/losses-sql.js";
import { prisma } from "../../prisma.js";
import { SalesReportParams, qualifiedTable, displayStoreName, retailReportCte } from "./common.js";

export type IncomeReportParams = SalesReportParams;

export async function getIncomeReport(params: IncomeReportParams) {
  const nomenklaturaTable = qualifiedTable("catalog_nomenklatura");
  const magazinyTable = qualifiedTable("catalog_magaziny");

  type SeriesRow = {
    result_type: "series";
    bucket: Date | null;
    sold_qty: number | null;
    revenue: number | null;
    cost: number | null;
    gross_profit: number | null;
    margin_pct: number | null;
    cost_coverage_pct: number | null;
    unvalued_revenue: number | null;
    date_from: Date | null;
    date_to: Date | null;
  };
  type StoreItemRow = {
    result_type: "store_item";
    magazin_key: string;
    store_description: string | null;
    nomenklatura_key: string;
    item_description: string | null;
    sold_qty: number | null;
    revenue: number | null;
    cost: number | null;
  };

  // All grouping sets consume the same valued lines: neither retail sources
  // nor the canonical cost hierarchy are rerun for the store/item output.
  const rows = await prisma.$queryRaw<Array<SeriesRow | StoreItemRow>>`
    with
    ${retailReportCte(params)},
    ${canonicalItemCostsCtes(params.to)},
    valued_items as (
      select
        date_trunc(${params.period}, ri.sale_at) as bucket,
        ri.sale_at,
        coalesce(ri.magazin_key, 'Без магазина') as magazin_key,
        ri.nomenklatura_key,
        ri.sold_qty,
        ri.line_revenue,
        coalesce(sc.unit_cost, gc.unit_cost, pc.unit_cost) as unit_cost
      from retail_items ri
      left join latest_store_costs sc
        on sc.magazin_key = ri.magazin_key and sc.nomenklatura_key = ri.nomenklatura_key
      left join latest_global_costs gc on gc.nomenklatura_key = ri.nomenklatura_key
      left join purchase_costs_90d pc on pc.nomenklatura_key = ri.nomenklatura_key
    ),
    item_profit as (
      select
        grouping(v.magazin_key) as store_group,
        v.bucket,
        v.magazin_key,
        v.nomenklatura_key,
        coalesce(sum(v.sold_qty), 0)::float8 as sold_qty,
        coalesce(sum(v.line_revenue), 0)::float8 as revenue,
        coalesce(sum(v.sold_qty * coalesce(v.unit_cost, 0)), 0)::float8 as cost,
        coalesce(sum(abs(v.line_revenue)), 0)::float8 as absolute_revenue,
        coalesce(sum(abs(v.line_revenue)) filter (
          where v.unit_cost is null
        ), 0)::float8 as unvalued_revenue,
        min(v.sale_at) as date_from,
        max(v.sale_at) as date_to
      from valued_items v
      group by grouping sets ((v.bucket), (), (v.magazin_key, v.nomenklatura_key))
    ),
    store_names as (
      select ref_key, max(description) as description
      from ${magazinyTable}
      group by ref_key
    ),
    item_names as (
      select ref_key, max(description) as description
      from ${nomenklaturaTable}
      group by ref_key
    )
    select
      case when pp.store_group = 0 then 'store_item' else 'series' end as result_type,
      pp.bucket,
      pp.revenue,
      pp.cost,
      (pp.revenue - pp.cost)::float8 as gross_profit,
      case when pp.revenue > 0
        then ((pp.revenue - pp.cost) / pp.revenue * 100)::float8
        else null
      end as margin_pct,
      case when pp.absolute_revenue > 0
        then ((pp.absolute_revenue - pp.unvalued_revenue) / pp.absolute_revenue * 100)::float8
        else 100
      end as cost_coverage_pct,
      pp.unvalued_revenue,
      pp.date_from,
      pp.date_to,
      pp.magazin_key,
      m.description as store_description,
      pp.nomenklatura_key,
      n.description as item_description,
      pp.sold_qty
    from item_profit pp
    left join store_names m on m.ref_key = pp.magazin_key
    left join item_names n on n.ref_key = pp.nomenklatura_key
    order by pp.store_group desc, pp.bucket asc nulls last, pp.magazin_key, pp.revenue desc, pp.nomenklatura_key
  `;

  // Losses (handbook §1, §6.5, §7 row 3) come from their own documents and are
  // aggregated separately, so the item-level grouping sets stay untouched.
  const lossRows = await prisma.$queryRaw<
    Array<{
      kind: "total" | "bucket" | "store";
      bucket: Date | null;
      store_key: string | null;
      store_description: string | null;
      losses: number | null;
    }>
  >`
    with ${lossMovementsCtes({ from: params.from, to: params.to })},
    by_bucket as (
      select
        date_trunc(${params.period}, movement_date) as bucket,
        (coalesce(sum(writeoffs), 0) - coalesce(sum(surpluses), 0))::float8 as losses
      from loss_movements
      group by 1
    ),
    by_store as (
      select
        store_key,
        (coalesce(sum(writeoffs), 0) - coalesce(sum(surpluses), 0))::float8 as losses
      from loss_movements
      group by 1
    ),
    store_names as (
      select ref_key, max(description) as description
      from ${magazinyTable}
      group by ref_key
    ),
    total as (
      select (coalesce(sum(writeoffs), 0) - coalesce(sum(surpluses), 0))::float8 as losses
      from loss_movements
    )
    select 'total'::text as kind, null::timestamp as bucket, null::text as store_key,
      losses, null::text as store_description from total
    union all
    select 'bucket'::text, bucket, null::text, losses, null::text from by_bucket
    union all
    select 'store'::text, null::timestamp, s.store_key, s.losses, n.description
    from by_store s
    left join store_names n on n.ref_key = s.store_key
  `;

  const totalLosses = Number(
    lossRows.find((row) => row.kind === "total")?.losses ?? 0
  );
  const lossesByBucket: Record<string, number> = {};
  const lossesByStore: Record<string, number> = {};

  const seriesRows = rows.filter((row): row is SeriesRow => row.result_type === "series");
  const storeItemRows = rows.filter((row): row is StoreItemRow => row.result_type === "store_item");

  const summaryRow = seriesRows.find((row) => row.bucket === null);
  const periodRows = new Map<string, SeriesRow | null>();
  for (const row of seriesRows) {
    if (row.bucket) {
      periodRows.set(row.bucket.toISOString(), row);
    }
  }

  // Sales totals still come exclusively from store-item rows. Loss-only stores
  // are seeded with zero sales, without creating artificial product rows.
  // Catalog descriptions use the maximum across rows, matching the SQL.
  const storeRows = new Map<string, { description: string | null; soldQty: number; revenue: number; cost: number }>();
  for (const row of lossRows) {
    if (row.kind === "bucket" && row.bucket) {
      const bucket = row.bucket.toISOString();
      lossesByBucket[bucket] = Number(row.losses ?? 0);
      if (!periodRows.has(bucket)) {
        periodRows.set(bucket, null);
      }
    } else if (row.kind === "store" && row.store_key) {
      lossesByStore[row.store_key] = Number(row.losses ?? 0);
      storeRows.set(row.store_key, {
        description: row.store_description,
        soldQty: 0,
        revenue: 0,
        cost: 0
      });
    }
  }
  const itemRows = new Map<string, { description: string | null; soldQty: number; revenue: number; cost: number }>();
  for (const row of storeItemRows) {
    const store = storeRows.get(row.magazin_key) ?? {
      description: null,
      soldQty: 0,
      revenue: 0,
      cost: 0
    };
    if (row.store_description && (!store.description || row.store_description > store.description)) {
      store.description = row.store_description;
    }
    store.soldQty += Number(row.sold_qty ?? 0);
    store.revenue += Number(row.revenue ?? 0);
    store.cost += Number(row.cost ?? 0);
    storeRows.set(row.magazin_key, store);

    const item = itemRows.get(row.nomenklatura_key) ?? {
      description: null,
      soldQty: 0,
      revenue: 0,
      cost: 0
    };
    if (row.item_description && (!item.description || row.item_description > item.description)) {
      item.description = row.item_description;
    }
    item.soldQty += Number(row.sold_qty ?? 0);
    item.revenue += Number(row.revenue ?? 0);
    item.cost += Number(row.cost ?? 0);
    itemRows.set(row.nomenklatura_key, item);
  }

  const stores = [...storeRows.entries()]
    .sort((a, b) => b[1].revenue - a[1].revenue || a[0].localeCompare(b[0]))
    .map(([key, store]) => {
      const marginPct = store.revenue > 0 ? ((store.revenue - store.cost) / store.revenue) * 100 : null;
      const grossProfit = store.revenue - store.cost;
      const losses = lossesByStore[key] ?? 0;
      const grossProfitAfterLoss = grossProfit - losses;
      return {
        key,
        name: displayStoreName(store.description === null ? key : store.description, key),
        soldQty: store.soldQty,
        revenue: store.revenue,
        cost: store.cost,
        grossProfit,
        marginPct,
        losses,
        grossProfitAfterLoss,
        marginAfterLossPct:
          store.revenue > 0 ? (grossProfitAfterLoss / store.revenue) * 100 : null
      };
    });

  const items = [...itemRows.entries()]
    .sort((a, b) => b[1].revenue - a[1].revenue || a[0].localeCompare(b[0]))
    .map(([key, item]) => {
      const marginPct = item.revenue > 0 ? ((item.revenue - item.cost) / item.revenue) * 100 : null;
      return {
        key,
        name: item.description ?? key,
        soldQty: item.soldQty,
        revenue: item.revenue,
        cost: item.cost,
        grossProfit: item.revenue - item.cost,
        marginPct
      };
    });

  const summaryRevenue = Number(summaryRow?.revenue ?? 0);
  const summaryCost = Number(summaryRow?.cost ?? 0);
  const summaryGrossProfit = summaryRevenue - summaryCost;
  const summaryGrossProfitAfterLoss = summaryGrossProfit - totalLosses;

  return {
    period: params.period,
    summary: {
      dateFrom: summaryRow?.date_from?.toISOString() ?? null,
      dateTo: summaryRow?.date_to?.toISOString() ?? null,
      soldQty: Number(summaryRow?.sold_qty ?? 0),
      revenue: summaryRevenue,
      cost: summaryCost,
      grossProfit: summaryGrossProfit,
      marginPct: summaryRow?.margin_pct ?? null,
      losses: totalLosses,
      grossProfitAfterLoss: summaryGrossProfitAfterLoss,
      marginAfterLossPct:
        summaryRevenue > 0
          ? (summaryGrossProfitAfterLoss / summaryRevenue) * 100
          : null,
      costCoveragePct: Number(summaryRow?.cost_coverage_pct ?? 100),
      unvaluedRevenue: Number(summaryRow?.unvalued_revenue ?? 0)
    },
    incomeSeries: [...periodRows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([bucket, row]) => {
      const revenue = Number(row?.revenue ?? 0);
      const cost = Number(row?.cost ?? 0);
      const grossProfit = revenue - cost;
      const losses = lossesByBucket[bucket] ?? 0;
      const grossProfitAfterLoss = grossProfit - losses;
      return {
        bucket,
        soldQty: Number(row?.sold_qty ?? 0),
        revenue,
        cost,
        grossProfit,
        marginPct: row?.margin_pct ?? null,
        losses,
        grossProfitAfterLoss,
        marginAfterLossPct:
          revenue > 0 ? (grossProfitAfterLoss / revenue) * 100 : null,
        costCoveragePct: Number(row?.cost_coverage_pct ?? 100)
      };
    }),
    stores,
    items,
    storeItems: storeItemRows.map((row) => {
      const revenue = Number(row.revenue ?? 0);
      const cost = Number(row.cost ?? 0);
      return {
        storeKey: row.magazin_key,
        storeName: displayStoreName(
          row.store_description === null ? row.magazin_key : row.store_description,
          row.magazin_key
        ),
        itemKey: row.nomenklatura_key,
        itemName: row.item_description ?? row.nomenklatura_key,
        soldQty: Number(row.sold_qty ?? 0),
        revenue,
        cost,
        grossProfit: revenue - cost,
        marginPct: revenue > 0 ? ((revenue - cost) / revenue) * 100 : null
      };
    })
  };
}
