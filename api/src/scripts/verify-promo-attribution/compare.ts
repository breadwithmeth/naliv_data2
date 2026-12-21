import type { getMarketingReport } from "../../services/marketing.js";
import type { PerPromotionRow, TotalsRow } from "./queries.js";
import { round } from "./queries.js";

type MarketingReport = Awaited<ReturnType<typeof getMarketingReport>>;

export type Mismatch = { scope: string; field: string; service: number; crossCheck: number };

function compareNumber(
  mismatches: Mismatch[],
  scope: string,
  field: string,
  service: number,
  crossCheck: number
): void {
  if (Math.abs(service - crossCheck) > 0.01) {
    mismatches.push({ scope, field, service: round(service, 2), crossCheck: round(crossCheck, 2) });
  }
}

export function computeMismatches(
  perPromotion: PerPromotionRow[],
  totals: TotalsRow,
  periodPromotionCount: number,
  report: MarketingReport
): Mismatch[] {
  const mismatches: Mismatch[] = [];
  const serviceByKey = new Map(report.promotions.map((promotion) => [promotion.key, promotion]));

  for (const row of perPromotion) {
    const promotion = serviceByKey.get(row.promo_key);
    if (!promotion) {
      mismatches.push({
        scope: row.promo_key,
        field: "отсутствует в отчёте сервиса",
        service: 0,
        crossCheck: Number(row.line_count)
      });
      continue;
    }

    const scope = `${promotion.name} (${row.promo_key})`;
    compareNumber(mismatches, scope, "выручка", Number(promotion.revenue), row.revenue);
    compareNumber(mismatches, scope, "выручка по прайсу", Number(promotion.listRevenue), row.list_revenue);
    compareNumber(mismatches, scope, "количество", Number(promotion.quantity), row.quantity);
    compareNumber(mismatches, scope, "отчетов", Number(promotion.reportCount), Number(row.report_count));
    compareNumber(mismatches, scope, "строк", Number(promotion.lineCount), Number(row.line_count));
    compareNumber(mismatches, scope, "товаров", Number(promotion.itemCount), Number(row.item_count));
    compareNumber(
      mismatches,
      scope,
      "скидка",
      Number(promotion.discountAmount),
      Math.max(row.list_revenue - row.revenue, 0)
    );
  }

  for (const [key, promotion] of serviceByKey) {
    if (!perPromotion.some((row) => row.promo_key === key)) {
      if (promotion.lineCount > 0) {
        mismatches.push({ scope: promotion.name, field: "лишняя акция в отчёте", service: promotion.lineCount, crossCheck: 0 });
      }
    }
  }

  const summary = report.summary;
  compareNumber(mismatches, "сводка", "выручка по акциям", Number(summary.promoRevenue), totals.revenue);
  compareNumber(
    mismatches,
    "сводка",
    "скидка по акциям",
    Number(summary.promoDiscountAmount),
    Math.max(totals.list_revenue - totals.revenue, 0)
  );
  compareNumber(mismatches, "сводка", "строк", Number(summary.promoLineCount), Number(totals.line_count));
  compareNumber(mismatches, "сводка", "отчетов", Number(summary.promoReportCount), Number(totals.report_count));
  compareNumber(mismatches, "сводка", "товаров", Number(summary.promoItemCount), Number(totals.item_count));
  compareNumber(mismatches, "сводка", "магазинов", Number(summary.promoStoreCount), Number(totals.store_count));
  compareNumber(mismatches, "сводка", "акций", Number(summary.promotionCount), periodPromotionCount);
  compareNumber(
    mismatches,
    "сводка",
    "акций с продажами",
    Number(summary.promotionWithSalesCount),
    perPromotion.length
  );
  compareNumber(mismatches, "сводка", "количество", Number(summary.promoQuantity), totals.quantity);
  return mismatches;
}
