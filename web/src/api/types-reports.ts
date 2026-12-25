import type { ReloadCoverage, SalesPeriod } from "./types-core";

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
  reloadCoverage: ReloadCoverage & { from: string; toExclusive: string; legacyBefore?: string };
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

export type SalesPlanGroup = { key: string; name: string; depth: number; folder: boolean; revenue: number; qty: number; share: number; parentShare: number; plan: number; actual: number };
export type SalesPlanFact = { actual: number; planToDate: number; deviation: number; completion: number | null };
export type SalesPlanDay = { date: string; day: number; period: 0 | 1 | 2; periodShare: number; dayShare: number; share: number; plan: number; actual: number | null };
export type SalesPlanPeriod = { period: 0 | 1 | 2; fromDay: number; toDay: number; share: number; plan: number; actual: number | null };
export type SalesPlanStore = {
  key: string; name: string; memberKeys: string[]; baseMonth: string; baseSales: number;
  windowSales: number; share: number;
  isNew: boolean; computedPlan: number; plan: number; planSource: "computed" | "recent" | "pace" | "manual" | "none";
  groupPeriod: { from: string; to: string };
  shareMonths: string[]; baseYears: { month: string; days: { day: number; revenue: number; qty: number }[] }[]; baseScope: "store" | "network"; fact: SalesPlanFact | null; periods: SalesPlanPeriod[]; days: SalesPlanDay[];
  groups: SalesPlanGroup[]; unplanned: { items: number; revenue: number; qty: number; actual: number } | null;
  purchase: SalesPlanPurchase | null; purchaseYear: SalesPlanPurchase | null;
  yearPlan: { year: number; months: { month: string; plan: number }[]; total: number; missing: string[]; projected: string | null }; notes: string[];
};
export type SalesPlanPurchaseItem = {
  key: string; name: string; group: string; sold: number; share: number; target: number;
  buy: number | null; retail: number | null; units: number | null; sales: number; cost: number; profit: number; normative: number | null;
};
export type SalesPlanPurchase = {
  groups: { key: string; name: string; plan: number; sales: number; cost: number; profit: number; unpriced: number; unpricedTarget: number; inactive: number }[];
  items: SalesPlanPurchaseItem[]; sales: number; cost: number; profit: number;
};
export type SalesPlanChecksRow = { counts: number[]; averages: (number | null)[]; count: number; average: number | null };
export type SalesPlanChecksView = {
  stores: ({ key: string; name: string } & SalesPlanChecksRow)[]; total: SalesPlanChecksRow; lfl: SalesPlanChecksRow;
  countGrowth: number | null; averageGrowth: number | null;
  monthlyGrowth: { counts: (number | null)[]; averages: (number | null)[] } | null;
};
export type SalesPlanChecksYear = { year: number; months: string[]; actual: SalesPlanChecksView; workbook: SalesPlanChecksView };
export type SalesPlanLflYear = {
  year: number; months: string[];
  /** Pieces sold; null until the details are loaded. */
  units: { totals: number[]; lfl: number[] } | null;
  stores: { key: string; name: string; months: number[]; units: number[] | null; total: number; share: number; comparable: boolean[] }[];
  totals: number[]; total: number; lfl: number[]; lflTotal: number; change: (number | null)[]; yearChange: (number | null)[];
  totalGrowth: number | null; lflGrowth: number | null; comparableGrowth: number | null;
};
export type SalesPlanDerived = {
  growth: number; windowSum: number; yearGrowth: number | null; monthShare: number; target: number; plan: number;
  stores: { key: string; name: string; isNew: boolean; base: number; window: number; share: number; yearGrowth: number | null; plan: number | null; planToDate: number | null; actual: number | null }[];
};
/** The call center or the stores without it; `periods` are the three ten-day plans. */
export type SalesPlanSplitPart = { plan: number; periods: [number, number, number]; planToDate: number | null; actual: number | null; base: number | null; days: { plan: number; actual: number | null }[] };
export type SalesPlanReport = {
  month: string; daysInMonth: number; baseMonths: string[];
  groupPeriod: { from: string; to: string };
  factThrough: string | null;
  network: {
    lflStores: number;
    windowMonths: string[]; windowSales: number; growth: number; grownSales: number; monthShareExact: number; monthShare: number;
    target: number; plan: number; fact: SalesPlanFact | null;
  };
  newStoreCoefficient: { year: number; value: number } | null;
  lfl: SalesPlanLflYear[]; checks: SalesPlanChecksYear[] | null; checksPlan: SalesPlanDerived | null;
  callCenter: { through: string | null; years: SalesPlanLflYear[]; plan: SalesPlanDerived; aggregatorShare: number } | null;
  split: { shareMonths: string[]; dates: string[]; stores: { key: string; name: string; plan: number; calls: SalesPlanSplitPart; points: SalesPlanSplitPart; sharesFrom: "own" | "network" | "store" }[] } | null;
  purchasePeriod: { from: string; to: string };
  totalsByDay: { date: string; plan: number; actual: number | null }[];
  stores: SalesPlanStore[];
};
export type SalesPlanRequest = { month: string; /** Receipts and the purchase plan too (slower). */ details?: boolean; growth?: number; /** Growth of the number of receipts; the like-for-like change by default. */ checksGrowth?: number; plans?: Record<string, number> };
