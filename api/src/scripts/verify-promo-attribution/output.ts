import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { getMarketingReport } from "../../services/marketing.js";
import type { Args } from "./args.js";
import type { Mismatch } from "./compare.js";
import { round } from "./queries.js";
import type { LineRow, NearMissRow, PerPromotionRow, TotalsRow } from "./queries.js";

type MarketingReport = Awaited<ReturnType<typeof getMarketingReport>>;

function csvValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",;\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function writeOutputsAndReport(
  args: Args,
  outDir: string,
  perPromotion: PerPromotionRow[],
  totals: TotalsRow,
  lines: LineRow[],
  nearMisses: NearMissRow[],
  periodPromotionCount: number,
  report: MarketingReport,
  mismatches: Mismatch[]
): void {
  const summary = report.summary;

  const summaryPayload = {
    period: { from: args.from.toISOString(), to: args.to.toISOString() },
    tolerance: args.tolerance,
    generatedAt: new Date().toISOString(),
    consistent: mismatches.length === 0,
    service: {
      promoRevenue: summary.promoRevenue,
      promoDiscountAmount: summary.promoDiscountAmount,
      promoReportCount: summary.promoReportCount,
      promoLineCount: summary.promoLineCount,
      promoItemCount: summary.promoItemCount,
      promoStoreCount: summary.promoStoreCount,
      promotionCount: summary.promotionCount,
      promotionWithSalesCount: summary.promotionWithSalesCount,
      promoQuantity: summary.promoQuantity
    },
    crossCheck: {
      revenue: totals.revenue,
      discountAmount: Math.max(totals.list_revenue - totals.revenue, 0),
      lineCount: Number(totals.line_count),
      reportCount: Number(totals.report_count),
      itemCount: Number(totals.item_count),
      storeCount: Number(totals.store_count),
      promotionCount: periodPromotionCount,
      quantity: totals.quantity
    },
    promotions: perPromotion.map((row) => ({
      promoKey: row.promo_key,
      name: row.promo_name,
      number: row.promo_number,
      reportCount: Number(row.report_count),
      lineCount: Number(row.line_count),
      itemCount: Number(row.item_count),
      quantity: row.quantity,
      revenue: row.revenue,
      listRevenue: row.list_revenue,
      discountAmount: round(Math.max(row.list_revenue - row.revenue, 0), 2),
      discountPct: row.discount_pct
    })),
    mismatches
  };

  const header = [
    "line_id", "document_date", "report_key", "store_key", "item_key", "quantity",
    "price", "revenue", "list_revenue", "implied_discount_pct", "promo_key", "rule_discount_pct"
  ].join(";");
  const csv = [
    header,
    ...lines.map((row) =>
      [
        row.line_id,
        row.document_date.toISOString().slice(0, 10),
        row.report_key,
        row.store_key,
        row.item_key,
        row.quantity,
        row.list_revenue / row.quantity,
        row.revenue,
        row.list_revenue,
        round(row.implied_pct, 4),
        row.promo_key,
        row.rule_pct
      ]
        .map(csvValue)
        .join(";")
    )
  ].join("\n");

  writeFileSync(resolve(outDir, "attribution-lines.csv"), `${csv}\n`, "utf8");
  writeFileSync(resolve(outDir, "attribution-summary.json"), `${JSON.stringify(summaryPayload, null, 2)}\n`, "utf8");
  writeFileSync(
    resolve(outDir, "near-miss-lines.json"),
    `${JSON.stringify(
      {
        tolerance: args.tolerance,
        note: "Строки, чья ближайшая скидка акции отличается от фактической больше допуска, но не больше чем на 0.5 п.п.",
        total: nearMisses.length > 0 ? Number(nearMisses[0].near_miss_count) : 0,
        lines: nearMisses.map((row) => ({
          lineId: Number(row.line_id),
          date: row.document_date.toISOString().slice(0, 10),
          storeKey: row.store_key,
          itemKey: row.item_key,
          promoKey: row.promo_key,
          rulePct: row.rule_pct,
          impliedPct: round(row.implied_pct, 4),
          deviation: round(row.deviation, 4)
        }))
      },
      null,
      2
    )}\n`,
    "utf8"
  );

  console.log(`Период: ${args.from.toISOString().slice(0, 10)} — ${args.to.toISOString().slice(0, 10)}`);
  console.log(
    `Акций в периоде: сервис ${summary.promotionCount}, пересчёт ${periodPromotionCount}; ` +
      `с продажами: сервис ${summary.promotionWithSalesCount}, пересчёт ${perPromotion.length}`
  );
  console.log(
    `Выручка по акциям: сервис ${round(summary.promoRevenue, 2)}, пересчёт ${round(totals.revenue, 2)}`
  );
  console.log(
    `Скидка по акциям: сервис ${round(summary.promoDiscountAmount, 2)}, пересчёт ${round(Math.max(totals.list_revenue - totals.revenue, 0), 2)}`
  );
  console.log(
    `Строк: сервис ${summary.promoLineCount}, пересчёт ${Number(totals.line_count)}; ` +
      `отчетов: ${summary.promoReportCount} / ${Number(totals.report_count)}; ` +
      `товаров: ${summary.promoItemCount} / ${Number(totals.item_count)}; ` +
      `магазинов: ${summary.promoStoreCount} / ${Number(totals.store_count)}`
  );
  console.log(`Строк в CSV: ${lines.length} (лимит ${args.lineLimit}); около-допусковых строк: ${nearMisses.length > 0 ? Number(nearMisses[0].near_miss_count) : 0}`);

  if (mismatches.length === 0) {
    console.log("Расхождений нет: независимый пересчёт совпал с отчётом сервиса.");
  } else {
    console.error(`Расхождения (${mismatches.length}):`);
    for (const mismatch of mismatches) {
      console.error(`  ${mismatch.scope}: ${mismatch.field} — сервис ${mismatch.service}, пересчёт ${mismatch.crossCheck}`);
    }
  }
}
