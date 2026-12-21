import { Prisma } from "@prisma/client";
import { lossMovementsCtes } from "../../lib/losses-sql.js";
import { prisma } from "../../prisma.js";
import { ManagementMetricParams, qualifiedTable, dateFilters, storeName } from "./common.js";

export async function getLossMetrics(params: ManagementMetricParams) {
  const salesDocuments = qualifiedTable("document_otchet_o_roznichnyh_prodazhah");
  const stores = qualifiedTable("catalog_magaziny");

  const rows = await prisma.$queryRaw<
    Array<{
      store_key: string;
      store_name: string | null;
      writeoffs: number | null;
      surpluses: number | null;
      net_losses: number | null;
      net_revenue: number | null;
      loss_pct: number | null;
    }>
  >`
    with ${lossMovementsCtes({ from: params.from, to: params.to })},
    writeoffs as (
      select store_key, sum(writeoffs)::float8 as amount
      from loss_movements
      group by 1
    ),
    surpluses as (
      select store_key, sum(surpluses)::float8 as amount
      from loss_movements
      group by 1
    ),
    revenue as (
      select
        coalesce(nullif(d.magazin_key, ''), 'Без магазина') as store_key,
        sum(coalesce(d.summa_dokumenta, 0) - coalesce(d.summa_vozvratov, 0))::float8 as amount
      from ${salesDocuments} d
      where ${dateFilters("d", params)}
      group by 1
    ),
    store_keys as (
      select store_key from writeoffs
      union select store_key from surpluses
      union select store_key from revenue
    ),
    store_names as (
      select ref_key, max(description) as description
      from ${stores}
      group by ref_key
    )
    select
      k.store_key,
      n.description as store_name,
      coalesce(w.amount, 0)::float8 as writeoffs,
      coalesce(s.amount, 0)::float8 as surpluses,
      (
        coalesce(w.amount, 0) - coalesce(s.amount, 0)
      )::float8 as net_losses,
      coalesce(r.amount, 0)::float8 as net_revenue,
      case when r.amount <> 0 then
        (
          (
            coalesce(w.amount, 0) - coalesce(s.amount, 0)
          ) / r.amount * 100
        )::float8
      else null end as loss_pct
    from store_keys k
    left join writeoffs w using (store_key)
    left join surpluses s using (store_key)
    left join revenue r using (store_key)
    left join store_names n on n.ref_key = k.store_key
    order by abs(
      coalesce(w.amount, 0) - coalesce(s.amount, 0)
    ) desc
  `;

  const storesResult = rows.map((row) => ({
    storeKey: row.store_key,
    storeName: storeName(row.store_name, row.store_key),
    writeoffs: Number(row.writeoffs ?? 0),
    surpluses: Number(row.surpluses ?? 0),
    netLosses: Number(row.net_losses ?? 0),
    netRevenue: Number(row.net_revenue ?? 0),
    lossPct: row.loss_pct === null ? null : Number(row.loss_pct)
  }));
  const summary = storesResult.reduce(
    (acc, row) => {
      acc.writeoffs += row.writeoffs;
      acc.surpluses += row.surpluses;
      acc.netLosses += row.netLosses;
      acc.netRevenue += row.netRevenue;
      return acc;
    },
    { writeoffs: 0, surpluses: 0, netLosses: 0, netRevenue: 0 }
  );

  return {
    summary: {
      ...summary,
      lossPct: summary.netRevenue !== 0 ? (summary.netLosses / summary.netRevenue) * 100 : 0
    },
    stores: storesResult.slice(0, params.limit),
    definition: "Списания + недостачи ревизий − оприходования − излишки ревизий; выручка — после явных возвратов."
  };
}

