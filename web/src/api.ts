import type {
  CompensationActivityOption, MarketingCompensationReport, MarketingCompensationRequest
} from "../../api/src/services/marketing-compensation-types";
export type {
  CompensationActivity, CompensationActivityOption, CompensationBranch, CompensationCalculationMode, CompensationIssue,
  CompensationRow, CompensationTotals, MarketingCompensationReport, MarketingCompensationRequest
} from "../../api/src/services/marketing-compensation-types";
import type { TurnoverOptions, TurnoverPreview, TurnoverRequest, TurnoverRowDetail } from "../../api/src/services/turnover-types";
export type {
  TurnoverChange, TurnoverDailyRow, TurnoverGroup, TurnoverMode, TurnoverNorms,
  TurnoverOption, TurnoverOptions, TurnoverPolicy, TurnoverPreview, TurnoverPreviewRow,
  TurnoverProfile, TurnoverRecommendation, TurnoverReport, TurnoverRequest, TurnoverRisk,
  TurnoverRow, TurnoverRowDetail, TurnoverSales, TurnoverSort, TurnoverTransfer, TurnoverWindow
} from "../../api/src/services/turnover-types";

export type User = {
  email: string;
  role: "admin" | "marketing" | "finance";
};

export type DbTable = {
  name: string;
  kind: string;
  estimatedRows: number | null;
  totalBytes: number;
};

export type DataGroupKey =
  | "documents"
  | "documentLines"
  | "catalogs"
  | "balances"
  | "other";

export type DataGroup = {
  key: DataGroupKey;
  tableCount: number;
  estimatedRows: number | null;
  totalBytes: number;
  columnCount: number;
  numericColumnCount: number;
  temporalColumnCount: number;
  sampleTables: string[];
};

export type DbColumn = {
  name: string;
  dataType: string;
  nullable: boolean;
  isNumeric: boolean;
  isTemporal: boolean;
  isText: boolean;
};

export type Overview = {
  schema: string;
  tableCount: number;
  estimatedRows: number | null;
  totalBytes: number;
  columnCount: number;
  numericColumnCount: number;
  temporalColumnCount: number;
  largestTables: DbTable[];
  tables: DbTable[];
  dataGroups: DataGroup[];
  serviceFieldCoverage: Array<{
    name: string;
    tableCount: number;
  }>;
  storage: {
    databaseBytes: number;
    sourceHeapBytes: number;
    sourceIndexBytes: number;
    sourceToastBytes: number;
    otherBytes: number;
    targetBytes: number;
    withinTarget: boolean;
    layoutVersion: number | null;
    compactionActive: boolean;
    measuredAtUtc: string;
  };
  provenance: {
    available: boolean;
    relationCount: number;
    resourceCount: number;
  };
};

export type TableProfile = {
  table?: DbTable;
  columns: DbColumn[];
  sources: Array<{ sourceEntity: string; resourceTemplate: string }>;
  sampleRows: Record<string, unknown>[];
  numericSummaries: Array<{
    column: string;
    min: unknown;
    max: unknown;
    avg: number | null;
    filled: number;
  }>;
  temporalSummaries: Array<{
    column: string;
    min: string | null;
    max: string | null;
    filled: number;
  }>;
  topValues: Array<{
    column: string;
    values: Array<{ value: string | null; count: number }>;
  }>;
};

export type SyncRunChunk = {
  kind: string;
  start: string;
  end_exclusive: string;
  documents_only: boolean;
  exit_code: number;
  rows_read: number | null;
  rows_written: number | null;
  seconds: number | null;
};

export type SyncRun = {
  id: number;
  started_at: string | null;
  finished_at: string | null;
  status: string | null;
  exit_code: number | null;
  mode: string | null;
  error_class: string | null;
  range_start: string | null;
  range_end_exclusive: string | null;
  chunks_planned: number | null;
  chunks_completed: number | null;
  lookback_days: number | null;
  catchup_chunk_days: number | null;
  checkpoint_before: string | null;
  checkpoint_after: string | null;
  coverage_started_at: string | null;
  rows_read: number | null;
  rows_written: number | null;
  skipped_entities: number | null;
  restricted_optional_entities: number | null;
  deep_reread_status: string | null;
  deep_reread_month: string | null;
  duration_seconds: number | null;
  command: string | null;
  per_chunk: SyncRunChunk[];
  sync_source_sha256: string | null;
  log_file: string | null;
  metrics_file: string | null;
  log_tail: string | null;
};

export type SyncTableFreshness = {
  group: string;
  table: string;
  rows: number;
  changes: number;
  lastChangeUtc: string | null;
  ageHours: number | null;
  unchangedForOverTwoDays: boolean;
};

export type SyncSchedulerStatus = {
  status: string | null;
  updatedAtUtc: string | null;
  serviceStartedAt: string | null;
  lastDecision: string | null;
  lastReason: string | null;
  lastDecisionAt: string | null;
  lastDetail: string | null;
  nextBypassAllowedAt: string | null;
  nextRunAt: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  timezone: string | null;
  runOnStartup: boolean | null;
  ignoreWindow: boolean | null;
  minIntervalHours: number | null;
  heartbeatSeconds: number | null;
  syncSourceSha256: string | null;
  logTail: string | null;
};

export type ReloadCoverage = {
  status: "verified" | "partial" | "unavailable";
  requestedFrom: string;
  requestedToExclusive: string;
  verifiedThrough: string | null;
  reason: "reloading" | "before_horizon" | "open_period" | null;
};

