export type TurnoverMode = "quantity" | "money" | "both";
export type TurnoverProfile = "summary" | "full" | "sample";
export type TurnoverGroup = "sku" | "store" | "category" | "brand" | "day";
export type TurnoverRisk = "all" | "no-sales" | "overstock" | "deficit" | "stagnant";
export type TurnoverSort = "turnover" | "stock-cost" | "no-movement" | "sales-decline" | "name";
export type TurnoverNorms = {
  minDays: number;
  staleDays: number;
  criticalStaleDays: number;
  excessDays: number;
  stopDays: number;
  changePct: number;
  targetDays: number;
  highStockCost: number | null;
  leadTimeDays: number | null;
};
export type TurnoverPolicy = { defaults: TurnoverNorms; categories: Record<string, Partial<TurnoverNorms>> };
export type TurnoverRequest = {
  from: string;
  to: string;
  comparisonFrom?: string;
  comparisonTo?: string;
  /** Physical store keys from /options; legacy catalog keys are resolved. */
  store?: string[];
  /** retail = physical shops with observed retail reports; all = include non-retail departments. */
  storeScope?: "retail" | "all";
  /** Hide only rows whose daily stock and sales are exactly zero for every day. */
  excludeZero?: boolean;
  /** Restore unavailable calculation rows; independent of the exact-zero filter. */
  includeIncomplete?: boolean;
  warehouse?: string;
  category?: string[];
  brand?: string;
  sku?: string;
  search?: string;
  mode?: TurnoverMode;
  groupBy?: TurnoverGroup;
  horizon?: 7 | 14 | 30;
  risk?: TurnoverRisk;
  sort?: TurnoverSort;
  /** summary = standard SKU/name shop layout or analytical main table; full = analytical details. */
  profile?: TurnoverProfile;
  norms?: TurnoverPolicy;
  /** Opaque returned row key for an exact, on-demand daily drilldown. */
  auditGroup?: string;
  /** Pin a follow-up read to the data, price cutoff and filters of its preview. */
  generation?: string;
};
export type TurnoverChange = { pct: number | null; status: "comparable" | "new" | "no-base" | "missing" };
/** Canonical decimal text when the companion JSON number would lose digits. */
export type TurnoverExact<Key extends string> = { exact?: Partial<Record<Key, string>> };
export type TurnoverSales = {
  quantity: number | null;
  cost: number | null;
  revenue: number | null;
  averageDailyQty: number | null;
  averageDailyCost: number | null;
  /** The cost uses an estimated purchase price instead of an accounting cost. */
  estimated?: true;
} & TurnoverExact<"quantity" | "cost" | "revenue" | "averageDailyQty" | "averageDailyCost">;
export type TurnoverWindow = {
  days: 7 | 14 | 30;
  current: { from: string; to: string };
  previous: { from: string; to: string };
  sales: TurnoverSales;
  previousSales: TurnoverSales;
  quantityChange: TurnoverChange;
  costChange: TurnoverChange;
};
export type TurnoverRecommendation = { code: string; action: string; reason: string };
export type TurnoverDailyRow = {
  date: string;
  unit: string;
  unitKey?: string;
  quantity: number | null;
  stockCost: number | null;
  /** This closing snapshot includes stock valued at an estimated price. */
  stockCostEstimated?: boolean;
  salesQty: number | null;
  salesCost: number | null;
  /** A contributing retail movement used an estimated price. */
  salesCostEstimated?: boolean;
  revenue: number | null;
  weight: number;
} & TurnoverExact<"quantity" | "stockCost" | "salesQty" | "salesCost" | "revenue">;
type AgeBucket = "d30" | "d60" | "d90";
export type TurnoverRow = {
  key: string;
  name: string;
  sku: string | null;
  article: string | null;
  barcodes: string[];
  storeKey: string | null;
  storeName: string;
  warehouseKey: string | null;
  warehouseName: string;
  categoryKey: string | null;
  categoryName: string;
  rootGroupKey: string | null;
  rootGroupName: string;
  brandKey: string | null;
  brandName: string;
  unit: string;
  openingQty: number | null;
  closingQty: number | null;
  averageQty: number | null;
  openingCost: number | null;
  closingCost: number | null;
  averageCost: number | null;
  /**
   * Posted supplier receipts dated in the period: line quantity as written (the lines carry no unit
   * coefficient, so it is in the item's accounting unit) and line amount, ₸. Null = unknown, 0 = verified none.
   */
  purchaseQty: number | null;
  purchaseCost: number | null;
  /** The available weighted average includes an estimated positive daily closing. */
  stockCostEstimated?: boolean;
  openingCostEstimated?: boolean;
  closingCostEstimated?: boolean;
  periodSales: TurnoverSales;
  comparisonSales: TurnoverSales;
  quantityChange: TurnoverChange;
  costChange: TurnoverChange;
  windows: TurnoverWindow[];
  turnoverQty: number | null;
  turnoverQtyDays: number | null;
  turnoverCost: number | null;
  turnoverCostDays: number | null;
  stockDays: number | null;
  lastSaleDate: string | null;
  daysWithoutMovement: number | null;
  /** Positive closing stock and no recorded sales, returns or purchases in the verified period. */
  idleStock?: true;
  /**
   * Idle stock (ТБД) in the previous calendar month / quarter before the report `from`:
   * true = idle, false = not idle, null = cannot be proven (window not certified or closing stock unknown).
   * Present on position rows only; consolidated and grouped rows carry no window flags.
   */
  idlePrevMonth?: boolean | null;
  idlePrevQuarter?: boolean | null;
  noSalesHistory: boolean;
  observedDays: number;
  expectedDays: number;
  outOfStockDays: number | null;
  costCoveragePct: number | null;
  excessQty: number | null;
  deficitQty: number | null;
  recommendedOrderQty: number | null;
  openOrderQty: number | null;
  nextDeliveryDate: string | null;
  stagnantCost: Record<AgeBucket, number | null> & TurnoverExact<AgeBucket>;
  risks: Exclude<TurnoverRisk, "all">[];
  recommendations: TurnoverRecommendation[];
  daily: TurnoverDailyRow[];
} & TurnoverExact<"openingQty" | "closingQty" | "averageQty" | "openingCost" | "closingCost" | "averageCost" | "openOrderQty" | "purchaseQty" | "purchaseCost">;
export type TurnoverTotalMetrics = Pick<TurnoverRow,
  "openingQty" | "closingQty" | "averageQty" | "openingCost" | "closingCost" | "averageCost" | "stockCostEstimated" |
  "openingCostEstimated" | "closingCostEstimated" |
  "exact" |
  "periodSales" | "comparisonSales" | "quantityChange" | "costChange" |
  "turnoverQty" | "turnoverQtyDays" | "turnoverCost" | "turnoverCostDays" |
  "stockDays" | "excessQty" | "deficitQty" | "recommendedOrderQty" | "openOrderQty" | "stagnantCost"
