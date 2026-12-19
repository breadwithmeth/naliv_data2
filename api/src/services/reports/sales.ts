import { prisma } from "../../prisma.js";
import { SalesReportParams, qualifiedTable, retailReportFilters, checksCte, displayStoreName } from "./common.js";

export async function getSalesReport(params: SalesReportParams) {
  type SeriesRow = {
    result_type: "series";
    bucket: Date | null;
    gross_revenue: number | null;
    returns: number | null;
    revenue: number | null;
    order_count: bigint | number;
    return_count: bigint | number;
    avg_check: number | null;
    avg_items_per_check: number | null;
    date_from: Date | null;
    date_to: Date | null;
    report_count: bigint | number;
    covered_day_count: bigint | number;
    check_count: bigint | number;
    linked_check_count: bigint | number;
    retail_report_revenue: number | null;
    report_days: bigint | number;
  };
  type HeatmapRow = {
    result_type: "heatmap";
    sale_day: Date;
    store_key: string;
    store_name: string | null;
    hour: number;
    revenue: number | null;
    order_count: bigint | number;
  };
  type CompositionRow = {
    result_type: "composition";
    item_key: string;
    item_name: string | null;
    quantity: number | null;
    revenue: number | null;
    check_count: bigint | number;
  };

  // The receipt headers and their lines are selected once for every output.
  // Header revenue still drives series/heatmaps; composition uses line revenue.
  const rows = await prisma.$queryRaw<Array<SeriesRow | HeatmapRow | CompositionRow>>`
    ${checksCte(params)},
    sales_series as (
      select
        date_trunc(${params.period}, sale_at) as bucket,
        coalesce(sum(gross_revenue), 0)::float8 as gross_revenue,
        coalesce(sum(return_amount), 0)::float8 as returns,
        coalesce(sum(revenue), 0)::float8 as revenue,
        count(*) filter (where not is_return) as order_count,
        count(*) filter (where is_return) as return_count,
        coalesce(
          sum(item_quantity) / nullif(count(*) filter (where not is_return), 0),
          0
        )::float8 as avg_items_per_check,
        min(sale_at) as date_from,
        max(sale_at) as date_to,
        count(distinct retail_report_key) filter (where retail_report_key is not null) as report_count,
        count(distinct sale_at::date) as covered_day_count,
        count(*) as check_count,
        count(*) filter (where retail_report_key is not null) as linked_check_count
      from checks
      group by grouping sets ((1), ())
    ),
    retail_reports as (
      select
        date_trunc(${params.period}, r.date) as bucket,
        coalesce(sum(coalesce(r.summa_dokumenta, 0) - coalesce(r.summa_vozvratov, 0)), 0)::float8
          as revenue,
        count(distinct date_trunc('day', r.date)) as report_days
      from ${qualifiedTable("document_otchet_o_roznichnyh_prodazhah")} r
      where ${retailReportFilters(params)}
      group by grouping sets ((1), ())
    ),
    store_totals as (
      select store_key, sum(revenue)::float8 as revenue
      from checks
      group by store_key
      order by revenue desc, store_key
      limit ${params.storeLimit}
    ),
    store_names as (
      select ref_key, max(description) as description
      from ${qualifiedTable("catalog_magaziny")}
      group by ref_key
    ),
    heatmap as (
      select
        date_trunc('day', c.sale_at) as sale_day,
        c.store_key,
        coalesce(nullif(max(m.description), ''), c.store_key) as store_name,
        extract(hour from c.sale_at)::int as hour,
        coalesce(sum(c.revenue), 0)::float8 as revenue,
        count(*) filter (where not c.is_return) as order_count
      from checks c
      join store_totals st on st.store_key = c.store_key
      left join store_names m on m.ref_key = c.store_key
      group by date_trunc('day', c.sale_at), c.store_key, extract(hour from c.sale_at)::int
    ),
    item_names as (
      select ref_key, max(description) as description
      from ${qualifiedTable("catalog_nomenklatura")}
      group by ref_key
    ),
    composition as (
      select
        l.nomenklatura_key as item_key,
        n.description as item_name,
        sum(l.quantity)::float8 as quantity,
        sum(l.revenue)::float8 as revenue,
        count(distinct l.ref_key) filter (where not l.is_return) as check_count
      from selected_check_items l
      left join item_names n on n.ref_key = l.nomenklatura_key
      where l.nomenklatura_key is not null
      group by l.nomenklatura_key, n.description
      order by revenue desc, l.nomenklatura_key
      limit 30
    )
    select
      'series' as result_type,
      s.bucket, s.gross_revenue, s.returns, s.revenue,
      s.order_count, s.return_count, null::float8 as avg_check, s.avg_items_per_check,
      s.date_from, s.date_to, s.report_count, s.covered_day_count,
      s.check_count, s.linked_check_count,
      r.revenue as retail_report_revenue, r.report_days,
      null::timestamp as sale_day, null::text as store_key,
      null::text as store_name, null::int as hour,
      null::text as item_key, null::text as item_name, null::float8 as quantity
    from sales_series s
    left join retail_reports r on r.bucket is not distinct from s.bucket
    union all
    select
      'heatmap',
      null, null, null, h.revenue,
      h.order_count, null, null, null,
      null, null, null, null, null, null, null, null,
      h.sale_day, h.store_key, h.store_name, h.hour,
      null, null, null
    from heatmap h
    union all
    select
      'composition',
      null, null, null, c.revenue,
      null, null, null, null,
      null, null, null, null, c.check_count, null, null, null,
      null, null, null, null,
      c.item_key, c.item_name, c.quantity
    from composition c
    order by result_type, bucket asc nulls last, sale_day, store_key, hour, revenue desc, item_key
  `;

  const seriesRows = rows.filter((row): row is SeriesRow => row.result_type === "series");
  const heatmapRows = rows.filter((row): row is HeatmapRow => row.result_type === "heatmap");
  const compositionRows = rows.filter((row): row is CompositionRow => row.result_type === "composition");

  const summaryRow = seriesRows.find((row) => row.bucket === null);
  const periodRows = seriesRows.filter((row) => row.bucket !== null);
  const reconciliationRow = summaryRow;
  const checkRevenue = Number(reconciliationRow?.revenue ?? 0);
  const retailReportRevenue = Number(
    reconciliationRow?.retail_report_revenue ?? 0
  );
  const loadedCheckCount = Number(reconciliationRow?.check_count ?? 0);
  const linkedCheckCount = Number(reconciliationRow?.linked_check_count ?? 0);
  const now = new Date();
  const today = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const coverageEnd = params.to && params.to < today ? params.to : today;
  const expectedDays = params.from
    ? Math.max(1, (coverageEnd.getTime() - params.from.getTime()) / 86_400_000)
    : null;
  const coveredDays = Number(summaryRow?.covered_day_count ?? 0);
  const checkCoveragePct =
    expectedDays === null ? null : Math.min(100, (coveredDays / expectedDays) * 100);
  const retailReportDays = Number(reconciliationRow?.report_days ?? 0);
  // Compare like with like: the share of check days that also have a retail
  // report day. An empty retail-report window must never read as "report
  // revenue 0", so the difference is withheld until both sources overlap.
  const retailReportCoveragePct =
    coveredDays > 0 ? Math.min(100, (retailReportDays / coveredDays) * 100) : 0;
  const reconciliationComparable =
    loadedCheckCount > 0 && coveredDays > 0 && retailReportCoveragePct >= 80;

  const DAY_MS = 86_400_000;
  /**
   * Справочник метрик 6.2: «Средний чек = Выручка ÷ Число чеков»,
   * «Число чеков = Чеки продажи − Чеки возврата». Выручка — официальная
   * выручка карточки 6.1 (отчёты розницы минус возвраты). Показ подавляется,
   * если чеки или отчёты покрывают менее 90 % периода.
   */
  function averageCheck(row: SeriesRow): number | null {
    const revenue = row.retail_report_revenue;
    const netChecks = Number(row.order_count ?? 0) - Number(row.return_count ?? 0);
    if (revenue === null || netChecks <= 0) {
      return null;
    }
    let expected = expectedDays;
    if (row.bucket !== null) {
      const start = params.from && params.from > row.bucket ? params.from : row.bucket;
      const end = new Date(row.bucket);
      if (params.period === "month") {
        end.setUTCMonth(end.getUTCMonth() + 1);
      } else if (params.period === "week") {
        end.setUTCDate(end.getUTCDate() + 7);
      } else {
        end.setUTCDate(end.getUTCDate() + 1);
      }
      const windowEnd = coverageEnd < end ? coverageEnd : end;
      expected = Math.max(0, (windowEnd.getTime() - start.getTime()) / DAY_MS);
    }
    if (expected === null || expected <= 0) {
      return null;
    }
    const checkCoverage = Math.min(
      100,
      (Number(row.covered_day_count ?? 0) / expected) * 100
    );
    const reportCoverage = Math.min(
      100,
      (Number(row.report_days ?? 0) / expected) * 100
    );
    if (checkCoverage < 90 || reportCoverage < 90) {
      return null;
    }
    return revenue / netChecks;
  }

  const maxHeatRevenue = Math.max(
    ...heatmapRows.map((row) => Number(row.revenue ?? 0)),
    0
  );
  const heatmapDays = Array.from(
    new Set(heatmapRows.map((row) => row.sale_day.toISOString()))
  ).sort();

  // Per-store revenue and order counts are exact sums of that store's heatmap
  // cells, so the separate store_totals + catalog join scan adds nothing.
  const storeRows = new Map<string, { name: string; revenue: number; orderCount: number }>();
  for (const row of heatmapRows) {
    const store = storeRows.get(row.store_key) ?? {
      name: row.store_name ?? row.store_key,
      revenue: 0,
      orderCount: 0
    };
    store.revenue += Number(row.revenue ?? 0);
    store.orderCount += Number(row.order_count ?? 0);
    storeRows.set(row.store_key, store);
  }
  const stores = [...storeRows.entries()]
    .sort((a, b) => b[1].revenue - a[1].revenue)
    .map(([storeKey, store]) => ({
      key: storeKey,
      name: displayStoreName(store.name, storeKey),
      revenue: store.revenue,
      orderCount: store.orderCount
    }));

  return {
    period: params.period,
    summary: {
      dateFrom: summaryRow?.date_from?.toISOString() ?? null,
      dateTo: summaryRow?.date_to?.toISOString() ?? null,
      grossRevenue: Number(summaryRow?.gross_revenue ?? 0),
      returns: Number(summaryRow?.returns ?? 0),
      revenue: Number(summaryRow?.revenue ?? 0),
      orderCount: Number(summaryRow?.order_count ?? 0),
      returnCount: Number(summaryRow?.return_count ?? 0),
      avgCheck: summaryRow ? averageCheck(summaryRow) : null,
      avgItemsPerCheck: Number(summaryRow?.avg_items_per_check ?? 0),
      reportCount: Number(summaryRow?.report_count ?? 0),
      coveredDays,
      expectedDays,
      checkCoveragePct,
      checkStatus:
        loadedCheckCount > 0 &&
        (checkCoveragePct === null || checkCoveragePct >= 90)
          ? "ready"
          : "partial"
    },
    revenueSeries: periodRows.map((row) => ({
      bucket: row.bucket!.toISOString(),
      grossRevenue: Number(row.gross_revenue ?? 0),
      returns: Number(row.returns ?? 0),
      revenue: Number(row.revenue ?? 0),
      orderCount: Number(row.order_count ?? 0),
      returnCount: Number(row.return_count ?? 0),
      avgCheck: averageCheck(row),
      avgItemsPerCheck: Number(row.avg_items_per_check ?? 0)
    })),
    composition: compositionRows.map((row) => {
      const checkCount = Number(row.check_count ?? 0);
      return {
        itemKey: row.item_key,
        itemName: row.item_name?.trim() || row.item_key,
        quantity: Number(row.quantity ?? 0),
        revenue: Number(row.revenue ?? 0),
        checkCount,
        checkSharePct:
          Number(summaryRow?.order_count ?? 0) > 0
            ? (checkCount / Number(summaryRow?.order_count ?? 0)) * 100
            : 0
      };
    }),
    heatmap: {
      days: heatmapDays,
      hours: Array.from({ length: 24 }, (_value, hour) => hour),
      stores,
      cells: heatmapRows.map((row) => ({
        day: row.sale_day.toISOString(),
        storeKey: row.store_key,
        hour: row.hour,
        revenue: Number(row.revenue ?? 0),
        orderCount: Number(row.order_count ?? 0),
        intensity:
          maxHeatRevenue > 0 ? Number(row.revenue ?? 0) / maxHeatRevenue : 0
      }))
    },
    reconciliation: {
      checkRevenue,
      retailReportRevenue,
      difference: reconciliationComparable
        ? checkRevenue - retailReportRevenue
        : null,
      comparable: reconciliationComparable,
      retailReportDays,
      retailReportCoveragePct,
      linkedCheckCount,
      loadedCheckCount,
      linkedCheckPct:
        loadedCheckCount > 0 ? (linkedCheckCount / loadedCheckCount) * 100 : 0
    },
    source: "Document_ЧекККМ"
  };
}

// --------------- Income (Gross Profit & Margin) ---------------