export async function getAcquiringMetrics(params: ManagementMetricParams) {
  const cardRegister = qualifiedTable(
    "accumulation_register_prodazhi_po_platezhnym_kartam_record_type"
  );
  const stores = qualifiedTable("catalog_magaziny");
  const periodFilters: Prisma.Sql[] = [
    Prisma.sql`r.period is not null`,
    Prisma.sql`r.active is not false`
  ];
  if (params.from) {
    periodFilters.push(Prisma.sql`r.period >= ${params.from}`);
  }
  if (params.to) {
    periodFilters.push(Prisma.sql`r.period < ${params.to}`);
  }

  const rows = await prisma.$queryRaw<
    Array<{
      store_key: string;
      store_name: string | null;
      sales: number | null;
      returns: number | null;
      turnover: number | null;
      commission: number | null;
      commission_source_lines: bigint | number;
      record_count: bigint | number;
    }>
  >`
    with store_names as (
      select ref_key, max(description) as description
      from ${stores}
      group by ref_key
    )
    select
      coalesce(nullif(r.magazin_key, ''), 'Без магазина') as store_key,
      n.description as store_name,
      sum(coalesce(r.summa_operatsiy_prodazhi, 0))::float8 as sales,
      sum(coalesce(r.summa_operatsiy_vozvrata, 0))::float8 as returns,
      sum(
        coalesce(r.summa_operatsiy_prodazhi, 0)
        - coalesce(r.summa_operatsiy_vozvrata, 0)
      )::float8 as turnover,
      sum(
        coalesce(r.nachislennaya_summa_komissii, 0)
        - coalesce(r.otmenennaya_summa_komissii, 0)
        - coalesce(r.vozvraschaemaya_summa_komissii, 0)
      )::float8 as commission,
      count(*) filter (
        where coalesce(r.nachislennaya_summa_komissii, 0) <> 0
          or coalesce(r.otmenennaya_summa_komissii, 0) <> 0
          or coalesce(r.vozvraschaemaya_summa_komissii, 0) <> 0
      ) as commission_source_lines,
      count(*) as record_count
    from ${cardRegister} r
    left join store_names n on n.ref_key = r.magazin_key
    where ${Prisma.join(periodFilters, " and ")}
    group by 1, 2
    order by turnover desc
  `;

  const storesResult = rows.map((row) => {
    const sales = Number(row.sales ?? 0);
    const returns = Number(row.returns ?? 0);
    const turnover = Number(row.turnover ?? 0);
    const commission = Number(row.commission ?? 0);
    const commissionSourceLines = Number(row.commission_source_lines ?? 0);
    return {
      storeKey: row.store_key,
      storeName: storeName(row.store_name, row.store_key),
      sales,
      returns,
      turnover,
      commission: commissionSourceLines > 0 ? commission : null,
      commissionPct:
        commissionSourceLines > 0 && sales > 0
          ? (commission / sales) * 100
          : null,
      commissionSourceLines,
      recordCount: Number(row.record_count ?? 0)
    };
  });
  const summary = storesResult.reduce(
    (acc, row) => {
      acc.sales += row.sales;
      acc.returns += row.returns;
      acc.turnover += row.turnover;
      acc.recordCount += row.recordCount;
      acc.commissionSourceLines += row.commissionSourceLines;
      acc.recordedCommission += row.commission ?? 0;
      return acc;
    },
    {
      sales: 0,
      returns: 0,
      turnover: 0,
      recordedCommission: 0,
      commissionSourceLines: 0,
      recordCount: 0
    }
  );

  return {
    summary: {
      sales: summary.sales,
      returns: summary.returns,
      turnover: summary.turnover,
      commission:
        summary.commissionSourceLines > 0
          ? summary.recordedCommission
          : null,
      commissionPct:
        summary.commissionSourceLines > 0 && summary.sales > 0
          ? (summary.recordedCommission / summary.sales) * 100
          : null,
      recordCount: summary.recordCount,
      commissionSourceLines: summary.commissionSourceLines,
      commissionStatus:
        summary.commissionSourceLines > 0 ? "ready" : "unavailable"
    },
    stores: storesResult.slice(0, params.limit),
    limitation:
      summary.commissionSourceLines === 0
        ? "Карточные продажи и возвраты взяты из регистра 1С; комиссия в регистре равна нулю, банковские зачисления отсутствуют."
        : "Карточные продажи, возвраты и комиссия взяты из регистра 1С; банковские зачисления для расчёта «в пути» отсутствуют."
  };
}
