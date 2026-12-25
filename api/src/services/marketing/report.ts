import { Prisma } from "@prisma/client";
import { prisma } from "../../prisma.js";
import type { AttributionRow, MarketingParams, MarketingPromotion, MarketingPromotionItem, MarketingPromotionStore, MarketingReport, MarketingStore } from "./shared.js";
import { DISCOUNT_TOLERANCE_PCT, EMPTY_REF, UNKNOWN_STORE, attributionTables, promotionOverlaps, promotionStatus, qualifiedTable, retailReportFilters } from "./shared.js";
import { loadPromotionRules } from "./rules.js";
import { sourceTables, type LegacyHistory } from "../legacy-history.js";

export async function getMarketingReport(params: MarketingParams, readinessBinding?: string, history: LegacyHistory | null = null) {
  const { table, sameSchema } = sourceTables(history);
  const reportsTable = table("document_otchet_o_roznichnyh_prodazhah");
  const itemsTable = table("document_otchet_o_roznichnyh_prodazhah_tovary");
  const storesTable = qualifiedTable(attributionTables.stores);
  const nomenclatureTable = qualifiedTable(attributionTables.items);
  const whereSql = retailReportFilters(params);
  const { rules, promotions } = await loadPromotionRules(readinessBinding);

  const storeQuery = prisma.$queryRaw<
    Array<{ store_key: string; report_count: bigint | number; revenue: number | null }>
  >`
    select
      coalesce(nullif(r.magazin_key, ''), ${UNKNOWN_STORE}) as store_key,
      count(*) as report_count,
      coalesce(sum(coalesce(r.summa_dokumenta, 0)), 0)::float8 as revenue
    from ${reportsTable} r
    where ${whereSql}
    group by 1
    order by 3 desc
  `;

  const [storeRows, attributedRows] = await Promise.all([
    storeQuery,
    rules.length > 0
      ? prisma.$queryRaw<AttributionRow[]>`
      with rule_def as (
        select rule_key, promo_key, discount_pct, window_start::timestamp, window_end::timestamp
        from unnest(
          ${rules.map((rule) => rule.ruleKey)}::text[],
          ${rules.map((rule) => rule.promoKey)}::text[],
          ${rules.map((rule) => rule.discountPct)}::float8[],
          ${rules.map((rule) => rule.windowStart)}::text[],
          ${rules.map((rule) => rule.windowEnd)}::text[]
        ) as t(rule_key, promo_key, discount_pct, window_start, window_end)
      ),
      rule_store as (
        select rule_key, store_key
        from unnest(
          ${rules.flatMap((rule) => rule.storeKeys.map(() => rule.ruleKey))}::text[],
          ${rules.flatMap((rule) => rule.storeKeys)}::text[]
        ) as t(rule_key, store_key)
      ),
      rule_item as (
        select rule_key, item_key
        from unnest(
          ${rules.flatMap((rule) => rule.itemKeys.map(() => rule.ruleKey))}::text[],
          ${rules.flatMap((rule) => rule.itemKeys)}::text[]
        ) as t(rule_key, item_key)
      ),
      -- Scanning the report lines once and materialising them keeps the join
      -- against the rule sets from re-reading every report per matching rule.
      lines as materialized (
        select
          t."_id" as line_id,
          t."_parent_ref_key" as report_key,
          r.date,
          coalesce(nullif(r.magazin_key, ''), ${UNKNOWN_STORE}) as store_key,
          t.nomenklatura_key as item_key,
          coalesce(t.kolichestvo, 0)::float8 as quantity,
          coalesce(t.summa, 0)::float8 as revenue,
          (t.kolichestvo * t.tsena)::float8 as list_revenue
        from ${reportsTable} r
        join ${itemsTable} t on t."_parent_ref_key" = r.ref_key${sameSchema("t", "r")}
        where ${whereSql}
          and coalesce(t.kolichestvo, 0) > 0
          and coalesce(t.tsena, 0) > 0
          and t.nomenklatura_key is not null
          and t.summa < t.kolichestvo * t.tsena
      ),
      matched as (
        select
          l.line_id,
          rd.promo_key,
          l.report_key,
          l.store_key,
          l.item_key,
          rd.discount_pct,
          l.quantity,
          l.revenue,
          l.list_revenue
        from lines l
        join rule_item ri on ri.item_key = l.item_key
        join rule_def rd
          on rd.rule_key = ri.rule_key
          and l.date >= rd.window_start
          and l.date < rd.window_end
          and abs((1 - l.revenue / l.list_revenue) * 100 - rd.discount_pct)
            <= ${DISCOUNT_TOLERANCE_PCT}
        join rule_store rs
          on rs.rule_key = rd.rule_key
          and rs.store_key = l.store_key
      ),
      -- A line can satisfy several of a promotion's rules; keep exactly one so
      -- that revenue is never counted twice.
      attributed as (
        select * from (
          select
            matched.*,
            row_number() over (
              partition by line_id order by discount_pct desc, promo_key
            ) as rule_rank
          from matched
        ) ranked
        where rule_rank = 1
      )
      select
        case when grouping(promo_key) = 1 then null else promo_key end as promo_key,
        case when grouping(store_key) = 1 then null else store_key end as store_key,
        case when grouping(item_key) = 1 then null else item_key end as item_key,
        count(distinct report_key) as report_count,
        count(*) as line_count,
        count(distinct item_key) as item_count,
        coalesce(sum(quantity), 0)::float8 as quantity,
        coalesce(sum(revenue), 0)::float8 as revenue,
        coalesce(sum(list_revenue), 0)::float8 as list_revenue,
        max(discount_pct)::float8 as discount_pct
      from attributed
      group by grouping sets ((promo_key, store_key, item_key), (promo_key, store_key), ())
    `
      : Promise.resolve<AttributionRow[]>([])
  ]);

  const itemKeys = new Set<string>();
  const storeKeys = new Set<string>();
  for (const row of attributedRows) {
    if (row.item_key) {
      itemKeys.add(row.item_key);
    }

    if (row.store_key) {
      storeKeys.add(row.store_key);
    }
  }
  for (const row of storeRows) {
    storeKeys.add(row.store_key);
  }

  const [itemNameRows, storeNameRows] = await Promise.all([
    itemKeys.size > 0
      ? prisma.$queryRaw<Array<{ ref_key: string; description: string | null }>>`
          select n.ref_key, max(n.description) as description
          from ${nomenclatureTable} n
          where n.ref_key = any(${[...itemKeys]}::text[])
          group by n.ref_key
        `
      : Promise.resolve([]),
    storeKeys.size > 0
      ? prisma.$queryRaw<Array<{ ref_key: string; description: string | null }>>`
          select m.ref_key, max(m.description) as description
          from ${storesTable} m
          where m.ref_key = any(${[...storeKeys]}::text[])
          group by m.ref_key
        `
      : Promise.resolve([])
  ]);

  const itemNames = new Map(itemNameRows.map((row) => [row.ref_key, row.description]));
  const storeNames = new Map(storeNameRows.map((row) => [row.ref_key, row.description]));
  const nameOf = (names: Map<string, string | null>, key: string) => {
    const name = names.get(key);
    return name && name !== key ? name : key;
  };

  type StoreAggregate = {
    reportCount: number;
    lineCount: number;
    quantity: number;
    revenue: number;
    listRevenue: number;
    discountPct: number;
    items: Map<
      string,
      {
        reportCount: number;
        lineCount: number;
        quantity: number;
        revenue: number;
        listRevenue: number;
        discountPct: number;
      }
    >;
  };

  const promotionAggregates = new Map<string, { stores: Map<string, StoreAggregate> }>();
  let matchedSummary: AttributionRow | null = null;

  for (const row of attributedRows) {
    if (!row.promo_key || !row.store_key) {
      matchedSummary = row;
      continue;
    }

    let promotion = promotionAggregates.get(row.promo_key);
    if (!promotion) {
      promotion = { stores: new Map() };
      promotionAggregates.set(row.promo_key, promotion);
    }

    let store = promotion.stores.get(row.store_key);
    if (!store) {
      store = {
        reportCount: 0,
        lineCount: 0,
        quantity: 0,
        revenue: 0,
        listRevenue: 0,
        discountPct: 0,
        items: new Map()
      };
      promotion.stores.set(row.store_key, store);
    }

    const quantity = Number(row.quantity ?? 0);
    const revenue = Number(row.revenue ?? 0);
    const listRevenue = Number(row.list_revenue ?? 0);
    const reportCount = Number(row.report_count ?? 0);
    const lineCount = Number(row.line_count ?? 0);
    const discountPct = Number(row.discount_pct ?? 0);

    if (row.item_key) {
      let item = store.items.get(row.item_key);
      if (!item) {
        item = {
          reportCount: 0,
          lineCount: 0,
          quantity: 0,
          revenue: 0,
          listRevenue: 0,
          discountPct: 0
        };
        store.items.set(row.item_key, item);
      }
      item.reportCount += reportCount;
      item.lineCount += lineCount;
      item.quantity += quantity;
      item.revenue += revenue;
      item.listRevenue += listRevenue;
      item.discountPct = Math.max(item.discountPct, discountPct);
      continue;
    }

    store.reportCount += reportCount;
    store.lineCount += lineCount;
    store.quantity += quantity;
    store.revenue += revenue;
    store.listRevenue += listRevenue;
    store.discountPct = Math.max(store.discountPct, discountPct);
  }

  const promotionsResult: MarketingPromotion[] = [];
  for (const [promoKey, aggregate] of promotionAggregates) {
    const meta = promotions.find((promotion) => promotion.key === promoKey);
    const stores: MarketingPromotionStore[] = [...aggregate.stores.entries()]
      .map(([storeKey, store]) => {
        const storeDiscount = Math.max(store.listRevenue - store.revenue, 0);
        const items = [...store.items.entries()]
          .map(([itemKey, item]) => {
            const itemDiscount = Math.max(item.listRevenue - item.revenue, 0);
            return {
              key: itemKey,
              name: nameOf(itemNames, itemKey),
              reportCount: item.reportCount,
              lineCount: item.lineCount,
              quantity: item.quantity,
              revenue: item.revenue,
              listRevenue: item.listRevenue,
              discountAmount: itemDiscount,
              discountPct: item.discountPct,
              avgPrice: item.quantity > 0 ? item.revenue / item.quantity : 0
            };
          })
          .sort((left, right) => right.revenue - left.revenue);

        return {
          key: storeKey,
          name: nameOf(storeNames, storeKey),
          reportCount: store.reportCount,
          lineCount: store.lineCount,
          quantity: store.quantity,
          itemCount: store.items.size,
          revenue: store.revenue,
          listRevenue: store.listRevenue,
          discountAmount: storeDiscount,
          discountPct: store.discountPct,
          avgCheck: store.reportCount > 0 ? store.revenue / store.reportCount : 0,
          items
        };
      })
      .sort((left, right) => right.revenue - left.revenue);

    // A retail report belongs to a single store, so promotion-level report
    // counts are the sum over its stores.
    const reportCount = stores.reduce((total, store) => total + store.reportCount, 0);
    const lineCount = stores.reduce((total, store) => total + store.lineCount, 0);
    const revenue = stores.reduce((total, store) => total + store.revenue, 0);
    const listRevenue = stores.reduce((total, store) => total + store.listRevenue, 0);
    const discountAmount = Math.max(listRevenue - revenue, 0);
    const discountPercents = stores.map((store) => store.discountPct).filter((pct) => pct > 0);
    // Rules of one promotion may repeat a segment, so the assortment is the set
    // of distinct items the promotion can apply to, not the sum over its rules.
    const assortmentSize = new Set(
      rules.filter((rule) => rule.promoKey === promoKey).flatMap((rule) => rule.itemKeys)
    ).size;

    promotionsResult.push({
      key: promoKey,
      name: meta?.name ?? promoKey,
      number: meta?.number ?? null,
      status: promotionStatus(meta?.startsOn ?? null, meta?.endsOn ?? null),
      startsOn: meta?.startsOn ?? null,
      endsOn: meta?.endsOn ?? null,
      discountPctMin: discountPercents.length > 0 ? Math.min(...discountPercents) : 0,
      discountPctMax: discountPercents.length > 0 ? Math.max(...discountPercents) : 0,
      reportCount,
      lineCount,
      quantity: stores.reduce((total, store) => total + store.quantity, 0),
      itemCount: new Set(stores.flatMap((store) => store.items.map((item) => item.key))).size,
      assortmentSize,
      storeCount: stores.length,
      revenue,
      listRevenue,
      discountAmount,
      avgCheck: reportCount > 0 ? revenue / reportCount : 0,
      revenuePerDiscount: discountAmount > 0 ? revenue / discountAmount : 0,
      stores
    });
  }

  promotionsResult.sort((left, right) => right.revenue - left.revenue);

  const storeIndex = new Map<string, MarketingStore>();
  const storesResult: MarketingStore[] = storeRows.map((row) => {
    const store: MarketingStore = {
      key: row.store_key,
      name: nameOf(storeNames, row.store_key),
      totalReports: Number(row.report_count ?? 0),
      totalRevenue: Number(row.revenue ?? 0),
      promoReports: 0,
      promoRevenue: 0,
      promoDiscountAmount: 0,
      promoQuantity: 0,
      promoItemCount: 0,
      promotionCount: 0,
      promoSharePct: 0
    };
    storeIndex.set(store.key, store);
    return store;
  });

  const storePromotionKeys = new Map<string, Set<string>>();
  const storeItemKeys = new Map<string, Set<string>>();
  for (const promotion of promotionsResult) {
    for (const store of promotion.stores) {
      const target = storeIndex.get(store.key);
      if (!target) {
        continue;
      }

      target.promoRevenue += store.revenue;
      target.promoDiscountAmount += store.discountAmount;
      target.promoQuantity += store.quantity;
      target.promoReports += store.reportCount;

      const promotionKeys = storePromotionKeys.get(store.key) ?? new Set<string>();
      promotionKeys.add(promotion.key);
      storePromotionKeys.set(store.key, promotionKeys);

      const items = storeItemKeys.get(store.key) ?? new Set<string>();
      for (const item of store.items) {
        items.add(item.key);
      }
      storeItemKeys.set(store.key, items);
    }
  }

  for (const store of storesResult) {
    store.promotionCount = storePromotionKeys.get(store.key)?.size ?? 0;
    store.promoItemCount = storeItemKeys.get(store.key)?.size ?? 0;
    store.promoSharePct =
      store.totalRevenue > 0 ? (store.promoRevenue / store.totalRevenue) * 100 : 0;
  }

  const totalRevenue = storesResult.reduce((total, store) => total + store.totalRevenue, 0);
  const totalReports = storesResult.reduce((total, store) => total + store.totalReports, 0);
  const promoRevenue = promotionsResult.reduce((total, promotion) => total + promotion.revenue, 0);
  const promoListRevenue = promotionsResult.reduce(
    (total, promotion) => total + promotion.listRevenue,
    0
  );
  const promoDiscountAmount = promotionsResult.reduce(
    (total, promotion) => total + promotion.discountAmount,
    0
  );
  const promoReportCount = Number(matchedSummary?.report_count ?? 0);
  const promoLineCount = Number(matchedSummary?.line_count ?? 0);
  const promoItemCount = Number(matchedSummary?.item_count ?? 0);
  const promoStoreCount = storesResult.filter((store) => store.promoRevenue > 0).length;
  const periodPromotions = promotions.filter((promotion) => promotionOverlaps(promotion, params));

  return {
    period: params.period,
    summary: {
      totalRevenue,
      totalReports,
      promoRevenue,
      promoListRevenue,
      promoDiscountAmount,
      promoQuantity: promotionsResult.reduce((total, promotion) => total + promotion.quantity, 0),
      promoReportCount,
      promoLineCount,
      promoItemCount,
      promoStoreCount: storesResult.filter((store) => store.promoRevenue > 0).length,
      promotionCount: periodPromotions.length,
      promotionWithSalesCount: promotionsResult.length,
      activePromotionCount: periodPromotions.filter(
        (promotion) => promotionStatus(promotion.startsOn, promotion.endsOn) === "active"
      ).length,
      promoSharePct: totalRevenue > 0 ? (promoRevenue / totalRevenue) * 100 : 0,
      avgDiscountPct: promoListRevenue > 0 ? (promoDiscountAmount / promoListRevenue) * 100 : 0,
      avgCheck: promoReportCount > 0 ? promoRevenue / promoReportCount : 0,
      revenuePerDiscount: promoDiscountAmount > 0 ? promoRevenue / promoDiscountAmount : 0
    },
    promotions: promotionsResult,
    stores: storesResult
  };
}
