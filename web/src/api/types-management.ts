import type { ReloadReadiness, ReportDateRange } from "./types-core";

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