>;
export type TurnoverTotal = TurnoverTotalMetrics & { unit: string | null; daily: TurnoverDailyRow[] };
export type TurnoverUnitTotal = TurnoverTotal & { unitKey: string };
export type TurnoverTotals = {
  overall: TurnoverTotal;
  byUnit: TurnoverUnitTotal[];
  byStore: Array<{ storeKey: string | null; total: TurnoverTotal; byUnit: TurnoverUnitTotal[] }>;
};
export type TurnoverOption = { key: string; name: string };
export type TurnoverCategoryOption = TurnoverOption & { parentKey?: string | null };
export type TurnoverTransfer = {
  sku: string;
  name: string;
  unit: string;
  fromStoreKey: string;
  fromStoreName: string;
  toStoreKey: string;
  toStoreName: string;
  quantity: number;
};
export type TurnoverIdleWindow = { from: string; to: string; certified: boolean };
export type TurnoverIdleWindows = { month: TurnoverIdleWindow; quarter: TurnoverIdleWindow };
export type TurnoverReport = {
  params: TurnoverRequest;
  generation?: string;
  comparison: { from: string; to: string; days: number };
  norms: TurnoverPolicy;
  rows: TurnoverRow[];
  /** Atomic rows excluded for unavailable selected-mode calculation fields. */
  excludedIncompleteRows?: number;
  /** Server already applied the default eligibility rule to atomic rows before aggregation. */
  populationFiltered?: true;
  /** Sales, returns and receipts were certified for the whole period; without it a missing idleStock flag proves nothing. */
  idleStockCertified?: boolean;
  /** Previous calendar month / quarter before `params.from`, half-open [from, to), and whether the ТБД of each is certified. */
  idleWindows?: TurnoverIdleWindows;
  daily: TurnoverDailyRow[];
  /** Actual table population after every filter, independent of display grouping. */
  totals: TurnoverTotals;
  transfers: TurnoverTransfer[];
  summary: {
    rowCount: number;
    totalRowCount: number;
    stagnantCount: number;
    skuCount: number;
    stockCost: number | null;
    stockCostEstimated?: boolean;
    noSalesCount: number;
    overstockCount: number;
    deficitCount: number;
    frozen30Cost: number | null;
    frozen60Cost: number | null;
    frozen90Cost: number | null;
    costCoveragePct: number | null;
    stockCoveragePct: number;
  } & TurnoverExact<"stockCost" | "frozen30Cost" | "frozen60Cost" | "frozen90Cost">;
  options: {
    stores: TurnoverOption[];
    warehouses: (TurnoverOption & { storeKey: string | null })[];
    categories: TurnoverCategoryOption[];
    brands: TurnoverOption[];
    skus: TurnoverOption[];
  };
  coverage: {
    firstStockDate: string | null;
    lastStockDate: string | null;
    firstSalesDate: string | null;
    lastSalesDate: string | null;
    missingStockDates: string[];
    /** Exclusive end the caller asked for when the analysed period was shortened to certified days. */
    requestedTo: string | null;
    observedDays: number;
    expectedDays: number;
  };
  methodology: string[];
  warnings: string[];
  generatedAt: string;
};