export type ReloadReadiness = {
  status: "needs_preparation" | "reloading" | "paused_capacity" | "blocked" | "ready";
  from: string | null;
  toExclusive: string | null;
  completedJobs: number;
  totalJobs: number;
  sources: Array<{
    table: string;
    status: "missing" | "empty" | "partial" | "verified" | "unavailable";
    verifiedThrough: string | null;
  }>;
  databaseBytes: number;
  pauseAtBytes: number;
};

export type SyncHealth = {
  available: boolean;
  unavailableReason: string | null;
  generatedAtUtc: string;
  staleAfterHours: number;
  schema: string;
  latest: SyncRun | null;
  runs: SyncRun[];
  scheduler: SyncSchedulerStatus | null;
  schedulerUnavailableReason: string | null;
  groups: Array<{ title: string; tables: SyncTableFreshness[] }>;
  reloadReadiness: ReloadReadiness;
};

export type TimeSeriesPoint = {
  bucket: string;
  metric: number;
};

export type SalesPeriod = "day" | "week" | "month";

export type ReportDateRange = {
  from?: string;
  to?: string;
};

// Dashboard filters use inclusive dates; the wrappers convert the end exactly once.
export type MarketingCompensationFilters = Required<ReportDateRange> & Pick<MarketingCompensationRequest, "activityKey" | "includeIncomplete" | "calculationMode">;
type MarketingCompensationWorkbookFilters = MarketingCompensationFilters & { acceptedPeriod?: { from: string; toExclusive: string } };

export type ReportRequest = ReportDateRange & {
  period: SalesPeriod;
  storeLimit?: number;
};


// Unlike ReportDateRange, these dates already describe a half-open API window.
export type YearComparisonRequest = {
  from: string;
  to: string;
  cohort: "observed" | "custom";
  comparableStore?: string[];
};

export type PresentationReportRequest = Pick<YearComparisonRequest, "from" | "to"> & {
  monthFrom: string;
  monthTo: string;
  city?: string[];
};

export type YearComparisonPreview = {
  periods: {
    current: { from: string; to: string };
    previous: { from: string; to: string };
  };
  stores: Array<{
    key: string;
    name: string;
    city: string;
    sourceStoreKeys: string[];
    comparableByActivity: boolean;
  }>;
  coverage: Array<{
    period: "current" | "previous";
    coveredDays: number;
    expectedDays: number;
    receiptCount: number;
    status: "observed" | "partial" | "empty";
    dateFrom: string | null;
    dateTo: string | null;
    reloadCoverage: ReloadCoverage;
  }>;
  quality: Array<{
    period: "current" | "previous";
    headerRevenue: number | null;
    lineRevenue: number | null;
    difference: number | null;
    unvaluedQuantity: number;
    unvaluedRevenue: number | null;
  }>;
};
export type SalesReport = {
  period: SalesPeriod;
  reloadCoverage: ReloadCoverage;
  summary: {
    dateFrom: string | null;
    dateTo: string | null;
    grossRevenue: number;
    returns: number;
    revenue: number;
    orderCount: number;
    returnCount: number;
    avgCheck: number | null;
    avgItemsPerCheck: number;
    reportCount: number;
    coveredDays: number;
    expectedDays: number | null;
    checkCoveragePct: number | null;
    checkStatus: "ready" | "partial";
  };
  revenueSeries: Array<{
    bucket: string;
    grossRevenue: number;
    returns: number;
    revenue: number;
    orderCount: number;
    returnCount: number;
    avgCheck: number | null;
    avgItemsPerCheck: number;
  }>;
  composition: Array<{
    itemKey: string;
    itemName: string;
    quantity: number;
    revenue: number;
    checkCount: number;
    checkSharePct: number;
  }>;
  heatmap: {
    days: string[];
    hours: number[];
    stores: Array<{
      key: string;
      name: string;
      revenue: number;
      orderCount: number;
    }>;
    cells: Array<{
      day: string;
      storeKey: string;
      hour: number;
      revenue: number;
      orderCount: number;
      intensity: number;
    }>;
  };
  reconciliation: {
    checkRevenue: number;
    retailReportRevenue: number;
    difference: number | null;
    comparable: boolean;
    retailReportDays: number;
    retailReportCoveragePct: number;
    linkedCheckCount: number;
    loadedCheckCount: number;
    linkedCheckPct: number;
  };
  source: "Document_ЧекККМ";
};

export type IncomeReport = {
  period: SalesPeriod;
  reloadCoverage: ReloadCoverage;
  summary: {
    dateFrom: string | null;
    dateTo: string | null;
    soldQty: number;
    revenue: number;
    cost: number;
    grossProfit: number;
    marginPct: number | null;
    losses: number;
    grossProfitAfterLoss: number;
    marginAfterLossPct: number | null;
    costCoveragePct: number;
    unvaluedRevenue: number;
  };
  incomeSeries: Array<{
    bucket: string;
    soldQty: number;
    revenue: number;
    cost: number;
    grossProfit: number;
    marginPct: number | null;
    losses: number;
    grossProfitAfterLoss: number;
    marginAfterLossPct: number | null;
    costCoveragePct: number;
  }>;
  stores: Array<{
    key: string;
    name: string;
    soldQty: number;
    revenue: number;
    cost: number;
    grossProfit: number;
    marginPct: number | null;
    losses: number;
    grossProfitAfterLoss: number;
    marginAfterLossPct: number | null;
  }>;
  items: Array<{
    key: string;
    name: string;
    soldQty: number;
    revenue: number;
    cost: number;
    grossProfit: number;
    marginPct: number | null;
  }>;
  storeItems: Array<{
    storeKey: string;
    storeName: string;
    itemKey: string;
    itemName: string;
    soldQty: number;
    revenue: number;
    cost: number;
    grossProfit: number;
    marginPct: number | null;
  }>;
};

