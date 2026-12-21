import { Prisma } from "@prisma/client";
import { config } from "../../config.js";
import { canonicalItemCostsCtes } from "../../lib/cost-sql.js";
import { prisma } from "../../prisma.js";
import { ManagementMetricParams, qualifiedTable, dateFilters, storeName } from "./common.js";

export async function getStoreStockMetrics(params: ManagementMetricParams) {
  const balances = qualifiedTable("accumulation_register_tovary_na_skladah_balance");
  const warehouses = qualifiedTable("catalog_sklady");
  const stores = qualifiedTable("catalog_magaziny");

  const rows = await prisma.$queryRaw<
    Array<{
      store_key: string;
      store_name: string | null;
      snapshot_at: Date | null;
      warehouse_count: bigint | number;
      item_count: bigint | number;
      stock_qty: number | null;
      reserved_qty: number | null;
      available_qty: number | null;
      stock_cost: number | null;
      unvalued_qty: number | null;
      negative_stock_qty: number | null;
      valued_item_count: bigint | number;
    }>
  >`
    with
    ${canonicalItemCostsCtes(params.to)},
    balance_snapshot as (
      select max(balance_period) as snapshot_at
      from ${balances}
      where balance_period is not null
        ${params.to ? Prisma.sql`and balance_period < ${params.to}` : Prisma.empty}
    ),
    latest_balances as (
      select
        b.nomenklatura_key,
        b.sklad_key,
        b.balance_period,
        coalesce(b.kolichestvo_balance, 0)::float8 as stock_qty,
        coalesce(b.rezerv_balance, 0)::float8 as reserved_qty
      from ${balances} b
      join balance_snapshot s on s.snapshot_at = b.balance_period
    ),
    store_names as (
      select ref_key, max(description) as description
      from ${stores}
      group by ref_key
    )
    select
      coalesce(nullif(w.magazin_key, ''), 'Без магазина') as store_key,
      n.description as store_name,
      max(b.balance_period) as snapshot_at,
      count(distinct b.sklad_key) as warehouse_count,
      count(distinct b.nomenklatura_key) as item_count,
      sum(greatest(b.stock_qty, 0))::float8 as stock_qty,
      sum(greatest(b.reserved_qty, 0))::float8 as reserved_qty,
      sum(greatest(greatest(b.stock_qty, 0) - greatest(b.reserved_qty, 0), 0))::float8 as available_qty,
      sum(
        greatest(b.stock_qty, 0) * coalesce(sc.unit_cost, gc.unit_cost, pc.unit_cost, 0)
      )::float8 as stock_cost,
      sum(abs(b.stock_qty)) filter (
        where b.stock_qty > 0
          and coalesce(sc.unit_cost, gc.unit_cost, pc.unit_cost) is null
      )::float8 as unvalued_qty,
      sum(-least(b.stock_qty, 0))::float8 as negative_stock_qty,
      count(distinct b.nomenklatura_key) filter (
        where coalesce(sc.unit_cost, gc.unit_cost, pc.unit_cost) is not null
      ) as valued_item_count
    from latest_balances b
    join ${warehouses} w on w.ref_key = b.sklad_key
    left join store_names n on n.ref_key = w.magazin_key
    left join latest_store_costs sc
      on sc.magazin_key = w.magazin_key and sc.nomenklatura_key = b.nomenklatura_key
    left join latest_global_costs gc on gc.nomenklatura_key = b.nomenklatura_key
    left join purchase_costs_90d pc on pc.nomenklatura_key = b.nomenklatura_key
    where b.stock_qty <> 0 or b.reserved_qty <> 0
    group by 1, 2
    order by stock_cost desc
  `;

  const storesResult = rows.map((row) => {
    const itemCount = Number(row.item_count ?? 0);
    const valuedItemCount = Number(row.valued_item_count ?? 0);
    return {
      storeKey: row.store_key,
      storeName: storeName(row.store_name, row.store_key),
      snapshotAt: row.snapshot_at?.toISOString() ?? null,
      warehouseCount: Number(row.warehouse_count ?? 0),
      itemCount,
      stockQty: Number(row.stock_qty ?? 0),
      reservedQty: Number(row.reserved_qty ?? 0),
      availableQty: Number(row.available_qty ?? 0),
      stockCost: Number(row.stock_cost ?? 0),
      unvaluedQty: Number(row.unvalued_qty ?? 0),
      negativeStockQty: Number(row.negative_stock_qty ?? 0),
      costCoveragePct: itemCount > 0 ? (valuedItemCount / itemCount) * 100 : 100
    };
  });
  const summary = storesResult.reduce(
    (acc, row) => {
      acc.stockQty += row.stockQty;
      acc.reservedQty += row.reservedQty;
      acc.availableQty += row.availableQty;
      acc.stockCost += row.stockCost;
      acc.unvaluedQty += row.unvaluedQty;
      acc.negativeStockQty += row.negativeStockQty;
      acc.itemCount += row.itemCount;
      acc.valuedItemCount += row.itemCount * row.costCoveragePct / 100;
      if (row.snapshotAt && (!acc.snapshotAt || row.snapshotAt > acc.snapshotAt)) {
        acc.snapshotAt = row.snapshotAt;
      }
      return acc;
    },
    {
      stockQty: 0,
      reservedQty: 0,
      availableQty: 0,
      stockCost: 0,
      unvaluedQty: 0,
      negativeStockQty: 0,
      itemCount: 0,
      valuedItemCount: 0,
      snapshotAt: null as string | null
    }
  );

  return {
    summary: {
      ...summary,
      costCoveragePct:
        summary.itemCount > 0 ? (summary.valuedItemCount / summary.itemCount) * 100 : 100
    },
    stores: storesResult.slice(0, params.limit)
  };
}

