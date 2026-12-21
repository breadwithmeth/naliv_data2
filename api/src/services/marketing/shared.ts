import { Prisma } from "@prisma/client";
import { config } from "../../config.js";
import type { SalesPeriod } from "../reports.js";

export const attributionTables = {
  promotions: "document_marketingovaya_aktsiya",
  rules: "document_marketingovaya_aktsiya_skidki_natsenki",
  promotionStores: "document_marketingovaya_aktsiya_magaziny",
  discounts: "catalog_skidki_natsenki",
  segments: "catalog_segmenty_nomenklatury",
  stores: "catalog_magaziny",
  items: "catalog_nomenklatura"
} as const;
export const attributionTableNames = new Set<string>(Object.values(attributionTables));

export function qualifiedTable(tableName: string) {
  const schema = `"${config.PGSCHEMA.replaceAll('"', '""')}"`;
  const table = `"${tableName.replaceAll('"', '""')}"`;
  return Prisma.raw(`${schema}.${table}`);
}

export type MarketingParams = {
  period: SalesPeriod;
  from?: Date;
  to?: Date;
};

export const EMPTY_REF = "00000000-0000-0000-0000-000000000000";
export const UNKNOWN_STORE = "Без магазина";

/**
 * Retail-report lines do not carry the discount reference, so a sale is
 * attributed to a promotion when the store, the sale date, the item and the
 * discount that is visibly baked into the line all agree with one of the
 * promotion's discount rules.
 *
 * The line discount is derived as 1 - summa / (kolichestvo * tsena), where
 * `tsena` is the price before the promotion discount. `summa` is stored with
 * two decimals, so the derived percentage is off by up to ~0.05 pp on a
 * 100-tenge line. A 0.25 pp window absorbs that rounding while staying well
 * inside the 0.3 pp gap between the closest distinct rule percentages on the
 * same store (for example 10.4 and 10.7).
 */
export const DISCOUNT_TOLERANCE_PCT = 0.25;

export type MarketingPromotionItem = {
  key: string;
  name: string;
  reportCount: number;
  lineCount: number;
  quantity: number;
  revenue: number;
  listRevenue: number;
  discountAmount: number;
  discountPct: number;
  avgPrice: number;
};

export type MarketingPromotionStore = {
  key: string;
  name: string;
  reportCount: number;
  lineCount: number;
  quantity: number;
  itemCount: number;
  revenue: number;
  listRevenue: number;
  discountAmount: number;
  discountPct: number;
  avgCheck: number;
  items: MarketingPromotionItem[];
};

export type MarketingPromotion = {
  key: string;
  name: string;
  number: string | null;
  status: "active" | "finished" | "upcoming";
  startsOn: string | null;
  endsOn: string | null;
  discountPctMin: number;
  discountPctMax: number;
  reportCount: number;
  lineCount: number;
  quantity: number;
  itemCount: number;
  assortmentSize: number;
  storeCount: number;
  revenue: number;
  listRevenue: number;
  discountAmount: number;
  avgCheck: number;
  revenuePerDiscount: number;
  stores: MarketingPromotionStore[];
};

export type MarketingStore = {
  key: string;
  name: string;
  totalReports: number;
  totalRevenue: number;
  promoReports: number;
  promoRevenue: number;
  promoDiscountAmount: number;
  promoQuantity: number;
  promoItemCount: number;
  promotionCount: number;
  promoSharePct: number;
};

export type PromotionRule = {
  ruleKey: string;
  promoKey: string;
  discountPct: number;
  windowStart: string;
  windowEnd: string;
  storeKeys: string[];
  itemKeys: string[];
};

export type PromotionMeta = {
  key: string;
  name: string;
  number: string | null;
  startsOn: string | null;
  endsOn: string | null;
};

export type PromotionRuleSet = {
  rules: PromotionRule[];
  promotions: PromotionMeta[];
};

export type AttributionRow = {
  promo_key: string | null;
  store_key: string | null;
  item_key: string | null;
  report_count: bigint | number;
  line_count: bigint | number;
  item_count: bigint | number;
  quantity: number | null;
  revenue: number | null;
  list_revenue: number | null;
  discount_pct: number | null;
};

export type MarketingReport = {
  period: SalesPeriod;
  summary: {
    totalRevenue: number;
    totalReports: number;
    promoRevenue: number;
    promoListRevenue: number;
    promoDiscountAmount: number;
    promoQuantity: number;
    promoReportCount: number;
    promoLineCount: number;
    promoItemCount: number;
    promoStoreCount: number;
    promotionCount: number;
    promotionWithSalesCount: number;
    activePromotionCount: number;
    promoSharePct: number;
    avgDiscountPct: number;
    avgCheck: number;
    revenuePerDiscount: number;
  };
  promotions: MarketingPromotion[];
  stores: MarketingStore[];
};

export function retailReportFilters(params: MarketingParams) {
  const filters: Prisma.Sql[] = [
    Prisma.sql`r.date is not null`,
    Prisma.sql`r.deletion_mark is not true`,
    Prisma.sql`r.posted = true`,
    Prisma.sql`r.summa_dokumenta > 0`
  ];

  if (params.from) {
    filters.push(Prisma.sql`r.date >= ${params.from}`);
  }

  if (params.to) {
    filters.push(Prisma.sql`r.date < ${params.to}`);
  }

  return Prisma.join(filters, " and ");
}

export function promotionStatus(
  startsOn: string | null,
  endsOn: string | null
): "active" | "finished" | "upcoming" {
  const today = new Date().toISOString().slice(0, 10);

  if (startsOn && today < startsOn) {
    return "upcoming";
  }

  if (endsOn && today >= endsOn) {
    return "finished";
  }

  return "active";
}

export function promotionOverlaps(promotion: PromotionMeta, params: MarketingParams) {
  const from = params.from?.toISOString().slice(0, 10);
  const to = params.to?.toISOString().slice(0, 10);

  if (promotion.startsOn && to && promotion.startsOn >= to) {
    return false;
  }

  if (promotion.endsOn && from && promotion.endsOn <= from) {
    return false;
  }

  return true;
}
