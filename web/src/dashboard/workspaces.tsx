import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ManagementSettings } from "../api";
import { MetricLabel } from "../MetricHint";
import type { MetricId } from "../metric-definitions";
import { YearComparisonExport } from "../YearComparisonExport";
import { TurnoverReport } from "../TurnoverReport";
import type { LoadState, AppPage, DateRangeValue } from "./types";
import { UnavailableMetricPanel } from "./shared";
import { ObligationDirectory, ProjectDirectory } from "./directories";
import { StorePerformanceDashboard, ManagementDashboard } from "./ManagementDashboard";
import { SalesReports } from "./SalesReports";
import { SalesPlan } from "./SalesPlan";
import { IncomeReports } from "./IncomeReports";
import { InventoryReports } from "./InventoryReports";
import { NomenclatureReports } from "./NomenclatureReports";
import { FullScreenState } from "./FullScreenState";

export function OwnerHome({ dateRange, onNavigate }: { dateRange: DateRangeValue; onNavigate: (page: AppPage, view?: string) => void }) {
  return <>
    <StorePerformanceDashboard dateRange={dateRange} summaryOnly />
    <nav className="overview-actions" aria-label="Перейти к анализу">
      <button type="button" className="overview-action" onClick={() => onNavigate("sales")}><strong>Разобрать продажи</strong><span>Динамика, товары и время покупок</span><ChevronRight size={18} /></button>
      <button type="button" className="overview-action" onClick={() => onNavigate("stores")}><strong>Сравнить магазины</strong><span>Доходность и потери по точкам</span><ChevronRight size={18} /></button>
      <button type="button" className="overview-action" onClick={() => onNavigate("stock", "purchasing")}><strong>Проверить закупку</strong><span>Остатки и рекомендации к заказу</span><ChevronRight size={18} /></button>
      <button type="button" className="overview-action" onClick={() => onNavigate("finance")}><strong>Посмотреть деньги</strong><span>Кассы, платежи и доходность</span><ChevronRight size={18} /></button>
    </nav>
    <UnavailableMetricPanel title="Что пока нельзя рассчитать для всей сети" metrics={[
      { metricId: "money.free", reason: "Для полной оценки нужны банковские остатки и полный список предстоящих платежей." },
      { metricId: "money.position", reason: "Деньги в кассах доступны в «Финансы». Остатки на банковских счетах и незачисленные оплаты картой пока не учтены." },
      { metricId: "money.calendar", reason: "Для прогноза платежей нужны банковские остатки, зарплата, регулярные платежи и графики кредитов." }
    ]} />
  </>;
}

export function SalesWorkspace({ dateRange, view }: { dateRange: DateRangeValue; view: string }) {
  if (view === "plan") return <SalesPlan />;
  return view === "comparison" ? <YearComparisonExport dateRange={dateRange} /> : <SalesReports dateRange={dateRange} view={view} />;
}

export function FinanceWorkspace({ dateRange, view }: { dateRange: DateRangeValue; view: string }) {
  if (view === "profit") return <PnlWorkspace dateRange={dateRange} />;
  if (view === "projects") return <ReinvestmentWorkspace />;
  if (view === "payments") return <ObligationDirectory />;
  if (view === "suppliers") return <ManagementDashboard dateRange={dateRange} panel="suppliers" />;
  if (view === "cards") return <ManagementDashboard dateRange={dateRange} panel="cards" />;
  if (view === "cash") return <ManagementDashboard dateRange={dateRange} panel="cash" />;
  return <>
    <ManagementDashboard dateRange={dateRange} panel="money" />
    <UnavailableMetricPanel title="Ограничения полной денежной картины" metrics={[
      { metricId: "money.position", reason: "Показаны кассы и кассовые аппараты. Для полной суммы нужны банковские остатки и еще не зачисленные оплаты картой." },
      { metricId: "money.free", reason: "Для доступных к расходованию денег нужно учесть банк, все обязательства и резерв." },
      { metricId: "money.calendar", reason: "Плановые платежи можно вести отдельно. Прогноз поступлений и банковские остатки пока не загружены." },
      { metricId: "debt.payments-12m", reason: "Нужны список кредитов и графики платежей." },
      { metricId: "debt.dscr", reason: "Для оценки покрытия долга нужны графики платежей и подтвержденный денежный поток." }
    ]} />
  </>;
}