export type ItemAnalysis = {
  key: string;
  name: string;
  qty: number;
  revenue: number;
  cost: number | null;
  grossProfit: number | null;
  marginPct: number | null;
  costAvailable: boolean;
  unvaluedRevenue: number;
  abcClass: string;
  xyzClass: string;
  cvPct: number;
  salesVelocity: number;
  daysWithSales: number;
  daysWithoutSales: number;
  firstSaleDate: string | null;
  lastSaleDate: string | null;
  ageCategory: "new" | "regular" | "old";
  revenuePct: number;
};

export type ExitProductReason =
  | "no_sales"
  | "dead_stock"
  | "slow_moving"
  | "overstock";

export type ExitProduct = {
  key: string;
  name: string;
  stockQty: number;
  reservedQty: number;
  availableQty: number;
  warehouseCount: number;
  recentSoldQty: number;
  recentRevenue: number;
  dailySalesRate: number;
  daysOfStock: number | null;
  stockCost: number | null;
  frozenStockCost: number | null;
  costAvailable: boolean;
  lastSaleDate: string | null;
  lastPurchaseDate: string | null;
  stockPeriod: string | null;
  daysSinceLastSale: number | null;
  daysSinceLastPurchase: number | null;
  reason: ExitProductReason;
};

export type NomenclatureReport = {
  period: SalesPeriod;
  items: ItemAnalysis[];
  exitItems: ExitProduct[];
  exitSummary: {
    totalItems: number;
    stockQty: number;
    stockCost: number;
    frozenStockCost: number;
    unvaluedQty: number;
    costCoveragePct: number;
    noSalesCount: number;
    deadStockCount: number;
    slowMovingCount: number;
    overstockCount: number;
    stockPeriod: string | null;
  };
  totalDays: number;
  costCoveragePct: number;
  unvaluedRevenue: number;
  methodology: {
    returnsIncluded: boolean;
    calendarDaysIncluded: boolean;
    frozenStockTargetDays: number;
    costHierarchy: string;
  };
};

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

