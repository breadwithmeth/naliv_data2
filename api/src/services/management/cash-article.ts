import { Prisma } from "@prisma/client";
import { prisma } from "../../prisma.js";
import { applicationTable, ensureManagementSettingsReadable } from "../management-settings.js";
import { ManagementMetricParams, qualifiedTable, dateFilters } from "./common.js";

export async function getCashArticleMetrics(params: ManagementMetricParams) {
  const incomingDocuments = qualifiedTable("document_prihodnyy_kassovyy_order");
  const incomingLines = qualifiedTable(
    "document_prihodnyy_kassovyy_order_rasshifrovka_platezha"
  );
  const outgoingDocuments = qualifiedTable("document_rashodnyy_kassovyy_order");
  const outgoingLines = qualifiedTable(
    "document_rashodnyy_kassovyy_order_rasshifrovka_platezha"
  );
  const articles = qualifiedTable("catalog_stati_dvizheniya_denezhnyh_sredstv");
  const outgoingTransfers = qualifiedTable("document_rashodnyy_kassovyy_order");
  const incomingTransfers = qualifiedTable("document_prihodnyy_kassovyy_order");
  await ensureManagementSettingsReadable();

  const outgoingTransferKeysQuery = Prisma.sql`
    select d.ref_key
    from ${outgoingTransfers} d
    where ${dateFilters("d", params)}
      and (
        (
          d.kassa_poluchatel_key is not null
          and d.kassa_poluchatel_key <> ''
          and d.kassa_poluchatel_key <> '00000000-0000-0000-0000-000000000000'
        )
        or exists (
          select 1
          from ${incomingTransfers} p
          where p.dokument_osnovanie = d.ref_key
            and p.dokument_osnovanie_type = 'StandardODATA.Document_РасходныйКассовыйОрдер'
            and p.deletion_mark is not true
        )
      )
  `;
  const incomingInternalQuery = Prisma.sql`
    select d.ref_key
    from ${incomingTransfers} d
    where ${dateFilters("d", params)}
      and (
        d.dokument_osnovanie_type = 'StandardODATA.Document_ВыемкаДенежныхСредствИзКассыККМ'
        or (
          d.dokument_osnovanie_type = 'StandardODATA.Document_РасходныйКассовыйОрдер'
          and d.dokument_osnovanie in (select ref_key from outgoing_transfer_keys)
        )
      )
  `;

  const rows = await prisma.$queryRaw<
    Array<{
      article_key: string;
      article_name: string | null;
      inflow: number | null;
      outflow: number | null;
      line_count: bigint | number;
      store_tagged: bigint | number;
      internal_line_count: bigint | number;
      internal_inflow: number | null;
      internal_outflow: number | null;
    }>
  >`
    with outgoing_transfer_keys as (
      -- Structurally unambiguous own-cash movements: another own cash desk or
      -- an RKO explicitly paired with a receiving PKO.
      ${outgoingTransferKeysQuery}
    ),
    incoming_internal as (
      -- KKM extraction and the receiving side of an own-RKO transfer.
      ${incomingInternalQuery}
    ),
    movements as (
      select
        l.statya_dvizheniya_denezhnyh_sredstv_key as article_key,
        coalesce(l.summa, 0)::float8 as inflow,
        0::float8 as outflow,
        false as has_store,
        d.ref_key in (select ref_key from incoming_internal) as is_internal
      from ${incomingDocuments} d
      join ${incomingLines} l on l."_parent_ref_key" = d.ref_key
      where ${dateFilters("d", params)}
      union all
      select
        l.statya_dvizheniya_denezhnyh_sredstv_key as article_key,
        0::float8 as inflow,
        coalesce(l.summa, 0)::float8 as outflow,
        nullif(l.magazin_key, '') is not null as has_store,
        true as is_internal
      from ${outgoingDocuments} d
      join ${outgoingLines} l on l."_parent_ref_key" = d.ref_key
      where ${dateFilters("d", params)}
        and d.ref_key in (select ref_key from outgoing_transfer_keys)
      union all
      select
        l.statya_dvizheniya_denezhnyh_sredstv_key as article_key,
        0::float8 as inflow,
        coalesce(l.summa, 0)::float8 as outflow,
        nullif(l.magazin_key, '') is not null as has_store,
        false as is_internal
      from ${outgoingDocuments} d
      join ${outgoingLines} l on l."_parent_ref_key" = d.ref_key
      where ${dateFilters("d", params)}
        and d.ref_key not in (select ref_key from outgoing_transfer_keys)
    ),
    article_names as (
      select ref_key, max(description) as description
      from ${articles}
      group by ref_key
    ),
    classified as (
      select
        coalesce(nullif(m.article_key, ''), 'Без статьи') as article_key,
        coalesce(n.description, 'Без статьи') as article_name,
        m.inflow,
        m.outflow,
        m.has_store,
        m.is_internal
      from movements m
      left join article_names n on n.ref_key = m.article_key
    )
    select
      article_key,
      article_name,
      sum(inflow)::float8 as inflow,
      sum(outflow)::float8 as outflow,
      count(*) as line_count,
      count(*) filter (where has_store) as store_tagged,
      count(*) filter (where is_internal) as internal_line_count,
      sum(inflow) filter (where is_internal)::float8 as internal_inflow,
      sum(outflow) filter (where is_internal)::float8 as internal_outflow
    from classified
    group by 1, 2
    order by sum(inflow) + sum(outflow) desc
  `;
  const [unallocatedInternalDocuments] = await prisma.$queryRaw<Array<{
    inflow: number | null;
    outflow: number | null;
    incoming_document_count: bigint | number;
    outgoing_document_count: bigint | number;
  }>>`
    with outgoing_transfer_keys as (
      ${outgoingTransferKeysQuery}
    ),
    incoming_internal as (
      ${incomingInternalQuery}
    ),
    incoming_totals as (
      select
        coalesce(sum(coalesce(d.summa_dokumenta, 0)), 0)::float8 as amount,
        count(*) as document_count
      from ${incomingDocuments} d
      where d.ref_key in (select ref_key from incoming_internal)
        and not exists (
          select 1
          from ${incomingLines} l
          where l."_parent_ref_key" = d.ref_key
        )
    ),
    outgoing_totals as (
      select
        coalesce(sum(coalesce(d.summa_dokumenta, 0)), 0)::float8 as amount,
        count(*) as document_count
      from ${outgoingDocuments} d
      where d.ref_key in (select ref_key from outgoing_transfer_keys)
        and not exists (
          select 1
          from ${outgoingLines} l
          where l."_parent_ref_key" = d.ref_key
        )
    )
    select
      incoming_totals.amount as inflow,
      outgoing_totals.amount as outflow,
      incoming_totals.document_count as incoming_document_count,
      outgoing_totals.document_count as outgoing_document_count
    from incoming_totals
    cross join outgoing_totals
  `;

  type FlowType = "operating" | "investing" | "financing" | "internal";
  type StatementFlow = Exclude<FlowType, "internal">;
  const articleSettings = await prisma.$queryRaw<Array<{
    article_key: string;
    flow_type: FlowType;
  }>>`
    select article_key, flow_type
    from ${applicationTable("naliv_cash_article_settings")}
    where approved = true and flow_type is not null
  `;
  const flowByArticle = new Map(
    articleSettings.map((row) => [row.article_key, row.flow_type] as const)
  );
  const flows: Record<StatementFlow, { inflow: number; outflow: number; net: number }> = {
    operating: { inflow: 0, outflow: 0, net: 0 },
    investing: { inflow: 0, outflow: 0, net: 0 },
    financing: { inflow: 0, outflow: 0, net: 0 }
  };
  const summary = {
    inflow: 0,
    outflow: 0,
    lineCount: 0,
    storeTagged: 0,
    categorizedLines: 0,
    internalInflow: 0,
    internalOutflow: 0
  };
  let classifiedTurnover = 0;
  let unclassifiedTurnover = 0;
  let classifiedArticleCount = 0;
  let unclassifiedArticleCount = 0;

  const articlesResult = rows.map((row) => {
    const sourceInflow = Number(row.inflow ?? 0);
    const sourceOutflow = Number(row.outflow ?? 0);
    const structuralInternalInflow = Number(row.internal_inflow ?? 0);
    const structuralInternalOutflow = Number(row.internal_outflow ?? 0);
    const baseExternalInflow = sourceInflow - structuralInternalInflow;
    const baseExternalOutflow = sourceOutflow - structuralInternalOutflow;
    const lineCount = Number(row.line_count ?? 0);
    const structuralInternalLineCount = Number(row.internal_line_count ?? 0);
    const flowType = flowByArticle.get(row.article_key) ?? null;
    const articleIsInternal = flowType === "internal";
    const inflow = articleIsInternal ? 0 : baseExternalInflow;
    const outflow = articleIsInternal ? 0 : baseExternalOutflow;
    const internalInflow =
      structuralInternalInflow + (articleIsInternal ? baseExternalInflow : 0);
    const internalOutflow =
      structuralInternalOutflow + (articleIsInternal ? baseExternalOutflow : 0);
    const turnover = Math.abs(inflow) + Math.abs(outflow);

    summary.inflow += sourceInflow;
    summary.outflow += sourceOutflow;
    summary.lineCount += lineCount;
    summary.storeTagged += Number(row.store_tagged ?? 0);
    summary.internalInflow += internalInflow;
    summary.internalOutflow += internalOutflow;
    if (row.article_key !== "Без статьи") {
      summary.categorizedLines += lineCount;
    }

    if (flowType && flowType !== "internal") {
      flows[flowType].inflow += inflow;
      flows[flowType].outflow += outflow;
      classifiedTurnover += turnover;
      if (turnover > 0) classifiedArticleCount += 1;
    } else if (!articleIsInternal) {
      unclassifiedTurnover += turnover;
      if (turnover > 0) unclassifiedArticleCount += 1;
    }

    return {
      articleKey: row.article_key,
      articleName: row.article_name ?? "Без статьи",
      flowType,
      inflow,
      outflow,
      net: inflow - outflow,
      lineCount,
      storeTagged: Number(row.store_tagged ?? 0),
      internalLineCount: articleIsInternal ? lineCount : structuralInternalLineCount,
      internalInflow,
      internalOutflow
    };
  });
  const approvedInternalArticleCount = articleSettings.filter(
    (row) => row.flow_type === "internal"
  ).length;
  const unallocatedInternalInflow = Number(unallocatedInternalDocuments?.inflow ?? 0);
  const unallocatedInternalOutflow = Number(unallocatedInternalDocuments?.outflow ?? 0);
  const unallocatedInternalDocumentCount =
    Number(unallocatedInternalDocuments?.incoming_document_count ?? 0) +
    Number(unallocatedInternalDocuments?.outgoing_document_count ?? 0);
  const internalTransferTurnover =
    summary.internalInflow +
    summary.internalOutflow +
    unallocatedInternalInflow +
    unallocatedInternalOutflow;
  const internalTransferStatus =
    approvedInternalArticleCount === 0 && internalTransferTurnover === 0
      ? "unavailable"
      : "partial";

  for (const flow of Object.values(flows)) {
    flow.net = flow.inflow - flow.outflow;
  }
  // Header-only transfer totals are reporting-only: they were never part of
  // the line-based summary and therefore must not enter this subtraction.
  const externalInflow = summary.inflow - summary.internalInflow;
  const externalOutflow = summary.outflow - summary.internalOutflow;
  const externalTurnover = classifiedTurnover + unclassifiedTurnover;
  const classifiedCoveragePct =
    externalTurnover > 0 ? (classifiedTurnover / externalTurnover) * 100 : 100;
  const flowStatus = classifiedArticleCount === 0 ? "unavailable" : "partial";
  const statementFlows =
    flowStatus === "unavailable"
      ? {
          operating: { inflow: null, outflow: null, net: null },
          investing: { inflow: null, outflow: null, net: null },
          financing: { inflow: null, outflow: null, net: null }
        }
      : flows;

  return {
    summary: {
      ...summary,
      net: externalInflow - externalOutflow,
      externalInflow,
      externalOutflow,
      categorizedPct: summary.lineCount > 0 ? (summary.categorizedLines / summary.lineCount) * 100 : 100,
      storeTaggedPct: summary.lineCount > 0 ? (summary.storeTagged / summary.lineCount) * 100 : 100
    },
    statement: {
      status: flowStatus,
      classifiedCoveragePct,
      classifiedTurnover,
      unclassifiedTurnover,
      internalTransferTurnover,
      internalTransferStatus,
      unallocatedInternalInflow,
      unallocatedInternalOutflow,
      unallocatedInternalDocumentCount,
      classifiedArticleCount,
      unclassifiedArticleCount,
      approvedInternalArticleCount,
      flows: statementFlows
    },
    articles: articlesResult.slice(0, params.limit),
    limitation: "Кассовый ОДДС по ПКО/РКО 1С. Выемки из ККМ и переводы между своими кассами автоматически исключаются по реквизитам документов; суммы внутренних документов без расшифровки учитываются отдельно по заголовкам. Реквизит банковского счёта содержит только нулевой ключ во всех доступных ПКО/РКО, поэтому инкассация, перемещения касса↔банк, мелочь и другие неоднозначные статьи исключаются только после подтверждения финансистом как «Внутреннее перемещение». Банковские движения отсутствуют, поэтому потоки остаются частичными, а сверка изменения денег (§4.4) недоступна."
  };
}
