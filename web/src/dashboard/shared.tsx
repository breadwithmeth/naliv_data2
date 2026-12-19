import { ShieldCheck } from "lucide-react";
import { api } from "../api";
import type { SalesPeriod } from "../api";
import type { MetricId } from "../metric-definitions";
import type { DateRangeValue } from "./types";
import { MetricCard } from "./MetricCard";

export const periodOptions: Array<{ value: SalesPeriod; label: string }> = [
  { value: "day", label: "Дни" },
  { value: "week", label: "Недели" },
  { value: "month", label: "Месяцы" }
];


// Mirrors `currentMonthRange` in `api/src/lib/report-range.ts`, which applies the
// same window when a request carries no range: the form always shows the month
// the report was built from, so a blank range can never read as "all years".
export function currentMonthRange(): DateRangeValue {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));

  return {
    from: first.toISOString().slice(0, 10),
    to: last.toISOString().slice(0, 10)
  };
}


export function UnavailableMetricPanel({ title, metrics, initiallyOpen = false }: {
  title: string;
  metrics: Array<{ metricId: MetricId; reason: string }>;
  initiallyOpen?: boolean;
}) {
  return <details className="report-disclosure" open={initiallyOpen}>
    <summary>{title}</summary>
    <p className="availability-summary">Для этих показателей пока недостаточно данных. Они не заменяются нулем.</p>
    <div className="metric-grid report-metric-grid">
      {metrics.map((item) => <MetricCard key={item.metricId} icon={<ShieldCheck size={18} />} metricId={item.metricId} value={null} status="unavailable" reason={item.reason} />)}
    </div>
  </details>;
}