export type MarketingReport = {
  period: SalesPeriod;
  reloadCoverage: ReloadCoverage & { from: string; toExclusive: string };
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

export type InventoryItem = {
  key: string;
  name: string;
  totalPurchased: number;
  totalSold: number;
  stockQty: number;
  negativeStockQty: number;
  reservedQty: number;
  availableQty: number;
  warehouseCount: number;
  recentSoldQty: number;
  recentDaysActive: number;
  dailySalesRate: number;
  daysOfStock: number | null;
  depletionDays: number | null;
  stockCost: number;
  costAvailable: boolean;
  stockRetailValue: number;
  lastSaleDate: string | null;
  lastPurchaseDate: string | null;
  stockPeriod: string | null;
  daysSinceLastSale: number | null;
  category: "out_of_stock" | "overstock" | "slow_moving" | "dead" | "normal";
};

export type InventoryReport = {
  period: SalesPeriod;
  summary: {
    totalItems: number;
    itemsWithStock: number;
    totalStockCost: number;
    totalStockRetail: number;
    outOfStockCount: number;
    overstockCount: number;
    slowMovingCount: number;
    deadCount: number;
    reservedQty: number;
    negativeStockQty: number;
    unvaluedQty: number;
    costCoveragePct: number;
    stockPeriod: string | null;
  };
  items: InventoryItem[];
  outOfStock: InventoryItem[];
  overstock: InventoryItem[];
  slowMoving: InventoryItem[];
  dead: InventoryItem[];
};

export type ManagementRequest = ReportDateRange & { limit?: number };

export type LossMetrics = {
  summary: {
    writeoffs: number;
    surpluses: number;
    netLosses: number;
    netRevenue: number;
    lossPct: number;
  };
  stores: Array<{
    storeKey: string;
    storeName: string;
    writeoffs: number;
    surpluses: number;
    netLosses: number;
    netRevenue: number;
    lossPct: number | null;
  }>;
  definition: string;
};

export type AcquiringMetrics = {
  summary: {
    sales: number;
    returns: number;
    turnover: number;
    commission: number | null;
    commissionPct: number | null;
    recordCount: number;
    commissionSourceLines: number;
    commissionStatus: "ready" | "unavailable";
  };
  stores: Array<{
    storeKey: string;
    storeName: string;
    sales: number;
    returns: number;
    turnover: number;
    commission: number | null;
    commissionPct: number | null;
    commissionSourceLines: number;
    recordCount: number;
  }>;
  limitation: string;
};

export type CashArticleMetrics = {
  summary: {
    inflow: number;
    outflow: number;
    net: number;
    lineCount: number;
    storeTagged: number;
    categorizedLines: number;
    categorizedPct: number;
    storeTaggedPct: number;
    internalInflow: number;
    internalOutflow: number;
    externalInflow: number;
    externalOutflow: number;
  };
  statement: {
    status: "ready" | "partial" | "unavailable";
    classifiedCoveragePct: number;
    classifiedTurnover: number;
    unclassifiedTurnover: number;
    internalTransferTurnover: number;
    internalTransferStatus: "partial" | "unavailable";
    unallocatedInternalInflow: number;
    unallocatedInternalOutflow: number;
    unallocatedInternalDocumentCount: number;
    classifiedArticleCount: number;
    unclassifiedArticleCount: number;
    approvedInternalArticleCount: number;
    flows: Record<"operating" | "investing" | "financing", {
      inflow: number | null;
      outflow: number | null;
      net: number | null;
    }>;
  };
  articles: Array<{
    articleKey: string;
    articleName: string;
    flowType: "operating" | "investing" | "financing" | "internal" | null;
    inflow: number;
    outflow: number;
    net: number;
    lineCount: number;
    storeTagged: number;
    internalLineCount: number;
    internalInflow: number;
    internalOutflow: number;
  }>;
  limitation: string;
};

export type SupplierTermsMetrics = {
  summary: {
    orderCount: number;
    stagedOrderCount: number;
    stageCoveragePct: number;
    receiptCount: number;
    stagedReceiptCount: number;
    receiptStageCoveragePct: number;
    weightedDeferralDays: number | null;
    deferralStatus: "ready" | "experimental" | "unavailable";
    status: "ready" | "experimental" | "unavailable";
    orderedAmount: number;
    stagedAmount: number;
    receivedAmount: number;
    executionPct: number | null;
    linkedReceiptCount: number;
    closedOrderCount: number;
    next30DayScheduledAmount: number;
    next56DayScheduledAmount: number;
    upcomingScheduleStatus: "partial";
    upcomingScheduleFrom: string;
    upcomingScheduleTo: string;
  };
  schedule: Array<{
    dueDay: string;
    counterpartyName: string;
    amount: number;
    documentCount: number;
  }>;
  upcomingSchedule: Array<{
    dueDay: string;
    counterpartyName: string;
    amount: number;
    documentCount: number;
  }>;
  limitation: string;
};

export type StoreStockMetrics = {
  summary: {
    stockQty: number;
    reservedQty: number;
    availableQty: number;
    stockCost: number;
    unvaluedQty: number;
    negativeStockQty: number;
    itemCount: number;
    valuedItemCount: number;
    snapshotAt: string | null;
    costCoveragePct: number;
  };
  stores: Array<{
    storeKey: string;
    storeName: string;
    snapshotAt: string | null;
    warehouseCount: number;
    itemCount: number;
    stockQty: number;
    reservedQty: number;
    availableQty: number;
    stockCost: number;
    unvaluedQty: number;
    negativeStockQty: number;
    costCoveragePct: number;
  }>;
};

export type StorePerformanceMetrics = {
  summary: {
    activeStoreCount: number;
    revenue: number;
    cost: number;
    losses: number;
    grossProfitAfterLoss: number;
    marginAfterLossPct: number | null;
    closingStockCost: number;
    stockMovement: number | null;
    frozenStockCost: number | null;
    frozenStockPct: number | null;
    frozenSnapshotCoveragePct: number;
    stockSnapshotCoveragePct: number;
    gmroi: number | null;
    unvaluedRevenue: number;
    closingUnvaluedQty: number;
    openingCoveragePct: number;
  };
  stores: Array<{
    storeKey: string;
    storeName: string;
    active: boolean;
    revenue: number;
    cost: number;
    unvaluedRevenue: number;
    costCoveragePct: number;
    writeoffs: number;
    surpluses: number;
    losses: number;
    grossProfitAfterLoss: number;
    marginAfterLossPct: number | null;
    closingStockCost: number;
    openingStockCost: number | null;
    stockMovement: number | null;
    closingUnvaluedQty: number;
    stockCostCoveragePct: number;
    daysOfStock: number | null;
    frozenStockCost: number | null;
    frozenStockPct: number | null;
    averageStockCost: number | null;
    stockSnapshotCoveragePct: number;
    frozenSnapshotCoveragePct: number;
    gmroi: number | null;
    closingSnapshotAt: string | null;
    openingSnapshotAt: string | null;
  }>;
  methodology: {
    analysisDays: number;
    stockDaysWindow: number;
    frozenStockTargetDays: number;
    activeStoreWindowDays: number;
    frozenStockStatus: "ready" | "partial";
    frozenStockLimitation: string;
    lossSources: string;
  };
};

export type SourceHealth = {
  reloadReadiness: ReloadReadiness;
  checks: { count: number; selectedCount: number; selectedDays: number; dateFrom: string | null; dateTo: string | null };
  storeAreas: { total: number; filled: number };
  payroll: { timesheets: number; payrollDocuments: number };
  bankStatements: { tableCount: number };
  vat: { bazzaRevenue: number; recordedVat: number; salesLineCount: number; populatedLineCount: number; lineCoveragePct: number };
  reconciliation: {
    grossHeaderRevenue: number;
    grossLineRevenue: number;
    headerReturns: number;
    lineReturns: number;
  };
  issues: Array<{
    key: string;
    severity: "ready" | "partial" | "blocked";
    title: string;
    detail: string;
  }>;
};

export type MoneyPositionMetrics = {
  summary: {
    cashBalance: number;
    kkmBalance: number;
    totalCash: number;
    bankBalance: null;
    cashSales28d: number;
    averageDailyCashSales: number;
    uncollectedCashDays: number | null;
    cashSalesCoveragePct: number;
    cashDaysStatus: "ready" | "partial";
    supplierSumRaw: number;
    supplierPayableRaw: number;
    supplierReceivableRaw: number;
    supplierBalanceStatus: "experimental";
  };
  stores: Array<{
    storeKey: string;
    storeName: string;
    cashBalance: number;
    kkmBalance: number;
    totalCash: number;
    cashSales28d: number;
    averageDailyCashSales: number;
    uncollectedCashDays: number | null;
    cashSalesCoveragePct: number;
    supplierSumRaw: number;
    supplierPayableRaw: number;
    supplierReceivableRaw: number;
    cashSnapshotAt: string | null;
    kkmSnapshotAt: string | null;
    supplierSnapshotAt: string | null;
  }>;
  limitation: string;
};

export type LostSalesMetrics = {
  summary: {
    lostSales: number | null;
    observedLostSales: number;
    zeroStockItemDays: number;
    affectedItemCount: number;
    checkDays: number;
    snapshotCoveragePct: number;
    checkCoveragePct: number;
    snapshotDays: number;
    analysisDays: number;
    coveragePct: number;
    status: "ready" | "partial";
  };
  stores: Array<{
    storeKey: string;
    storeName: string;
    lostSales: number;
    zeroStockItemDays: number;
  }>;
  items: Array<{
    storeKey: string;
    storeName: string;
    itemKey: string;
    itemName: string;
    abcClass: "A" | "B";
    revenue: number;
    averageDailyRevenue: number;
    zeroStockDays: number;
    snapshotDays: number;
    lostSales: number;
  }>;
  methodology: string;
};

export type PurchasingRecommendations = {
  summary: {
    recommendationCount: number;
    recommendedQty: number;
    recommendedAmount: number | null;
    recommendationsWithSupplier: number;
    purchaseBudgetQty: number;
    purchaseBudgetAmount: number | null;
    observedPurchaseBudgetAmount: number;
    budgetCostCoveragePct: number;
    budgetStatus: "ready" | "partial";
    executionBudgetAmount: number | null;
    orderedAmount: number;
    budgetExecutionPct: number | null;
    executionCostCoveragePct: number;
    executionStatus: "ready" | "partial";
    budgetSnapshotAt: string;
    executionFrom: string;
    executionTo: string;
    velocityWindowDays: number;
    forecastDays: number;
  };
  recommendations: Array<{
    storeKey: string;
    storeName: string;
    itemKey: string;
    itemName: string;
    supplierKey: string | null;
    supplierName: string | null;
    stockQty: number;
    openOrderQty: number;
    targetStock: number;
    salesQty28d: number;
    dailySalesQty: number;
    forecastQty7d: number;
    daysOfStock: number | null;
    unitCost: number | null;
    recommendedQty: number;
    recommendedAmount: number | null;
    purchaseBudgetQty: number;
    purchaseBudgetAmount: number | null;
  }>;
  methodology: string;
};

function appendReportParams(params: URLSearchParams, filters: ReportDateRange) {
  if (filters.from) {
    params.set("from", filters.from);
  }

  if (filters.to) {
    params.set("to", nextDate(filters.to));
  }
}

function marketingCompensationParams(filters: MarketingCompensationFilters): URLSearchParams {
  const params = new URLSearchParams();
  appendReportParams(params, filters);
  if (filters.activityKey) params.set("activityKey", filters.activityKey);
  if (filters.includeIncomplete !== undefined) params.set("includeIncomplete", String(filters.includeIncomplete));
  if (filters.calculationMode !== undefined) params.set("calculationMode", filters.calculationMode);
  return params;
}

export type ManagementSettings = {
  stores: Array<{
    storeKey: string;
    sourceName: string;
    displayName: string | null;
    active: boolean;
    configured: boolean;
    lastSaleAt: string | null;
  }>;
  metrics: Array<{
    metricId: string;
    normal: string;
    critical: string;
    cadence: string;
    owner: string;
    configured: boolean;
  }>;
  cashArticles: Array<{
    articleKey: string;
    articleName: string;
    lineCount: number;
    flowType: "operating" | "investing" | "financing" | "internal" | null;
    approved: boolean;
    suggestedFlow: "operating" | "investing" | "financing" | "internal" | null;
  }>;
  obligations: Array<{
    id: number;
    kind: "permanent" | "payroll" | "loan";
    name: string;
    amount: number;
    dueDate: string | null;
    frequency: string;
    active: boolean;
  }>;
  projects: Array<{
    id: number;
    name: string;
    budget: number;
    actual: number;
    startDate: string | null;
    status: "planned" | "active" | "completed" | "cancelled";
  }>;
  recurringExpenseSuggestions: Array<{
    articleKey: string;
    articleName: string;
    activeMonths: number;
    averageMonthlyAmount: number;
    lastMonth: string;
  }>;
};

function nextDate(value: string) {
  const parts = value.split("-").map((part) => Number(part));
  const [year, month, day] = parts;

  if (!year || !month || !day) {
    return value;
  }

  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return date.toISOString().slice(0, 10);
}

export class ReportTransfer {
  readonly startedAt = performance.now();
  receivedBytes = 0;
}

function trackBody(response: Response, transfer?: ReportTransfer): Response {
  if (!transfer || !response.body || typeof TransformStream === "undefined") return response;
  const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      transfer.receivedBytes += chunk.byteLength;
      controller.enqueue(chunk);
    }
  }));
  return new Response(stream, { headers: response.headers });
}

