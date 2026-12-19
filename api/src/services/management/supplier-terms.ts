import { Prisma } from "@prisma/client";
import { prisma } from "../../prisma.js";
import { ManagementMetricParams, qualifiedTable, dateFilters } from "./common.js";

export async function getSupplierTermsMetrics(params: ManagementMetricParams) {
  const orders = qualifiedTable("document_zakaz_postavschiku");
  const paymentStages = qualifiedTable("document_zakaz_postavschiku_etapy_oplat");
  const receipts = qualifiedTable("document_postuplenie_tovarov");
  const receiptStages = qualifiedTable("document_postuplenie_tovarov_etapy_oplat");
  const counterparties = qualifiedTable("catalog_kontragenty");
  const requestedScheduleFrom = params.to ?? new Date();
  const scheduleFrom = new Date(
    Math.min(requestedScheduleFrom.getTime(), Date.now())
  );
  scheduleFrom.setUTCHours(0, 0, 0, 0);
  const schedule30To = new Date(scheduleFrom.getTime() + 30 * 86_400_000);
  const schedule56To = new Date(scheduleFrom.getTime() + 56 * 86_400_000);

  const [summaryRows, scheduleRows, upcomingScheduleRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        order_count: bigint | number;
        staged_order_count: bigint | number;
        weighted_deferral_days: number | null;
        receipt_count: bigint | number;
        staged_receipt_count: bigint | number;
        ordered_amount: number | null;
        staged_amount: number | null;
        received_amount: number | null;
        linked_receipt_count: bigint | number;
        closed_order_count: bigint | number;
      }>
    >`
      with selected_orders as (
        select
          d.ref_key,
          d.date,
          coalesce(d.summa_dokumenta, 0)::float8 as ordered_amount,
          d.zakryt
        from ${orders} d
        where ${dateFilters("d", params)}
      ),
      stage_totals as (
        select
          s."_parent_ref_key" as parent_ref_key,
          sum(coalesce(s.summa, 0))::float8 as amount
        from ${paymentStages} s
        join selected_orders d on d.ref_key = s."_parent_ref_key"
        where s.data_platezha is not null
        group by 1
      ),
      receipts_window as (
        select d.ref_key
        from ${receipts} d
        where ${dateFilters("d", params)}
      ),
      receipt_stages as (
        select
          s."_parent_ref_key" as receipt_key,
          coalesce(s.summa, 0)::float8 as amount,
          coalesce(s.otsrochka_platezha, 0)::float8 as deferral_days
        from ${receiptStages} s
        join receipts_window w on w.ref_key = s."_parent_ref_key"
        where s.data_platezha is not null
          and s.otsrochka_platezha is not null
      ),
      receipt_totals as (
        select
          r.zakaz_postavschiku_key as order_key,
          sum(coalesce(r.summa_dokumenta, 0))::float8 as amount,
          count(*) as receipt_count
        from ${receipts} r
        join selected_orders d on d.ref_key = r.zakaz_postavschiku_key
        where r.deletion_mark is not true
          and r.posted = true
          ${params.to ? Prisma.sql`and r.date < ${params.to}` : Prisma.empty}
        group by 1
      )
      select
        count(*) as order_count,
        count(st.parent_ref_key) as staged_order_count,
        case
          when (select sum(amount) from receipt_stages) > 0
          then (select sum(amount * deferral_days) from receipt_stages)
            / (select sum(amount) from receipt_stages)
          else null
        end::float8 as weighted_deferral_days,
        (select count(*) from receipts_window) as receipt_count,
        (select count(distinct receipt_key) from receipt_stages) as staged_receipt_count,
        coalesce(sum(d.ordered_amount), 0)::float8 as ordered_amount,
        coalesce(sum(st.amount), 0)::float8 as staged_amount,
        coalesce(sum(rt.amount), 0)::float8 as received_amount,
        coalesce(sum(rt.receipt_count), 0) as linked_receipt_count,
        count(*) filter (where d.zakryt is true) as closed_order_count
      from selected_orders d
      left join stage_totals st on st.parent_ref_key = d.ref_key
      left join receipt_totals rt on rt.order_key = d.ref_key
    `,
    prisma.$queryRaw<
      Array<{
        due_day: Date;
        counterparty_name: string | null;
        amount: number | null;
        document_count: bigint | number;
      }>
    >`
      with counterparty_names as (
        select ref_key, max(description) as description
        from ${counterparties}
        group by ref_key
      )
      select
        date_trunc('day', s.data_platezha) as due_day,
        coalesce(n.description, 'Без контрагента') as counterparty_name,
        sum(coalesce(s.summa, 0))::float8 as amount,
        count(distinct d.ref_key) as document_count
      from ${paymentStages} s
      join ${orders} d on d.ref_key = s."_parent_ref_key"
      left join counterparty_names n on n.ref_key = d.kontragent_key
      where d.deletion_mark is not true
        and d.posted = true
        and s.data_platezha is not null
        ${params.from ? Prisma.sql`and s.data_platezha >= ${params.from}` : Prisma.empty}
        ${params.to ? Prisma.sql`and s.data_platezha < ${params.to}` : Prisma.empty}
      group by 1, 2
      order by due_day, amount desc
    `,
    prisma.$queryRaw<
      Array<{
        due_day: Date;
        counterparty_name: string | null;
        amount: number | null;
        document_count: bigint | number;
      }>
    >`
      with counterparty_names as (
        select ref_key, max(description) as description
        from ${counterparties}
        group by ref_key
      )
      select
        date_trunc('day', s.data_platezha) as due_day,
        coalesce(n.description, 'Без контрагента') as counterparty_name,
        sum(coalesce(s.summa, 0))::float8 as amount,
        count(distinct d.ref_key) as document_count
      from ${paymentStages} s
      join ${orders} d on d.ref_key = s."_parent_ref_key"
      left join counterparty_names n on n.ref_key = d.kontragent_key
      where d.deletion_mark is not true
        and d.posted = true
        and d.zakryt is not true
        and s.data_platezha >= ${scheduleFrom}
        and s.data_platezha < ${schedule56To}
      group by 1, 2
      order by due_day, amount desc
    `
  ]);

  const summaryRow = summaryRows[0];
  const orderCount = Number(summaryRow?.order_count ?? 0);
  const stagedOrderCount = Number(summaryRow?.staged_order_count ?? 0);
  const stageCoveragePct =
    orderCount > 0 ? (stagedOrderCount / orderCount) * 100 : 0;
  const orderedAmount = Number(summaryRow?.ordered_amount ?? 0);
  const receivedAmount = Number(summaryRow?.received_amount ?? 0);
  const status =
    stagedOrderCount === 0
      ? "unavailable"
      : stageCoveragePct >= 80
        ? "ready"
        : "experimental";
  const next30DayScheduledAmount = upcomingScheduleRows.reduce(
    (sum, row) =>
      row.due_day < schedule30To ? sum + Number(row.amount ?? 0) : sum,
    0
  );
  const next56DayScheduledAmount = upcomingScheduleRows.reduce(
    (sum, row) => sum + Number(row.amount ?? 0),
    0
  );

  // Справочник метрик 5.5: средняя отсрочка считается по поставкам
  // (Σ «сумма поставки × дни отсрочки» ÷ Σ сумм поставок), а не по заказам.
  const receiptCount = Number(summaryRow?.receipt_count ?? 0);
  const stagedReceiptCount = Number(summaryRow?.staged_receipt_count ?? 0);
  const receiptStageCoveragePct =
    receiptCount > 0 ? (stagedReceiptCount / receiptCount) * 100 : 0;
  const weightedDeferralDays = summaryRow?.weighted_deferral_days ?? null;
  const deferralStatus =
    stagedReceiptCount === 0 || weightedDeferralDays === null
      ? ("unavailable" as const)
      : receiptStageCoveragePct >= 80
        ? ("ready" as const)
        : ("experimental" as const);

  return {
    summary: {
      orderCount,
      stagedOrderCount,
      stageCoveragePct,
      receiptCount,
      stagedReceiptCount,
      receiptStageCoveragePct,
      weightedDeferralDays:
        deferralStatus === "ready"
          ? weightedDeferralDays
          : null,
      deferralStatus,
      status,
      orderedAmount,
      stagedAmount: Number(summaryRow?.staged_amount ?? 0),
      receivedAmount,
      executionPct:
        orderedAmount > 0 ? (receivedAmount / orderedAmount) * 100 : null,
      linkedReceiptCount: Number(summaryRow?.linked_receipt_count ?? 0),
      closedOrderCount: Number(summaryRow?.closed_order_count ?? 0),
      next30DayScheduledAmount,
      next56DayScheduledAmount,
      upcomingScheduleStatus: "partial" as const,
      upcomingScheduleFrom: scheduleFrom.toISOString(),
      upcomingScheduleTo: schedule56To.toISOString()
    },
    schedule: scheduleRows.slice(0, params.limit).map((row) => ({
      dueDay: row.due_day.toISOString(),
      counterpartyName: row.counterparty_name ?? "Без контрагента",
      amount: Number(row.amount ?? 0),
      documentCount: Number(row.document_count ?? 0)
    })),
    upcomingSchedule: upcomingScheduleRows.slice(0, params.limit).map((row) => ({
      dueDay: row.due_day.toISOString(),
      counterpartyName: row.counterparty_name ?? "Без контрагента",
      amount: Number(row.amount ?? 0),
      documentCount: Number(row.document_count ?? 0)
    })),
    limitation:
      deferralStatus === "ready"
        ? "Средняя отсрочка рассчитана по этапам оплаты поступлений товаров. Календарь на 8 недель строится по этапам открытых заказов и не подтверждает факт оплаты банком."
        : weightedDeferralDays === null
          ? "Средняя отсрочка недоступна: нет этапов поступлений с датой оплаты и указанной отсрочкой либо сумма этих этапов не положительна. Нулевая средняя не подставляется вместо отсутствующего расчёта. Календарь на 8 недель строится по этапам открытых заказов."
          : "Этапы оплаты заполнены не у всех поступлений товаров: средняя отсрочка публикуется только при покрытии не ниже 80 %. Календарь на 8 недель строится по этапам открытых заказов."
  };
}
