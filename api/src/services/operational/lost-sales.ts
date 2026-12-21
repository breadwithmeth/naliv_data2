import { prisma } from "../../prisma.js";
import type { ManagementMetricParams } from "../management.js";
import { qualifiedTable, displayStoreName } from "./common.js";

export async function getLostSalesMetrics(params: ManagementMetricParams) {
  const checks = qualifiedTable("document_chek_kkm");
  const checkLines = qualifiedTable("document_chek_kkm_tovary");
  const balances = qualifiedTable("accumulation_register_tovary_na_skladah_balance");
  const warehouses = qualifiedTable("catalog_sklady");
  const stores = qualifiedTable("catalog_magaziny");
  const items = qualifiedTable("catalog_nomenklatura");
  const requestedTo = params.to ?? new Date();
  const [boundaryRow] = await prisma.$queryRaw<Array<{ boundary: Date | null }>>`
    select max(balance_period) as boundary
    from ${balances}
    where balance_period <= ${requestedTo}
  `;
  const snapshotBoundary = boundaryRow?.boundary;
  const to =
    snapshotBoundary && snapshotBoundary < requestedTo
      ? snapshotBoundary
      : requestedTo;
  const from = params.from ?? new Date(to.getTime() - 28 * 86_400_000);
  const analysisDays = Math.max(1, (to.getTime() - from.getTime()) / 86_400_000);

  const rows = await prisma.$queryRaw<
    Array<{
      store_key: string;
      store_name: string | null;
      nomenklatura_key: string;
      item_name: string | null;
      abc_class: "A" | "B";
      revenue: number | null;
      average_daily_revenue: number | null;
      zero_stock_days: bigint | number;
      snapshot_days: bigint | number;
      lost_sales: number | null;
    }>
  >`
    with
    warehouse_map as (
      select ref_key, max(nullif(magazin_key, '')) as magazin_key
      from ${warehouses}
      group by ref_key
    ),
    store_names as (
      select ref_key, max(description) as description
      from ${stores}
      group by ref_key
    ),
    item_names as (
      select ref_key, max(description) as description
      from ${items}
      group by ref_key
    ),
    sales as (
      select
        coalesce(nullif(c.magazin_key, ''), 'Без магазина') as store_key,
        l.nomenklatura_key,
        sum(
          case when coalesce(c.vid_operatsii, '') like '%Возврат%'
              or coalesce(c.vid_operatsii, '') like '%возврат%'
            then -coalesce(l.summa, 0)
            else coalesce(l.summa, 0)
          end
        )::float8 as revenue
      from ${checks} c
      join ${checkLines} l on l."_parent_ref_key" = c.ref_key
      where c.deletion_mark is not true
        and c.posted = true
        and c.date >= ${from}
        and c.date < ${to}
        and l.nomenklatura_key is not null
      group by 1, 2
    ),
    positive_sales as (
      select *, sum(revenue) over (partition by store_key)::float8 as store_revenue
      from sales
      where revenue > 0
    ),
    ranked_sales as (
      select
        *,
        (
          sum(revenue) over (
            partition by store_key
            order by revenue desc, nomenklatura_key
            rows between unbounded preceding and current row
          ) - revenue
        ) / nullif(store_revenue, 0) as share_before
      from positive_sales
    ),
    ab_items as (
      select
        *,
        case when share_before < 0.80 then 'A' else 'B' end as abc_class
      from ranked_sales
      where share_before < 0.95
    ),
    snapshot_days as (
      select distinct balance_period, (balance_period::date - 1) as stock_day
      from ${balances}
      where balance_period >= (${from} + interval '1 day')
        and balance_period <= ${to}
    ),
    daily_stock as (
      select
        b.balance_period,
        coalesce(w.magazin_key, 'Без магазина') as store_key,
        b.nomenklatura_key,
        sum(coalesce(b.kolichestvo_balance, 0))::float8 as qty
      from ${balances} b
      join snapshot_days d on d.balance_period = b.balance_period
      join warehouse_map w on w.ref_key = b.sklad_key
      group by 1, 2, 3
    ),
    item_days as (
      select
        a.store_key,
        a.nomenklatura_key,
        a.abc_class,
        a.revenue,
        d.balance_period,
        coalesce(s.qty, 0)::float8 as qty
      from ab_items a
      cross join snapshot_days d
      left join daily_stock s
        on s.balance_period = d.balance_period
       and s.store_key = a.store_key
       and s.nomenklatura_key = a.nomenklatura_key
    )
    select
      d.store_key,
      sn.description as store_name,
      d.nomenklatura_key,
      i.description as item_name,
      d.abc_class,
      max(d.revenue)::float8 as revenue,
      (max(d.revenue) / ${analysisDays})::float8 as average_daily_revenue,
      count(*) filter (where d.qty <= 0) as zero_stock_days,
      count(*) as snapshot_days,
      (max(d.revenue) / ${analysisDays}
        * count(*) filter (where d.qty <= 0))::float8 as lost_sales
    from item_days d
    left join store_names sn on sn.ref_key = d.store_key
    left join item_names i on i.ref_key = d.nomenklatura_key
    group by d.store_key, sn.description, d.nomenklatura_key, i.description, d.abc_class
    having count(*) filter (where d.qty <= 0) > 0
    order by lost_sales desc
  `;
  const [coverageRow] = await prisma.$queryRaw<
    Array<{ snapshot_days: bigint | number; check_days: bigint | number }>
  >`
    select
      (
        select count(distinct b.balance_period)
        from ${balances} b
        where b.balance_period >= (${from} + interval '1 day')
          and b.balance_period <= ${to}
      ) as snapshot_days,
      (
        select count(distinct c.date::date)
        from ${checks} c
        where c.deletion_mark is not true
          and c.posted = true
          and c.date >= ${from}
          and c.date < ${to}
      ) as check_days
  `;


  const itemRows = rows.map((row) => ({
    storeKey: row.store_key,
    storeName: displayStoreName(row.store_name, row.store_key),
    itemKey: row.nomenklatura_key,
    itemName: row.item_name?.trim() || row.nomenklatura_key,
    abcClass: row.abc_class,
    revenue: Number(row.revenue ?? 0),
    averageDailyRevenue: Number(row.average_daily_revenue ?? 0),
    zeroStockDays: Number(row.zero_stock_days ?? 0),
    snapshotDays: Number(row.snapshot_days ?? 0),
    lostSales: Number(row.lost_sales ?? 0)
  }));
  const snapshotDays = Number(coverageRow?.snapshot_days ?? 0);
  const checkDays = Number(coverageRow?.check_days ?? 0);
  const snapshotCoveragePct = Math.min(
    100,
    (snapshotDays / analysisDays) * 100
  );
  const checkCoveragePct = Math.min(100, (checkDays / analysisDays) * 100);
  const coveragePct = Math.min(snapshotCoveragePct, checkCoveragePct);
  const observedLostSales = itemRows.reduce((sum, row) => sum + row.lostSales, 0);
  const byStore = new Map<
    string,
    { storeName: string; lostSales: number; zeroStockItemDays: number }
  >();
  for (const row of itemRows) {
    const current = byStore.get(row.storeKey) ?? {
      storeName: row.storeName,
      lostSales: 0,
      zeroStockItemDays: 0
    };
    current.lostSales += row.lostSales;
    current.zeroStockItemDays += row.zeroStockDays;
    byStore.set(row.storeKey, current);
  }

  return {
    summary: {
      lostSales: coveragePct >= 90 ? observedLostSales : null,
      observedLostSales,
      zeroStockItemDays: itemRows.reduce(
        (sum, row) => sum + row.zeroStockDays,
        0
      ),
      affectedItemCount: itemRows.length,
      snapshotDays,
      analysisDays,
      checkDays,
      snapshotCoveragePct,
      checkCoveragePct,
      coveragePct,
      status: coveragePct >= 90 ? ("ready" as const) : ("partial" as const)
    },
    stores: [...byStore.entries()]
      .map(([storeKey, row]) => ({ storeKey, ...row }))
      .sort((a, b) => b.lostSales - a.lostSales)
      .slice(0, params.limit),
    items: itemRows.slice(0, params.limit),
    methodology:
      "A/B-позиции — первые 95% положительной выручки точки. Lost Sales = средняя дневная выручка товара × дни с остатком ≤ 0 по ежедневным снимкам."
  };
}