async function request<T>(url: string, init?: RequestInit, transfer?: ReportTransfer): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers
    },
    ...init
  });

  if (!response.ok) {
    throw await responseError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return trackBody(response, transfer).json() as Promise<T>;
}

async function responseError(response: Response): Promise<Error> {
  let message = response.status === 503 ? "Сервис временно недоступен (HTTP 503)."
    : response.status >= 500 ? "Не удалось получить данные. Повторите попытку позже."
    : "Не удалось выполнить запрос";
  let code: "ANALYTICS_RELOAD_INCOMPLETE" | "REPORT_UNAVAILABLE" | undefined;
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null) {
      if (response.status === 503 && "code" in body &&
          (body.code === "ANALYTICS_RELOAD_INCOMPLETE" || body.code === "REPORT_UNAVAILABLE")) {
        code = body.code;
      }
      if ((response.status < 500 || code) && "error" in body &&
          typeof body.error === "string" && body.error.trim()) {
        message = body.error;
      }
    }
  } catch {
    // A non-JSON error response still has a useful HTTP status.
  }
  return Object.assign(new Error(message), { statusCode: response.status }, code ? { code } : {});
}

type SettingsFlight = {
  controller: AbortController;
  promise: Promise<ManagementSettings>;
  subscribers: number;
  settled: boolean;
};

