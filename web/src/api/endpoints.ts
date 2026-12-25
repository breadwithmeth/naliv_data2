import type { CompensationActivityOption, MarketingCompensationReport } from "../../../api/src/services/marketing-compensation-types";
import type { TurnoverOptions, TurnoverPreview, TurnoverRequest, TurnoverRowDetail } from "../../../api/src/services/turnover-types";
import { unpackTurnoverPreview, type TurnoverPreviewWire } from "../../../api/src/services/turnover-preview-wire";
import { ReportTransfer, authRequest, loadManagementSettings, managementRequest, request, saveManagementSetting } from "./client";
import { downloadWorkbook } from "./download";
import { appendReportParams, marketingCompensationParams, salesPlanParams, turnoverParams, yearComparisonParams } from "./helpers";
import type { MarketingCompensationFilters, MarketingCompensationWorkbookFilters, Overview, PresentationReportRequest, ReportDateRange, ReportRequest, SyncHealth, TableProfile, TimeSeriesPoint, User, YearComparisonRequest } from "./types-core";
import type { AcquiringMetrics, CashArticleMetrics, LossMetrics, LostSalesMetrics, ManagementRequest, MoneyPositionMetrics, PurchasingRecommendations, SourceHealth, StorePerformanceMetrics, StoreStockMetrics, SupplierTermsMetrics } from "./types-management";
import type { IncomeReport, InventoryReport, MarketingReport, NomenclatureReport, SalesPlanReport, SalesPlanRequest, SalesReport, YearComparisonPreview } from "./types-reports";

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
  async turnoverReport(filters: TurnoverRequest, signal?: AbortSignal, transfer?: ReportTransfer): Promise<TurnoverPreview> {
    return unpackTurnoverPreview(await request<TurnoverPreviewWire>(`/api/reports/turnover?${turnoverParams(filters)}`, {
      signal,
      cache: "no-store"
    }, transfer));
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
  salesPlan(filters: SalesPlanRequest, signal?: AbortSignal) {
    return request<SalesPlanReport>(`/api/reports/sales-plan?${salesPlanParams(filters)}`, { signal, cache: "no-store" });
  },
  salesPlanWorkbook(filters: SalesPlanRequest, signal?: AbortSignal) {
    return downloadWorkbook(`/api/reports/sales-plan.xlsx?${salesPlanParams(filters)}`, signal);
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
