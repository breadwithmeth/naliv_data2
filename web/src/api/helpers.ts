import type { TurnoverRequest } from "../../../api/src/services/turnover-types";
import type { MarketingCompensationFilters, ReportDateRange, YearComparisonRequest } from "./types-core";

export function appendReportParams(params: URLSearchParams, filters: ReportDateRange) {
  if (filters.from) {
    params.set("from", filters.from);
  }

  if (filters.to) {
    params.set("to", nextDate(filters.to));
  }
}

export function marketingCompensationParams(filters: MarketingCompensationFilters): URLSearchParams {
  const params = new URLSearchParams();
  appendReportParams(params, filters);
  if (filters.activityKey) params.set("activityKey", filters.activityKey);
  if (filters.includeIncomplete !== undefined) params.set("includeIncomplete", String(filters.includeIncomplete));
  if (filters.calculationMode !== undefined) params.set("calculationMode", filters.calculationMode);
  return params;
}

export function nextDate(value: string) {
  const parts = value.split("-").map((part) => Number(part));
  const [year, month, day] = parts;

  if (!year || !month || !day) {
    return value;
  }

  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return date.toISOString().slice(0, 10);
}

export function yearComparisonParams(filters: YearComparisonRequest): URLSearchParams {
  const params = new URLSearchParams({
    from: filters.from,
    to: filters.to,
    cohort: filters.cohort
  });
  if (filters.cohort === "custom") {
    for (const key of filters.comparableStore ?? []) {
      params.append("comparableStore", key);
    }
  }
  return params;
}

export function turnoverParams(filters: TurnoverRequest): URLSearchParams {
  const params = new URLSearchParams();
  const fields = [
    "from", "to", "comparisonFrom", "comparisonTo", "storeScope", "excludeZero", "includeIncomplete", "warehouse",
    "brand", "sku", "search", "mode", "groupBy", "horizon", "risk", "sort", "profile", "auditGroup", "generation"
  ] as const;
  for (const field of fields) {
    const value = filters[field];
    if (value !== undefined && String(value).trim() !== "") {
      params.set(field, field === "auditGroup" ? String(value) : String(value).trim());
    }
  }
  for (const store of filters.store ?? []) {
    if (store.trim()) params.append("store", store.trim());
  }
  for (const category of filters.category ?? []) {
    if (category.trim()) params.append("category", category.trim());
  }
  if (filters.norms) params.set("norms", JSON.stringify(filters.norms));
  return params;
}

export function salesPlanParams(filters: { month: string; details?: boolean; growth?: number; checksGrowth?: number; plans?: Record<string, number> }): URLSearchParams {
  const params = new URLSearchParams({ month: filters.month });
  if (filters.growth !== undefined) params.set("growth", String(filters.growth));
  if (filters.details) params.set("details", "1");
  if (filters.plans && Object.keys(filters.plans).length) params.set("plans", JSON.stringify(filters.plans));
  if (filters.checksGrowth !== undefined) params.set("checksGrowth", String(filters.checksGrowth));
  return params;
}