// Only an in-flight transport is shared; completed results are never cached.
let settingsFlight: SettingsFlight | null = null;

function invalidateSettingsFlight() {
  const flight = settingsFlight;
  settingsFlight = null;
  flight?.controller.abort();
}

async function authRequest<T>(url: string, init?: RequestInit): Promise<T> {
  invalidateSettingsFlight();
  try {
    return await request<T>(url, init);
  } finally {
    invalidateSettingsFlight();
  }
}

async function saveManagementSetting<T>(endpoint: string, input: unknown): Promise<T> {
  invalidateSettingsFlight();
  try {
    return await request<T>(`/api/management/settings/${endpoint}`, {
      method: "PUT",
      body: JSON.stringify(input)
    });
  } finally {
    invalidateSettingsFlight();
  }
}

function loadManagementSettings(signal?: AbortSignal): Promise<ManagementSettings> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Запрос отменён", "AbortError"));
  }

  let flight = settingsFlight;
  if (!flight) {
    const controller = new AbortController();
    const created: SettingsFlight = {
      controller,
      subscribers: 0,
      settled: false,
      promise: request<ManagementSettings>("/api/management/settings", {
        signal: controller.signal,
        cache: "no-store"
      }).finally(() => {
        created.settled = true;
        if (settingsFlight === created) settingsFlight = null;
      })
    };
    settingsFlight = flight = created;
  }

  const shared = flight;
  shared.subscribers += 1;
  return new Promise<ManagementSettings>((resolve, reject) => {
    let finished = false;
    const release = () => {
      if (finished) return false;
      finished = true;
      signal?.removeEventListener("abort", abort);
      shared.subscribers -= 1;
      if (!shared.settled && shared.subscribers === 0) {
        if (settingsFlight === shared) settingsFlight = null;
        shared.controller.abort();
      }
      return true;
    };
    const abort = () => {
      if (release()) reject(new DOMException("Запрос отменён", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    shared.promise.then(
      (data) => {
        if (release()) resolve(data);
      },
      (error: unknown) => {
        if (release()) reject(error);
      }
    );
  });
}

function yearComparisonParams(filters: YearComparisonRequest): URLSearchParams {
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

function turnoverParams(filters: TurnoverRequest): URLSearchParams {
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

function downloadFilename(disposition: string | null): string {
  const extended = disposition?.match(/filename\*\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  const encoded = (extended?.[1] ?? extended?.[2])?.trim().match(/^UTF-8'[^']*'(.*)$/i);
  let filename: string | undefined;
  if (encoded) {
    try {
      filename = decodeURIComponent(encoded[1]);
    } catch {
      // Fall back to the standard filename if an extended name is malformed.
    }
  }
  if (!filename) {
    const plain = disposition?.match(/(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"])*)"|([^;]+))/i);
    filename = plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2]?.trim();
  }
  filename = filename?.replace(/[\\/\u0000-\u001f\u007f]/g, "");
  if (!filename) throw new Error("Сервер не передал имя Excel-файла");
  return filename;
}

async function hasZipEndRecord(blob: Blob): Promise<boolean> {
  const recordSize = 22;
  if (blob.size < recordSize) return false;
  const tail = new DataView(await blob.slice(-(recordSize + 0xffff)).arrayBuffer());
  for (let offset = tail.byteLength - recordSize; offset >= 0; offset--) {
    // The record's comment length must account for all remaining bytes.
    if (tail.getUint32(offset) === 0x504b0506 &&
        tail.getUint16(offset + 20, true) === tail.byteLength - offset - recordSize) return true;
  }
  return false;
}

async function downloadWorkbook(url: string, signal?: AbortSignal, transfer?: ReportTransfer) {
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    headers: { Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    signal
  });
  if (!response.ok) throw await responseError(response);
  const filename = downloadFilename(response.headers.get("Content-Disposition"));
  const rowsHeader = Number(response.headers.get("X-Report-Rows"));
  const blob = await trackBody(response, transfer).blob();
  if (!(await hasZipEndRecord(blob))) {
    throw new Error("Excel-файл получен не полностью. Повторите выгрузку.");
  }
  return {
    blob, filename,
    rows: Number.isFinite(rowsHeader) ? rowsHeader : null,
    cache: response.headers.get("X-Report-Cache"),
    serverTiming: response.headers.get("Server-Timing")
  };
}

function managementRequest<T>(
  endpoint: string,
  filters: ManagementRequest,
  signal?: AbortSignal
) {
  const params = new URLSearchParams({ limit: String(filters.limit ?? 20) });
  appendReportParams(params, filters);
  return request<T>(`/api/management/${endpoint}?${params}`, { signal });
}

export type FinanceFlow = "operating" | "investing" | "financing" | "internal" | "unclassified";
export type FinanceFlowTotals = { inflow: number; outflow: number; net: number; lines: number };
export type FinancePeriodStatus = {
  period: string;
  status: "verified" | "failed" | "missing";
  failedChecks: string[];
  missingChecks: string[];
};
export type FinanceFlag = { flag: string; scope: string; since: string; status: string; note: string | null };
export type FinanceUnavailable = { available: false; reason: string };

export type FinanceMoney =
  | FinanceUnavailable
  | {
      available: true;
      asOf: string;
      snapshotDate: string | null;
      organizations: Array<{
        orgKey: string; orgName: string; cash: number; bank: number; total: number;
        cashNegative: boolean; bankNegative: boolean;
      }>;
      summary: { cash: number; bank: number; total: number } | null;
      period: FinancePeriodStatus | null;
      flags: FinanceFlag[];
    };

export type FinanceMoneyReconciliation = {
  status: "ok" | "mismatch" | "unavailable";
  reason: string | null;
  opening: number | null;
  closing: number | null;
  delta: number | null;
  documentNet: number | null;
  internalNet: number | null;
  difference: number | null;
  organizations: Array<{
    orgKey: string; orgName: string; opening: number; closing: number; delta: number;
    documentNet: number; internalNet: number; difference: number;
  }>;
};

export type FinanceCashFlow =
  | FinanceUnavailable
  | {
      available: true;
      from: string;
      to: string;
      flows: Record<FinanceFlow, FinanceFlowTotals>;
      classifiedCoveragePct: number | null;
      categorizedPct: number | null;
      lineCount: number;
      organizations: Array<{ orgKey: string; orgName: string; flows: Record<FinanceFlow, FinanceFlowTotals> }>;
      articles: Array<{
        articleKey: string | null; articleName: string | null; flow: FinanceFlow;
        inflow: number; outflow: number; net: number; lines: number;
      }>;
      markup: { approvedRules: number; automaticRules: number };
      coverage: { months: string[]; verified: string[]; periods: FinancePeriodStatus[] };
      reconciliation: FinanceMoneyReconciliation;
    };

export type FinanceReconciliation =
  | FinanceUnavailable
  | {
      available: true;
      periods: Array<
        FinancePeriodStatus & {
          checks: Array<{
            checkId: string; status: string; value1c: number | null; valuePg: number | null;
            diff: number | null; note: string | null; checkedAt: string;
          }>;
        }
      >;
      runs: Array<{
        runId: number; mode: string; status: string; startedAt: string; finishedAt: string | null;
        requests: number; bytes: number; seconds: number | null; note: string | null;
      }>;
      flags: FinanceFlag[];
    };

function financeRequest<T>(endpoint: string, filters: ReportDateRange, signal?: AbortSignal) {
  const params = new URLSearchParams();
  appendReportParams(params, filters);
  const query = params.toString();
  return request<T>(`/api/finance/${endpoint}${query ? `?${query}` : ""}`, { signal });
}

export const api = {
  login(email: string, password: string) {
    return authRequest<{ user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });
  },
  logout() {
    return authRequest<void>("/api/auth/logout", { method: "POST" });
  },
  me(signal?: AbortSignal) {
    return authRequest<{ user: User }>("/api/auth/me", { signal });
  },
  overview(signal?: AbortSignal) {
    return request<Overview>("/api/analytics/overview", { signal });
  },
  turnoverOptions(signal?: AbortSignal): Promise<TurnoverOptions> {
    return request<TurnoverOptions>("/api/reports/turnover/options", { signal, cache: "no-store" });
  },
  turnoverReport(filters: TurnoverRequest, signal?: AbortSignal, transfer?: ReportTransfer): Promise<TurnoverPreview> {
    return request<TurnoverPreview>(`/api/reports/turnover?${turnoverParams(filters)}`, {
      signal,
      cache: "no-store"
    }, transfer);
  },
  async turnoverRow(filters: TurnoverRequest, signal?: AbortSignal): Promise<TurnoverRowDetail> {
    if (!filters.auditGroup?.trim()) throw new Error("Для подробностей строки нужен её точный ключ.");
    return request<TurnoverRowDetail>(`/api/reports/turnover/row?${turnoverParams(filters)}`, {
      signal,
      cache: "no-store"
    });
  },
  turnoverWorkbook(filters: TurnoverRequest, signal?: AbortSignal, transfer?: ReportTransfer) {
    return downloadWorkbook(`/api/reports/turnover.xlsx?${turnoverParams(filters)}`, signal, transfer);
  },
  yearComparison(filters: YearComparisonRequest, signal?: AbortSignal) {
    const params = yearComparisonParams(filters);
    return request<YearComparisonPreview>(`/api/reports/year-comparison?${params}`, {
      signal,
      cache: "no-store"
    });
  },
  async yearComparisonWorkbook(filters: YearComparisonRequest, signal?: AbortSignal) {
    const params = yearComparisonParams(filters);
    return downloadWorkbook(`/api/reports/year-comparison.xlsx?${params}`, signal);
  },
  presentationReportWorkbook(filters: PresentationReportRequest, signal?: AbortSignal) {
    const params = new URLSearchParams({
      from: filters.from,
      to: filters.to,
      monthFrom: filters.monthFrom,
      monthTo: filters.monthTo
    });
    for (const city of filters.city ?? []) params.append("city", city);
    return downloadWorkbook(`/api/reports/presentation.xlsx?${params}`, signal);
  },
  syncHealth(signal?: AbortSignal) {
    return request<SyncHealth>("/api/sync/health", { signal });
  },
  salesReport(filters: ReportRequest, signal?: AbortSignal) {
    const params = new URLSearchParams({
      period: filters.period,
      storeLimit: String(filters.storeLimit ?? 12)
    });
    appendReportParams(params, filters);
    return request<SalesReport>(`/api/reports/sales?${params}`, { signal });
  },
  incomeReport(filters: ReportRequest, signal?: AbortSignal) {
    const params = new URLSearchParams({
      period: filters.period,
      storeLimit: String(filters.storeLimit ?? 12)
    });
    appendReportParams(params, filters);
    return request<IncomeReport>(`/api/reports/income?${params}`, { signal });
  },
  nomenclatureReport(filters: ReportRequest, signal?: AbortSignal) {
    const params = new URLSearchParams({ period: filters.period });
    appendReportParams(params, filters);
    return request<NomenclatureReport>(`/api/nomenclature?${params}`, { signal });
  },
  marketingReport(filters: ReportRequest, signal?: AbortSignal) {
    const params = new URLSearchParams({ period: filters.period });
    appendReportParams(params, filters);
    return request<MarketingReport>(`/api/marketing?${params}`, { signal });
  },
  marketingCompensationActivities(filters: Required<ReportDateRange>, signal?: AbortSignal) {
    const params = new URLSearchParams();
    appendReportParams(params, filters);
    return request<{ activities: CompensationActivityOption[] }>(`/api/marketing/compensations/activities?${params}`, { signal });
  },
  async marketingCompensationReport(filters: MarketingCompensationFilters, signal?: AbortSignal, transfer?: ReportTransfer) {
    const calculationMode = filters.calculationMode;
    const report = await request<MarketingCompensationReport>(`/api/marketing/compensations?${marketingCompensationParams(filters)}`, { signal }, transfer);
    signal?.throwIfAborted();
    if (calculationMode !== undefined && report.calculationMode !== calculationMode) {
      throw new Error("Режим полученного отчёта не совпадает с выбранным расчётом.");
    }
    return report;
  },
  async marketingCompensationWorkbook(filters: MarketingCompensationWorkbookFilters, signal?: AbortSignal, transfer?: ReportTransfer) {
    const params = marketingCompensationParams(filters);
    if (filters.acceptedPeriod) {
      params.set("acceptedFrom", filters.acceptedPeriod.from);
      params.set("acceptedToExclusive", filters.acceptedPeriod.toExclusive);
    }
    const result = await downloadWorkbook(`/api/marketing/compensations.xlsx?${params}`, signal, transfer);
    signal?.throwIfAborted();
    return result;
  },
  inventoryReport(filters: ReportRequest, signal?: AbortSignal) {
    const params = new URLSearchParams({ period: filters.period });
    appendReportParams(params, filters);
    return request<InventoryReport>(`/api/inventory?${params}`, { signal });
  },
  lossMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<LossMetrics>("losses", filters, signal);
  },
  acquiringMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<AcquiringMetrics>("acquiring", filters, signal);
  },
  cashArticleMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<CashArticleMetrics>("cash-articles", filters, signal);
  },
  supplierTermsMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<SupplierTermsMetrics>("supplier-terms", filters, signal);
  },
  storeStockMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<StoreStockMetrics>("store-stock", filters, signal);
  },
  moneyPositionMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<MoneyPositionMetrics>("money-position", filters, signal);
  },
  financeMoney(filters: ReportDateRange, signal?: AbortSignal) {
    return financeRequest<FinanceMoney>("money", filters, signal);
  },
  financeCashFlow(filters: ReportDateRange, signal?: AbortSignal) {
    return financeRequest<FinanceCashFlow>("cash-flow", filters, signal);
  },
  financeReconciliation(signal?: AbortSignal) {
    return financeRequest<FinanceReconciliation>("reconciliation", {}, signal);
  },
  lostSalesMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<LostSalesMetrics>("lost-sales", filters, signal);
  },
  purchasingRecommendations(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<PurchasingRecommendations>("purchasing", filters, signal);
  },
  sourceHealth(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<SourceHealth>("source-health", filters, signal);
  },
  storePerformanceMetrics(filters: ManagementRequest, signal?: AbortSignal) {
    return managementRequest<StorePerformanceMetrics>("store-performance", filters, signal);
  },
  managementSettings(signal?: AbortSignal) {
    return loadManagementSettings(signal);
  },
  updateStoreSetting(input: { storeKey: string; active: boolean; displayName?: string | null }) {
    return saveManagementSetting<{ saved: true }>("store", input);
  },
  updateMetricSetting(input: {
    metricId: string;
    normal: string;
    critical: string;
    cadence: string;
    owner: string;
  }) {
    return saveManagementSetting<{ saved: true }>("metric", input);
  },
  updateCashArticleSetting(input: {
    articleKey: string;
    flowType: "operating" | "investing" | "financing" | "internal" | null;
    approved: boolean;
  }) {
    return saveManagementSetting<{ saved: true }>("cash-article", input);
  },
  updateObligation(input: {
    id?: number;
    kind: "permanent" | "payroll" | "loan";
    name: string;
    amount: number;
    dueDate?: string | null;
    frequency: string;
    active: boolean;
  }) {
    return saveManagementSetting<{ saved: true; id: number }>("obligation", input);
  },
  updateProject(input: {
    id?: number;
    name: string;
    budget: number;
    actual: number;
    startDate?: string | null;
    status: "planned" | "active" | "completed" | "cancelled";
  }) {
    return saveManagementSetting<{ saved: true; id: number }>("project", input);
  },
  table(tableName: string, signal?: AbortSignal) {
    return request<TableProfile>(
      `/api/analytics/tables/${encodeURIComponent(tableName)}`,
      { signal }
    );
  },
  timeSeries(tableName: string, dateColumn: string, metricColumn?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ dateColumn });
    if (metricColumn) {
      params.set("metricColumn", metricColumn);
    }
    return request<TimeSeriesPoint[]>(
      `/api/analytics/tables/${encodeURIComponent(tableName)}/timeseries?${params}`,
      { signal }
    );
  }
};
