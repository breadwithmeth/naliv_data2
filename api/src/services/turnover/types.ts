import { Prisma } from "@prisma/client";
import { type Decimal } from "../turnover-decimal.js";
import { type TurnoverCatalogNode } from "../turnover-presentation.js";
import type { TurnoverDailyRow, TurnoverNorms, TurnoverOption, TurnoverPolicy, TurnoverReport, TurnoverPreviewRow, TurnoverRequest, TurnoverRow } from "../turnover-types.js";

export type Item = TurnoverCatalogNode & {
  article: string | null; code: string | null; group: string | null; brand: string | null; unit: string | null;
  minimums: Record<string, number | null>;
};
export type Warehouse = TurnoverOption & { storeKey: string | null };
export type StockFact = [store: string, sku: string, variant: string | null, days: [date: string, quantity: string | null][]];
export type SaleFact = [store: string, sku: string, variant: string | null, events: [at: string, quantity: string | null, revenue: string | null, positive: boolean, revenueActivity: boolean][]];
export type OrderFact = [store: string, sku: string, at: string, key: string, quantity: string | null, delivery: string | null];
export type ReceiptFact = [order: string, sku: string, at: string, quantity: string | null];
export type PurchaseFact = [store: string, sku: string, quantity: string | null, cost: string | null];
export type SourceContext = {
  warehouses: Warehouse[]; brands: TurnoverOption[];
  units: TurnoverOption[]; snapshots: string[];
  batchSkus: string[];
  idleStockActivity: [sku: string | null, headerStore: string | null, warehouseStore: string | null][];
  salesDays: [store: string, date: string][]; receiptDays: [store: string, date: string][];
  /** Shop days covered only because their shift was closed on the next day (see `lateClosedDaysSql`). */
  lateClosedDays?: [store: string, date: string][];
  bounds: { firstStock: string | null; lastStock: string | null; firstSales: string | null; lastSales: string | null };
};
export type CatalogSkuScope = { selected: string[] | null; blocked: ReadonlySet<string> };
export type FactBatch = {
  stock: StockFact[]; sales: SaleFact[]; orders: OrderFact[]; receipts: ReceiptFact[]; purchases: PurchaseFact[];
  barcodes: [sku: string, codes: string[]][];
};
/** Whole-history facts of every position, read once per report. */
export type PositionAges = {
  lastSales: [store: string, sku: string, date: string | null][];
  firstStock: [store: string, sku: string, date: string][];
};
export type SourceClient = Pick<Prisma.TransactionClient, "$queryRaw">;
export type NormalizedTurnoverRequest = TurnoverRequest & {
  comparisonFrom: string; comparisonTo: string; store: string[]; storeScope: "retail" | "all"; excludeZero: boolean; includeIncomplete: boolean; category: string[]; mode: "quantity" | "money" | "both";
  groupBy: "sku" | "store" | "category" | "brand" | "day"; horizon: 7 | 14 | 30;
  risk: "all" | "no-sales" | "overstock" | "deficit" | "stagnant";
  sort: "turnover" | "stock-cost" | "no-movement" | "sales-decline" | "name";
  profile: "summary" | "full" | "sample"; norms: TurnoverPolicy;
};
export type Exposure = { exposure: Decimal | null; pricedExposure: Decimal };
export type StockValue = Exposure & { quantity: Decimal | null; cost: Decimal | null; activity?: true; stockCostEstimated?: true };
export type DailyFact = Exposure & { quantity: Decimal | null; cost: Decimal | null; revenue: Decimal | null; positive?: true;
  quantityActivity?: true; revenueActivity?: true; costEstimated?: true };
export type ExactDay = Pick<TurnoverDailyRow, "date" | "unit" | "unitKey" | "weight" | "stockCostEstimated" | "salesCostEstimated"> &
  Record<"quantity" | "stockCost" | "salesQty" | "salesCost" | "revenue", Decimal | null>;
export type CalculatedPair = { row: TurnoverRow; daily: ExactDay[]; zero: boolean };
export type Pair = {
  key: string; store: string; sku: string; item: Item; unit: string; unitToken: string;
  category: string | null; categoryName: string; brand: string | null; brandName: string;
  rootGroupKey: string | null; rootGroupName: string;
  storeName: string; norms: TurnoverNorms; minimum: number | null;
  stock: Map<string, StockValue>; sales: Map<string, DailyFact>; positiveDates: string[];
  firstStock: string | null; orders: OrderFact[]; barcodes: string[];
  /** Posted supplier receipt lines of the period; null amounts are unknown. Absent when the position had none. */
  purchases?: { quantity: Decimal | null; cost: Decimal | null };
};
export type Output = { kind: "report" | "detail"; rows: TurnoverRow[] } | { kind: "preview"; rows: TurnoverPreviewRow[] };
export type ReportWith<O extends Output> = Omit<TurnoverReport, "rows"> & { rows: O["rows"] };
