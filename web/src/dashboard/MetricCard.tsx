import type { ReactNode } from "react";
import { MetricLabel } from "../MetricHint";
import type { MetricId, MetricStatus } from "../metric-definitions";

export function MetricCard({
  icon,
  metricId,
  label,
  value,
  detail,
  status,
  coveragePct,
  asOf,
  reason
}: {
  icon: ReactNode;
  metricId: MetricId;
  label?: string;
  value: string | null;
  detail?: ReactNode;
  status?: MetricStatus;
  coveragePct?: number;
  asOf?: string | null;
  reason?: string;
}) {
  const resolvedStatus = value === null ? "unavailable" : status;
  return (
    <div className={`metric-card${resolvedStatus ? ` metric-card-${resolvedStatus}` : ""}`}>
      <div className="metric-icon">{icon}</div>
      <MetricLabel
        metricId={metricId}
        status={resolvedStatus}
        coveragePct={coveragePct}
        asOf={asOf}
        reason={reason}
      >
        {label}
      </MetricLabel>
      <strong>{value ?? "Нет данных"}</strong>
      {detail || reason ? <small className="metric-detail">{detail ?? reason}</small> : null}
    </div>
  );
}