export function StoresWorkspace({ dateRange, view }: { dateRange: DateRangeValue; view: string }) {
  if (view === "losses") return <ManagementDashboard dateRange={dateRange} panel="losses" />;
  if (view === "lost-sales") return <ManagementDashboard dateRange={dateRange} panel="lost-sales" />;
  if (view === "productivity") return <UnavailableMetricPanel title="Показатели площади и персонала" initiallyOpen metrics={[
    { metricId: "store.revenue-m2", reason: "Не заполнена площадь торгового зала магазинов." },
    { metricId: "store.profit-m2", reason: "Не заполнена площадь торгового зала магазинов." },
    { metricId: "store.revenue-shift", reason: "Нужны табели смен и численность сотрудников по магазинам." },
    { metricId: "store.payroll-share", reason: "Нужны начисления зарплаты по магазинам." }
  ]} />;
  return <StorePerformanceDashboard dateRange={dateRange} />;
}

export function StockWorkspace({ dateRange, onDateRangeChange, view }: {
  dateRange: DateRangeValue; onDateRangeChange: (range: DateRangeValue) => void; view: string;
}) {
  if (view === "turnover") return <TurnoverReport dateRange={dateRange} onDateRangeChange={onDateRangeChange} />;
  if (view === "purchasing") return <ManagementDashboard dateRange={dateRange} panel="purchasing" />;
  if (view === "store-stock") return <ManagementDashboard dateRange={dateRange} panel="store-stock" />;
  if (view === "assortment") return <NomenclatureReports dateRange={dateRange} />;
  return <InventoryReports dateRange={dateRange} />;
}

export function PnlWorkspace({ dateRange }: { dateRange: DateRangeValue }) {
  return <>
    <IncomeReports dateRange={dateRange} />
    <UnavailableMetricPanel title="Что не входит в оценку доходности продаж" metrics={[
      { metricId: "pnl.ebitda", reason: "Операционная прибыль сети пока не рассчитана: нужны зарплата, аренда, другие постоянные расходы, налоги и правила учета внутренних передач." }
    ]} />
  </>;
}

export function ReinvestmentWorkspace() {
  return <>
    <ProjectDirectory />
    <UnavailableMetricPanel title="Лимит вложений пока не рассчитан" metrics={[
      { metricId: "reinvest.limit", reason: "Для безопасного лимита вложений нужны операционная прибыль, свободные деньги и подтвержденный денежный поток. Бюджеты и фактические расходы проектов можно вести уже сейчас." }
    ]} />
  </>;
}

export function DecisionThresholdTable() {
  const [state, setState] = useState<LoadState<ManagementSettings>>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    api.managementSettings(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ status: "success", data });
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setState({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось загрузить пороги" });
        }
      });
    return () => controller.abort();
  }, []);

  if (state.status === "loading") return <FullScreenState title="Загружаем пороги" compact />;
  if (state.status === "error") return <div className="empty-state">{state.error}</div>;
  return (
    <div className="data-table-wrap">
      <table className="data-table">
        <thead><tr><th scope="col">Метрика</th><th scope="col">Норма</th><th scope="col">Тревога</th><th scope="col">Частота</th><th scope="col">Ответственный</th></tr></thead>
        <tbody>
          {state.data?.metrics.map((row) => (
            <tr key={row.metricId}>
              <td><MetricLabel metricId={row.metricId as MetricId} /></td>
              <td>{row.normal}</td>
              <td>{row.critical}</td>
              <td>{row.cadence}</td>
              <td>{row.owner}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DecisionCenter() {
  return (
    <>
      <section className="reports-section">
        <div className="section-heading">
          <h2>Пороги и ответственные</h2>
          <span>настроенные правила; тревога создаётся только для доступной метрики</span>
        </div>
        <DecisionThresholdTable />
      </section>
      <UnavailableMetricPanel
        title="Автоматизация решений"
        metrics={[
          { metricId: "money.calendar", reason: "Реестр переноса платежей заблокирован неполным календарём." },
          { metricId: "reinvest.limit", reason: "Для проверки открытия магазина нужны данные проектов и подтвержденная прибыль сети." }
        ]}
      />

    </>
  );
}
