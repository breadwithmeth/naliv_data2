import type { MetricDefinition } from "./shared";
import { financeStoreAdminMetrics } from "./finance-store-admin";
import { purchasingCatalogMetrics } from "./purchasing-catalog";
import { salesIncomeMetrics } from "./sales-income";

export type { MetricDefinition, MetricSource, MetricStatus } from "./shared";

export const metricDefinitions = {
  ...salesIncomeMetrics,
  ...purchasingCatalogMetrics,
  ...financeStoreAdminMetrics
} satisfies Record<string, MetricDefinition>;

export type MetricId = keyof typeof metricDefinitions;