export type TurnoverPreviewRow = Pick<TurnoverRow,
  "key" | "name" | "sku" | "article" | "storeKey" | "storeName" | "categoryName" | "rootGroupKey" | "rootGroupName" | "unit" |
  "noSalesHistory" | "idleStock" | "idlePrevMonth" | "idlePrevQuarter" | "purchaseQty" | "purchaseCost" | "openingQty" | "closingQty" | "averageQty" |
  "openingCost" | "closingCost" | "averageCost" | "stockCostEstimated" | "periodSales" |
  "openingCostEstimated" | "closingCostEstimated" |
  "exact" |
  "turnoverQty" | "turnoverQtyDays" | "turnoverCost" | "turnoverCostDays" |
  "stockDays" | "risks" | "daily"
> & { primaryAction: string | null };
export type TurnoverPreview = Omit<TurnoverReport, "rows"> & { rows: TurnoverPreviewRow[] };
/** Fields the standard workbook reads; a full report and a loaded preview both provide them. */
export type TurnoverStandardRow = Omit<TurnoverPreviewRow, "primaryAction">;
export type TurnoverStandardReport = Omit<TurnoverReport, "rows"> & { rows: TurnoverStandardRow[] };
export type TurnoverRowDetail = { row: TurnoverRow; generatedAt: string };
export type TurnoverOptions = {
  stores: TurnoverOption[];
  warehouses: (TurnoverOption & { storeKey: string | null })[];
  categories: TurnoverCategoryOption[];
  brands: TurnoverOption[];
};