export async function getSourceHealth(params: ManagementMetricParams) {
  const checks = qualifiedTable("document_chek_kkm");
  const stores = qualifiedTable("catalog_magaziny");
  const timesheets = qualifiedTable("document_tabel_ucheta_rabochego_vremeni");
  const payroll = qualifiedTable("document_zarplata_k_vyplate_organizatsiy");
  const salesDocuments = qualifiedTable("document_otchet_o_roznichnyh_prodazhah");
  const salesLines = qualifiedTable("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = qualifiedTable("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
  const organizations = qualifiedTable("catalog_organizatsii");
  // Eligibility is applied once below; these aggregate filters need only the
  // date window, allowing the partial covering receipt index to serve them.
  const checkDateFilters: Prisma.Sql[] = [Prisma.sql`c.date is not null`];
  if (params.from) checkDateFilters.push(Prisma.sql`c.date >= ${params.from}`);
  if (params.to) checkDateFilters.push(Prisma.sql`c.date < ${params.to}`);
  const checkWindow = Prisma.join(checkDateFilters, " and ");

  const [row] = await prisma.$queryRaw<
    Array<{
      check_count: bigint | number;
      check_from: Date | null;
      check_to: Date | null;
      selected_check_count: bigint | number;
      selected_check_days: bigint | number;
      store_count: bigint | number;
      stores_with_area: bigint | number;
      timesheet_count: bigint | number;
      payroll_count: bigint | number;
      bank_table_count: bigint | number;
      bazza_revenue: number | null;
      sales_vat: number | null;
      sales_line_count: bigint | number;
      vat_line_count: bigint | number;
      gross_header_revenue: number | null;
      gross_line_revenue: number | null;
      header_returns: number | null;
      line_returns: number | null;
    }>
  >`
    with check_totals as (
      select
        count(*) as check_count,
        min(c.date) as check_from,
        max(c.date) as check_to,
        count(*) filter (where ${checkWindow}) as selected_check_count,
        count(distinct c.date::date) filter (where ${checkWindow}) as selected_check_days
      from ${checks} c
      where c.deletion_mark is not true and c.posted = true
    ),
    store_totals as (
      select
        count(*) as store_count,
        count(*) filter (where s.ploschad_torgovogo_zala > 0) as stores_with_area
      from ${stores} s
      where s.deletion_mark is not true
    ),
    selected_sales_documents as materialized (
      select d.ref_key, d.organizatsiya_key, d.summa_dokumenta, d.summa_vozvratov
      from ${salesDocuments} d
      where ${dateFilters("d", params)}
    ),
    sales_header_totals as (
      select
        coalesce(sum(d.summa_dokumenta), 0)::float8 as gross_header_revenue,
        coalesce(sum(d.summa_vozvratov), 0)::float8 as header_returns
      from selected_sales_documents d
    ),
    bazza_totals as (
      select coalesce(sum(d.summa_dokumenta), 0)::float8 as bazza_revenue
      from selected_sales_documents d
      join ${organizations} o on o.ref_key = d.organizatsiya_key
      where o.description ilike '%BaZZa%'
    ),
    sales_line_totals as (
      select
        coalesce(sum(l.sales_vat), 0)::float8 as sales_vat,
        coalesce(sum(l.sales_line_count), 0)::bigint as sales_line_count,
        coalesce(sum(l.vat_line_count), 0)::bigint as vat_line_count,
        coalesce(sum(l.gross_line_revenue), 0)::float8 as gross_line_revenue
      from selected_sales_documents d
      -- Aggregate only each selected parent's lines. A broad merge join can
      -- otherwise read most of the randomly ordered raw-line heap for a month.
      cross join lateral (
        select
          sum(l.summa_nds) as sales_vat,
          count(*) as sales_line_count,
          count(*) filter (where abs(coalesce(l.summa_nds, 0)) > 0.000001) as vat_line_count,
          sum(l.summa) as gross_line_revenue
        from ${salesLines} l
        where l."_parent_ref_key" = d.ref_key
      ) l
    ),
    return_line_totals as (
      select coalesce(sum(l.summa), 0)::float8 as line_returns
      from ${returnLines} l
      join selected_sales_documents d on d.ref_key = l."_parent_ref_key"
    )
    select
      c.check_count,
      c.check_from,
      c.check_to,
      c.selected_check_count,
      c.selected_check_days,
      s.store_count,
      s.stores_with_area,
      (select count(*) from ${timesheets} t where ${dateFilters("t", params)}) as timesheet_count,
      (select count(*) from ${payroll} p where ${dateFilters("p", params)}) as payroll_count,
      (select count(*) from information_schema.tables t
        where t.table_schema = ${config.PGSCHEMA}
          and (t.table_name ilike '%raschetnogo_scheta%' or t.table_name ilike '%bankovskaya_vypiska%')) as bank_table_count,
      b.bazza_revenue,
      l.sales_vat,
      l.sales_line_count,
      l.vat_line_count,
      h.gross_header_revenue,
      l.gross_line_revenue,
      h.header_returns,
      r.line_returns
    from check_totals c
    cross join store_totals s
    cross join sales_header_totals h
    cross join bazza_totals b
    cross join sales_line_totals l
    cross join return_line_totals r
  `;

  const data = {
    checks: {
      count: Number(row?.check_count ?? 0),
      selectedCount: Number(row?.selected_check_count ?? 0),
      selectedDays: Number(row?.selected_check_days ?? 0),
      dateFrom: row?.check_from?.toISOString() ?? null,
      dateTo: row?.check_to?.toISOString() ?? null
    },
    storeAreas: {
      total: Number(row?.store_count ?? 0),
      filled: Number(row?.stores_with_area ?? 0)
    },
    payroll: {
      timesheets: Number(row?.timesheet_count ?? 0),
      payrollDocuments: Number(row?.payroll_count ?? 0)
    },
    bankStatements: { tableCount: Number(row?.bank_table_count ?? 0) },
    vat: {
      bazzaRevenue: Number(row?.bazza_revenue ?? 0),
      recordedVat: Number(row?.sales_vat ?? 0),
      salesLineCount: Number(row?.sales_line_count ?? 0),
      populatedLineCount: Number(row?.vat_line_count ?? 0),
      lineCoveragePct:
        Number(row?.sales_line_count ?? 0) > 0
          ? (Number(row?.vat_line_count ?? 0) / Number(row?.sales_line_count ?? 0)) * 100
          : 0
    },
    reconciliation: {
      grossHeaderRevenue: Number(row?.gross_header_revenue ?? 0),
      grossLineRevenue: Number(row?.gross_line_revenue ?? 0),
      headerReturns: Number(row?.header_returns ?? 0),
      lineReturns: Number(row?.line_returns ?? 0)
    }
  };
  const completedThrough = new Date();
  completedThrough.setUTCHours(0, 0, 0, 0);
  const requestedDays =
    params.from && params.to
      ? Math.max(
          1,
          (Math.min(params.to.getTime(), completedThrough.getTime()) - params.from.getTime())
            / 86_400_000
        )
      : null;
  const checkDayCoveragePct =
    requestedDays === null
      ? null
      : Math.min(100, (data.checks.selectedDays / requestedDays) * 100);
  const checkStatus =
    data.checks.selectedCount > 0 &&
    (checkDayCoveragePct === null || checkDayCoveragePct >= 90)
      ? "ready"
      : "partial";
  const vatStatus =
    data.vat.salesLineCount > 0 && data.vat.lineCoveragePct >= 90
      ? "ready"
      : "blocked";

  return {
    ...data,
    issues: [
      {
        key: "checks",
        severity: checkStatus,
        title: checkStatus === "ready" ? "Чеки ККМ" : "Чеки ККМ загружены не за весь период",
        detail: data.checks.dateFrom && data.checks.dateTo
          ? `Покрытие источника ${data.checks.dateFrom.slice(0, 10)} — ${data.checks.dateTo.slice(0, 10)}; в выбранном периоде ${data.checks.selectedCount} чеков за ${data.checks.selectedDays} дней${checkDayCoveragePct === null ? "" : ` (${checkDayCoveragePct.toFixed(1)}%)`}.`
          : "Чеки ККМ не загружены."
      },
      {
        key: "store-area",
        severity: data.storeAreas.filled === data.storeAreas.total && data.storeAreas.total > 0 ? "ready" : "blocked",
        title: "Площадь торговых залов",
        detail: `Заполнено ${data.storeAreas.filled} из ${data.storeAreas.total}; метрики на м² заблокированы.`
      },
      {
        key: "payroll",
        severity: data.payroll.timesheets > 0 && data.payroll.payrollDocuments > 0 ? "ready" : "blocked",
        title: "Табели и зарплата",
        detail: `Табелей: ${data.payroll.timesheets}; зарплатных документов: ${data.payroll.payrollDocuments}.`
      },
      {
        key: "bank",
        severity: data.bankStatements.tableCount > 0 ? "ready" : "blocked",
        title: "Банковские выписки",
        detail: data.bankStatements.tableCount > 0
          ? "Таблицы банковских движений найдены."
          : "Банковские движения не загружены; свободные деньги и платежный календарь считать нельзя."
      },
      {
        key: "vat",
        severity: vatStatus,
        title: "Выделение НДС из записанной цены",
        detail:
          vatStatus === "ready"
            ? `Ненулевая сумма НДС записана в ${data.vat.populatedLineCount} из ${data.vat.salesLineCount} строк (${data.vat.lineCoveragePct.toFixed(1)}%). Это покрытие отдельного поля, не проверка налоговой ставки. Записанные цены сохраняются; вычет НДС в текущем P&L не выполняется.`
            : `Ненулевая сумма НДС записана в ${data.vat.populatedLineCount} из ${data.vat.salesLineCount} строк (${data.vat.lineCoveragePct.toFixed(1)}%). Нулевое поле не доказывает отсутствие НДС в цене: записанные цены сохраняются, а сумма для вычета в P&L из этих полей надёжно не определена.`
      }
    ]
  };
}
