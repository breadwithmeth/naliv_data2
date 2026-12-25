import type { TurnoverPreview, TurnoverPreviewRow } from "../api";
import type { TurnoverStandardColumn, TurnoverStandardMetrics } from "../../../api/src/services/turnover-presentation";
import type {
  ExcessStockAmount, IdleTotals, IdleWindowKey, IdleWindowTotals, PreviewMoney, ProfitabilityTotal, PurchaseTotals, RevenueTotal
} from "../../../api/src/services/turnover-scope-totals";
import type { COST_COLUMNS, PROFIT_COLUMNS } from "./constants";

export type StandardMetrics = TurnoverStandardMetrics & Pick<TurnoverPreviewRow, "idleStock" | "stockCostEstimated">
  & Pick<PreviewMoney, "partialStockCost" | "partialSalesCost">;
export type DisplayTotal = StandardMetrics & { unit: string | null; daily: readonly { unitKey?: string; date: string; quantity: number | null; stockCost: number | null }[] };
export type GridColumn = { column: TurnoverStandardColumn | typeof PROFIT_COLUMNS[number] | typeof COST_COLUMNS[number]; basis: "money" | "quantity"; label: string; key: string; id: string; title?: string };
/** What the retail and purchase cells of one table row show. `total` rows print an unknown value as «—»; product rows leave it blank. */
export type PurchaseCells = {
  revenue: string | null; revenuePartial?: boolean;
  quantity: string | null; quantityPartial?: boolean; cost: string | null; costPartial?: boolean;
  profit: number | null; profitUnknown?: boolean; total: boolean;
};
export type PurchaseScope = { totals: PurchaseTotals; revenue: RevenueTotal; profit: ProfitabilityTotal };
export type PriorIdle = Record<IdleWindowKey, IdleWindowTotals & { shown: boolean }>;
export type IdleScope = IdleTotals & { prior: PriorIdle };
export type ExcessStock = ExcessStockAmount & { partial?: boolean };
export type CategoryRange = { key: string; label: string; start: number; end: number; storeStart: number | undefined; countLabel: string };
export type StoreSection = { key: string | null; label: string; categories: CategoryRange[] };

export type PreviewFilters = { search: string; unit: string; minimum: string; idle: boolean };
export type TableView = { report: TurnoverPreview; expanded: ReadonlySet<string> | null; showDays: boolean; filters: PreviewFilters };

export type TotalsView = { category: boolean; store: boolean; overall: boolean; units: boolean; money: boolean; idle: boolean };

export type TotalsStyle = "list" | "blocks";
