import { useEffect, useState } from "react";
import { api } from "../api";
import type { MarketingPromotion, MarketingReport, SalesPeriod } from "../api";
import { formatDate, formatDecimal } from "../format";
import type { LoadState, DateRangeValue } from "./types";
import { MarketingReportBody } from "./MarketingReportBody";

export function MarketingReports({ dateRange, view }: { dateRange: DateRangeValue; view: string }) {
  const period: SalesPeriod = "day";
  const [state, setState] = useState<LoadState<MarketingReport>>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    api
      .marketingReport({ period, ...dateRange }, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          setState({ status: "success", data: report });
        }
      })
      .catch((caught) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({
          status: "error",
          error: caught instanceof Error ? caught.message : "Не удалось загрузить маркетинговый отчет"
        });
      });

    return () => controller.abort();
  }, [dateRange.from, dateRange.to, period]);

  return (
    <section className="reports-section">

      {state.status === "loading" ? <div className="empty-state">Загружаем маркетинговый отчет</div> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}

      {state.status === "success" ? (
        <MarketingReportBody report={state.data} view={view} />
      ) : null}
    </section>
  );
}

export type PromotionSortKey =
  | "name"
  | "startsOn"
  | "discountPctMax"
  | "storeCount"
  | "itemCount"
  | "reportCount"
  | "quantity"
  | "revenue"
  | "discountAmount"
  | "revenuePerDiscount";

export const promotionStatusLabels: Record<MarketingPromotion["status"], string> = {
  active: "активна",
  finished: "завершена",
  upcoming: "предстоит"
};

export const promotionStatusOptions: Array<{ value: "all" | MarketingPromotion["status"]; label: string }> = [
  { value: "all", label: "Все" },
  { value: "active", label: "Активные" },
  { value: "finished", label: "Завершенные" }
];

export function formatDiscountPct(min: number, max: number) {
  if (min === 0 && max === 0) {
    return "—";
  }

  const formatted = (value: number) => `${formatDecimal(value, 2)}%`;
  return min === max ? formatted(min) : `${formatted(min)}–${formatted(max)}`;
}

export function formatPromotionPeriod(startsOn: string | null, endsOn: string | null) {
  if (!startsOn && !endsOn) {
    return "—";
  }

  if (!startsOn || !endsOn) {
    return formatDate(startsOn ?? endsOn);
  }

  return `${formatDate(startsOn)} — ${formatDate(endsOn)}`;
}
