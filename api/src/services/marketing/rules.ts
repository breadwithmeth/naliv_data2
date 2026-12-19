import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { reportGeneration } from "../../lib/report-generation.js";
import type { PromotionMeta, PromotionRule, PromotionRuleSet } from "./shared.js";
import { EMPTY_REF, attributionTables, qualifiedTable } from "./shared.js";

/**
 * Item composition of a 1C nomenclature segment. 1C keeps the composition of a
 * segment inside the catalog's data-composition schema; the
 * "ФормированиеСегмента" settings variant holds the explicit item list that the
 * promotion discount rule applies to, while the "ВыводСегмента" variant only
 * selects output fields.
 */
function parseSegmentItems(schema: string | null | undefined) {
  if (!schema) {
    return [];
  }

  let xml: string;
  try {
    xml = Buffer.from(schema.replace(/\s+/g, ""), "base64").toString("utf8");
  } catch {
    return [];
  }

  const variant = xml.match(
    /<settingsVariant>\s*<dcsset:name[^>]*>\s*ФормированиеСегмента\s*<\/dcsset:name>[\s\S]*?<\/settingsVariant>/
  );
  const scope = variant ? variant[0] : xml;
  const keys = [
    ...scope.matchAll(/d6p1:CatalogRef\.Номенклатура[^>]*>\s*([0-9a-fA-F-]{36})\s*</g)
  ].map((match) => match[1].toLowerCase());

  return [...new Set(keys)];
}

let cachedRuleSet: { generation: number; readinessBinding: string | undefined; expiresAt: number; rules: PromotionRuleSet } | null = null;

/**
 * Promotion documents, the stores they cover, and the discount rules they
 * apply. Rules follow the report generation and TTL so a completed sync cannot
 * repopulate new report caches with a stale rule set. Segment compositions are
 * parsed once per retained rule set instead of once per request.
 */
export async function loadPromotionRules(readinessBinding?: string): Promise<PromotionRuleSet> {
  const ttlMs = config.REPORT_CACHE_TTL_SECONDS * 1000;
  const generation = reportGeneration.value;
  if (ttlMs > 0 && cachedRuleSet?.generation === generation &&
      cachedRuleSet.readinessBinding === readinessBinding && cachedRuleSet.expiresAt > Date.now()) {
    return cachedRuleSet.rules;
  }

  const promotionsTable = qualifiedTable(attributionTables.promotions);
  const promotionDiscountsTable = qualifiedTable(attributionTables.rules);
  const promotionStoresTable = qualifiedTable(attributionTables.promotionStores);
  const discountsTable = qualifiedTable(attributionTables.discounts);
  const segmentsTable = qualifiedTable(attributionTables.segments);
  const storesTable = qualifiedTable(attributionTables.stores);

  const [ruleRows, storeRows, catalogStoreRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        promo_key: string;
        promo_number: string | null;
        promo_name: string | null;
        promo_starts_on: string | null;
        promo_ends_on: string | null;
        dlya_vseh_magazinov: boolean | null;
        rule_starts_on: string | null;
        rule_ends_on: string | null;
        rule_store_key: string | null;
        discount_key: string;
        discount_pct: number;
        segment_schema: string | null;
      }>
    >`
      select
        a.ref_key as promo_key,
        a.number as promo_number,
        nullif(a.naimenovanie_aktsii, '') as promo_name,
        a.data_nachala_deystviya::text as promo_starts_on,
        a.data_okonchaniya_deystviya::text as promo_ends_on,
        a.dlya_vseh_magazinov,
        d.data_nachala::text as rule_starts_on,
        d.data_okonchaniya::text as rule_ends_on,
        nullif(d.magazin_key, ${EMPTY_REF}) as rule_store_key,
        s.ref_key as discount_key,
        round(coalesce(s.znachenie_skidki_natsenki, 0)::numeric, 2)::float8 as discount_pct,
        segment.shema_komponovki_dannyh_base64_data as segment_schema
      from ${promotionsTable} a
      join ${promotionDiscountsTable} d on d."_parent_ref_key" = a.ref_key
      join ${discountsTable} s on s.ref_key = d.skidka_natsenka_key
      left join ${segmentsTable} segment
        on segment.ref_key = s.segment_nomenklatury_predostavleniya_key
      where a.deletion_mark is not true
        and a.posted = true
        and s.sposob_predostavleniya = 'Процент'
        and coalesce(s.znachenie_skidki_natsenki, 0) > 0
      order by a.date desc, a.ref_key, s.ref_key
    `,
    prisma.$queryRaw<Array<{ promo_key: string; store_key: string }>>`
      select distinct
        m."_parent_ref_key" as promo_key,
        m.magazin_key as store_key
      from ${promotionStoresTable} m
      where m.magazin_key is not null and m.magazin_key <> ${EMPTY_REF}
    `,
    prisma.$queryRaw<Array<{ store_key: string }>>`
      select distinct m.ref_key as store_key
      from ${storesTable} m
      where m.deletion_mark is not true and m.ref_key <> ${EMPTY_REF}
    `
  ]);

  const promoStores = new Map<string, string[]>();
  for (const row of storeRows) {
    const stores = promoStores.get(row.promo_key);
    if (stores) {
      stores.push(row.store_key);
    } else {
      promoStores.set(row.promo_key, [row.store_key]);
    }
  }
  const everyStore = catalogStoreRows.map((row) => row.store_key);

  const promotions: PromotionMeta[] = [];
  const seenPromotions = new Set<string>();
  const rules: PromotionRule[] = [];

  for (const row of ruleRows) {
    if (!seenPromotions.has(row.promo_key)) {
      seenPromotions.add(row.promo_key);
      promotions.push({
        key: row.promo_key,
        name: row.promo_name ?? row.promo_number ?? row.promo_key,
        number: row.promo_number,
        startsOn: row.promo_starts_on?.slice(0, 10) ?? null,
        endsOn: row.promo_ends_on?.slice(0, 10) ?? null
      });
    }

    // A rule is only effective while both the rule schedule and the promotion
    // itself are running, and the two windows are stored separately.
    const startsOn = [row.rule_starts_on, row.promo_starts_on].filter(
      (value): value is string => Boolean(value)
    );
    const endsOn = [row.rule_ends_on, row.promo_ends_on].filter(
      (value): value is string => Boolean(value)
    );
    const windowStart = startsOn.length > 0 ? startsOn.reduce((a, b) => (a > b ? a : b)) : null;
    const windowEnd = endsOn.length > 0 ? endsOn.reduce((a, b) => (a < b ? a : b)) : null;
    if (!windowStart || !windowEnd || windowStart >= windowEnd) {
      continue;
    }

    const storeKeys = row.rule_store_key
      ? [row.rule_store_key]
      : row.dlya_vseh_magazinov === true
        ? everyStore
        : (promoStores.get(row.promo_key) ?? []);

    rules.push({
      ruleKey: `${row.promo_key}:${row.discount_key}`,
      promoKey: row.promo_key,
      discountPct: Number(row.discount_pct ?? 0),
      windowStart,
      windowEnd,
      storeKeys,
      itemKeys: parseSegmentItems(row.segment_schema)
    });
  }

  const ruleSet: PromotionRuleSet = { rules, promotions };
  cachedRuleSet = ttlMs > 0 && generation === reportGeneration.value
    ? { generation, readinessBinding, expiresAt: Date.now() + ttlMs, rules: ruleSet }
    : null;
  return ruleSet;
}
