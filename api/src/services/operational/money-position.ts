import { prisma } from "../../prisma.js";
import type { ManagementMetricParams } from "../management.js";
import { qualifiedTable, displayStoreName } from "./common.js";

export async function getMoneyPositionMetrics(params: ManagementMetricParams) {
  const cashBalances = qualifiedTable(
    "accumulation_register_denezhnye_sredstva_nalichnye_balance"
  );
  const kkmBalances = qualifiedTable(
    "accumulation_register_denezhnye_sredstva_kkm_balance"
  );
  const supplierBalances = qualifiedTable(
    "accumulation_register_raschety_s_postavschikami_balance"
  );
  const kkmCatalog = qualifiedTable("catalog_kassy_kkm");
  const stores = qualifiedTable("catalog_magaziny");
  const retailReports = qualifiedTable("document_otchet_o_roznichnyh_prodazhah");
  const asOf = params.to ?? new Date();

  const rows = await prisma.$queryRaw<
    Array<{
      store_key: string;
      store_name: string | null;
      cash_balance: number | null;
      kkm_balance: number | null;
      supplier_sum_raw: number | null;
      supplier_payable_raw: number | null;
      supplier_receivable_raw: number | null;
      cash_sales_28d: number | null;
      cash_sales_days: bigint | number;
      cash_snapshot_at: Date | null;
      kkm_snapshot_at: Date | null;
      supplier_snapshot_at: Date | null;
    }>
  >`
    with
    store_names as (
      select ref_key, max(description) as description
      from ${stores}
      group by ref_key
    ),
    cash_period as (
      select max(balance_period) as period
      from ${cashBalances}
      where balance_period <= ${asOf}
    ),
    cash as (
      select
        coalesce(nullif(b.magazin_key, ''), 'Без магазина') as store_key,
        sum(coalesce(b.summa_balance, 0))::float8 as amount,
        max(b.balance_period) as snapshot_at
      from ${cashBalances} b
      join cash_period p on p.period = b.balance_period
      group by 1
    ),
    kkm_period as (
      select max(balance_period) as period
      from ${kkmBalances}
      where balance_period <= ${asOf}
    ),
    kkm_map as (
      select ref_key, max(nullif(magazin_key, '')) as magazin_key
      from ${kkmCatalog}
      group by ref_key
    ),
    kkm as (
      select
        coalesce(m.magazin_key, 'Без магазина') as store_key,
        sum(coalesce(b.summa_balance, 0))::float8 as amount,
        max(b.balance_period) as snapshot_at
      from ${kkmBalances} b
      join kkm_period p on p.period = b.balance_period
      left join kkm_map m on m.ref_key = b.kassa_kkm_key
      group by 1
    ),
    cash_sales as (
      select
        coalesce(nullif(d.magazin_key, ''), 'Без магазина') as store_key,
        sum(coalesce(d.summa_oplaty_nalichnyh, 0))::float8 as amount
      from ${retailReports} d
      cross join kkm_period p
      where p.period is not null
        and d.deletion_mark is not true
        and d.posted = true
        and d.date >= p.period - interval '28 days'
        and d.date < p.period
      group by 1
    ),
    cash_sales_coverage as (
      select count(distinct d.date::date) as covered_days
      from ${retailReports} d
      cross join kkm_period p
      where p.period is not null
        and d.deletion_mark is not true
        and d.posted = true
        and d.date >= p.period - interval '28 days'
        and d.date < p.period
    ),
    supplier_period as (
      select max(balance_period) as period
      from ${supplierBalances}
      where balance_period <= ${asOf}
    ),
    supplier as (
      select
        coalesce(nullif(b.magazin_key, ''), 'Без магазина') as store_key,
        sum(coalesce(b.summa_balance, 0))::float8 as sum_raw,
        sum(coalesce(b.k_oplate_balance, 0))::float8 as payable_raw,
        sum(coalesce(b.k_postupleniyu_balance, 0))::float8 as receivable_raw,
        max(b.balance_period) as snapshot_at
      from ${supplierBalances} b
      join supplier_period p on p.period = b.balance_period
      group by 1
    ),
    store_keys as (
      select store_key from cash
      union select store_key from kkm
      union select store_key from supplier
      union select store_key from cash_sales
    )
    select
      k.store_key,
      n.description as store_name,
      coalesce(c.amount, 0)::float8 as cash_balance,
      coalesce(x.amount, 0)::float8 as kkm_balance,
      coalesce(s.sum_raw, 0)::float8 as supplier_sum_raw,
      coalesce(s.payable_raw, 0)::float8 as supplier_payable_raw,
      coalesce(s.receivable_raw, 0)::float8 as supplier_receivable_raw,
      coalesce(cs.amount, 0)::float8 as cash_sales_28d,
      cov.covered_days as cash_sales_days,
      c.snapshot_at as cash_snapshot_at,
      x.snapshot_at as kkm_snapshot_at,
      s.snapshot_at as supplier_snapshot_at
    from store_keys k
    left join store_names n on n.ref_key = k.store_key
    left join cash c using (store_key)
    left join kkm x using (store_key)
    left join supplier s using (store_key)
    left join cash_sales cs using (store_key)
    cross join cash_sales_coverage cov
    order by coalesce(c.amount, 0) + coalesce(x.amount, 0) desc
  `;

  const allStoreRows = rows.map((row) => {
    const kkmBalance = Number(row.kkm_balance ?? 0);
    const cashSales28d = Number(row.cash_sales_28d ?? 0);
    const cashSalesCoveragePct = Math.min(
      100,
      (Number(row.cash_sales_days) / 28) * 100
    );
    const averageDailyCashSales = cashSales28d / 28;
    return {
      storeKey: row.store_key,
      storeName: displayStoreName(row.store_name, row.store_key),
      cashBalance: Number(row.cash_balance ?? 0),
      kkmBalance,
      totalCash: Number(row.cash_balance ?? 0) + kkmBalance,
      cashSales28d,
      averageDailyCashSales,
      uncollectedCashDays:
        cashSalesCoveragePct >= 90 && averageDailyCashSales > 0
          ? kkmBalance / averageDailyCashSales
          : null,
      supplierSumRaw: Number(row.supplier_sum_raw ?? 0),
      supplierPayableRaw: Number(row.supplier_payable_raw ?? 0),
      supplierReceivableRaw: Number(row.supplier_receivable_raw ?? 0),
      cashSnapshotAt: row.cash_snapshot_at?.toISOString() ?? null,
      kkmSnapshotAt: row.kkm_snapshot_at?.toISOString() ?? null,
      supplierSnapshotAt: row.supplier_snapshot_at?.toISOString() ?? null,
      cashSalesCoveragePct
    };
  });
  const summary = allStoreRows.reduce(
    (total, row) => {
      total.cashBalance += row.cashBalance;
      total.kkmBalance += row.kkmBalance;
      total.totalCash += row.totalCash;
      total.cashSales28d += row.cashSales28d;
      total.supplierSumRaw += row.supplierSumRaw;
      total.supplierPayableRaw += row.supplierPayableRaw;
      total.supplierReceivableRaw += row.supplierReceivableRaw;
      return total;
    },
    {
      cashBalance: 0,
      kkmBalance: 0,
      totalCash: 0,
      cashSales28d: 0,
      supplierSumRaw: 0,
      supplierPayableRaw: 0,
      supplierReceivableRaw: 0
    }
  );

  const cashSalesCoveragePct =
    allStoreRows.length > 0 ? allStoreRows[0].cashSalesCoveragePct : 0;
  const averageDailyCashSales = summary.cashSales28d / 28;
  return {
    summary: {
      ...summary,
      bankBalance: null,
      averageDailyCashSales,
      uncollectedCashDays:
        cashSalesCoveragePct >= 90 && averageDailyCashSales > 0
          ? summary.kkmBalance / averageDailyCashSales
          : null,
      cashSalesCoveragePct,
      cashDaysStatus:
        cashSalesCoveragePct >= 90 ? ("ready" as const) : ("partial" as const),
      supplierBalanceStatus: "experimental" as const
    },
    stores: allStoreRows.slice(0, params.limit),
    limitation:
      "Денежная позиция включает только кассы 1С и деньги в ККМ. Дни неинкассированных наличных = остаток ККМ ÷ средняя дневная наличная выручка за 28 дней. Банк отсутствует; знаки расчётов с поставщиками не интерпретируются."
  };
}
