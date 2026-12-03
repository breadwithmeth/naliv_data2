export type MonthFilters = {
  store: string[]; category: string[]; storeScope: "retail" | "all";
  excludeZero: boolean; includeIncomplete: boolean; splitByStore: boolean;
  warehouse?: string; brand?: string; sku?: string; search?: string;
};
export type MonthAmount = { value: string | null; known: string | null; missing: number; estimated: number };
export type MonthQuantities = Record<"opening" | "closing" | "average" | "saleQty" | "returnQty" | "purchaseQty", MonthAmount>;
export type MonthMetrics = Record<"opening" | "closing" | "average" | "grossRevenue" | "refundRevenue" | "netRevenue" | "netCost" | "purchases", MonthAmount>
  & { coefficient: string | null; turnoverDays: string | null; quantity: MonthQuantities | null };
export type MonthRow = { key: string; label: string; unit?: string | null; group?: string | null; metrics: MonthMetrics };
export type MonthStoreSkuRow = MonthRow & { sku: string; store: string; storeLabel: string };
export type MonthDay = { date: string; stockDate: string; quantity: MonthAmount | null }
  & Record<"closing" | "grossRevenue" | "refundRevenue" | "netRevenue" | "netCost" | "purchases", MonthAmount>;
export type MonthCoverage = { retailDays: number; chequeDays: number; receiptDays: number; balanceDates: number; outOfMonthShifts: number; outOfMonthCheques: number };
export type TurnoverMonthReport = {
  kind: "month-close"; from: string; to: string; openingDate: string; closingDate: string; generation: string;
  currency: "KZT"; status: "complete" | "partial"; metrics: MonthMetrics; coverage: MonthCoverage;
  method: string; warnings: string[]; stores: MonthRow[]; units: MonthRow[]; skus: MonthRow[]; daily: MonthDay[];
  filters: MonthFilters; storeSkus: MonthStoreSkuRow[];
};
export type MonthEvidence = {
  kind: "stock" | "sale"; at: string; rawStore: string; store: string; variant: string | null;
  quantity: string | null; amount: string | null; price: string | null; source: string | null;
  priceAt: string | null; document: string | null; line: number | null;
  priceKind?: string | null; priceScope?: "store" | "city" | "network" | null;
};
export type TurnoverMonthItem = {
  kind: "month-item"; from: string; to: string; generation: string; sku: string; name: string;
  group: string | null; article: string | null; unit: string | null; metrics: MonthMetrics;
  stores: MonthRow[]; daily: MonthDay[]; evidence: MonthEvidence[];
};
