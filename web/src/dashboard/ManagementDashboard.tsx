import { BarChart3, Boxes, Package, Receipt, Store, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { AcquiringMetrics, CashArticleMetrics, LossMetrics, LostSalesMetrics, MoneyPositionMetrics, PurchasingRecommendations, SourceHealth, StorePerformanceMetrics, StoreStockMetrics, SupplierTermsMetrics } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDecimal, formatMoney, formatNumber } from "../format";
import type { LoadState, DateRangeValue } from "./types";
import { SourceHealthPanel, LossMetricsPanel, AcquiringMetricsPanel, CashArticleMetricsPanel } from "./metricPanelsA";
import { SupplierTermsPanel, MoneyPositionPanel, LostSalesPanel, PurchasingRecommendationsPanel, StoreStockPanel } from "./metricPanelsB";
import { MetricCard } from "./MetricCard";
import { FullScreenState } from "./FullScreenState";

export function StorePerformanceDashboard({ dateRange, summaryOnly = false }: { dateRange: DateRangeValue; summaryOnly?: boolean }) {
  const [state, setState] = useState<LoadState<StorePerformanceMetrics>>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    api.storePerformanceMetrics({ ...dateRange, limit: 30 }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ status: "success", data });
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setState({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось загрузить показатели точек" });
        }
      });
    return () => controller.abort();
  }, [dateRange.from, dateRange.to]);

  const report = state.data;
  return (
    <section className="reports-section">
      <p className="context-note">По загруженным розничным отчетам магазинов, активных за 90 дней. Покрытие периода может быть неполным; доходность и запас — оценочные.</p>
      {state.status === "loading" ? <FullScreenState title="Считаем показатели точек" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {report?.summary.activeStoreCount === 0 ? <div className="empty-state">Нет магазинов с розничными продажами за последние 90 дней к концу выбранного периода. Выберите другой период; отсутствие отчётов не считается нулевой выручкой.</div> : null}
      {report && report.summary.activeStoreCount > 0 ? (
        <>
          <section className="metric-grid report-metric-grid six-metrics">
            <MetricCard icon={<Receipt size={18} />} metricId="store.revenue" label="Выручка активных точек по строкам" value={formatMoney(report.summary.revenue)} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="store.profit-after-loss" value={formatMoney(report.summary.grossProfitAfterLoss)} status={report.summary.unvaluedRevenue > 0 ? "partial" : "ready"} coveragePct={report.summary.revenue !== 0 ? (Math.abs(report.summary.revenue) - report.summary.unvaluedRevenue) / Math.abs(report.summary.revenue) * 100 : 100} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="store.margin-after-loss" value={report.summary.marginAfterLossPct === null ? null : `${formatDecimal(report.summary.marginAfterLossPct, 1)}%`} />
            <MetricCard icon={<Store size={18} />} metricId="store.active" value={formatNumber(report.summary.activeStoreCount)} />
            <MetricCard icon={<Boxes size={18} />} metricId="stock.closing-cost" value={formatMoney(report.summary.closingStockCost)} status={report.summary.closingUnvaluedQty > 0 ? "partial" : "ready"} reason={report.summary.closingUnvaluedQty > 0 ? `${formatDecimal(report.summary.closingUnvaluedQty)} ед. без стоимости` : undefined} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="stock.movement" value={report.summary.stockMovement === null ? null : formatMoney(report.summary.stockMovement)} status={report.summary.stockMovement === null ? "unavailable" : "ready"} reason={report.summary.stockMovement === null ? "Нет снимка остатков на начало периода для каждой активной точки." : undefined} />
          </section>
          {!summaryOnly ? (
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Точка</th>
                    <th scope="col" className="num"><MetricLabel metricId="store.revenue" /></th>
                    <th scope="col" className="num"><MetricLabel metricId="store.profit-after-loss" /></th>
                    <th scope="col" className="num"><MetricLabel metricId="store.margin-after-loss" /></th>
                    <th scope="col" className="num"><MetricLabel metricId="stock.closing-cost" /></th>
                    <th scope="col" className="num"><MetricLabel metricId="stock.days" /></th>
                    <th scope="col" className="num"><MetricLabel metricId="stock.average">Средний запас</MetricLabel></th>
                    <th scope="col" className="num"><MetricLabel metricId="stock.frozen" /></th>
                    <th scope="col" className="num"><MetricLabel metricId="stock.gmroi" /></th>
                  </tr>
                </thead>
                <tbody>
                  {report.stores.filter((store) => store.active).map((store) => (
                    <tr key={store.storeKey}>
                      <td>{store.storeName}</td>
                      <td className="num">{formatMoney(store.revenue)}</td>
                      <td className="num">{formatMoney(store.grossProfitAfterLoss)}</td>
                      <td className="num">{store.marginAfterLossPct === null ? "—" : `${formatDecimal(store.marginAfterLossPct, 1)}%`}</td>
                      <td className="num">{formatMoney(store.closingStockCost)}</td>
                      <td className="num">{store.daysOfStock === null ? "—" : formatDecimal(store.daysOfStock, 1)}</td>
                      <td className="num">{store.averageStockCost === null ? "—" : formatMoney(store.averageStockCost)}</td>
                      <td className="num">{store.frozenStockCost === null ? "—" : formatMoney(store.frozenStockCost)}</td>
                      <td className="num">{store.gmroi === null ? "—" : formatDecimal(store.gmroi, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <details className="report-disclosure">
            <summary>Оборачиваемость, замороженный запас и ограничения расчета</summary>
            <div className="metric-grid report-metric-grid">
            <MetricCard icon={<Package size={18} />} metricId="stock.frozen" value={report.summary.frozenStockCost === null ? null : formatMoney(report.summary.frozenStockCost)} status={report.methodology.frozenStockStatus} coveragePct={report.summary.frozenSnapshotCoveragePct} detail={report.summary.frozenStockPct === null ? undefined : <MetricLabel metricId="stock.frozen-share">{formatDecimal(report.summary.frozenStockPct, 1)}% запаса</MetricLabel>} reason={report.methodology.frozenStockStatus === "partial" ? "Недостаточно ежедневных снимков для доверенной оценки." : undefined} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="stock.gmroi" value={report.summary.gmroi === null ? null : formatDecimal(report.summary.gmroi, 2)} status={report.summary.stockSnapshotCoveragePct >= 90 ? "ready" : "partial"} coveragePct={report.summary.stockSnapshotCoveragePct} reason={report.summary.gmroi === null ? "Средний запас публикуется при покрытии периода снимками не ниже 90%." : undefined} />
            </div>
            <div className="stack-list">
              <p>Выручка и валовая прибыль используют строки проведённых розничных отчётов, а не суммы чеков: валовая прибыль после потерь = продажа − возвращённая строка − оценочная себестоимость − чистые потери. Сумма остаётся с включённым в 1С НДС и без устранения внутренней наценки; обе разницы с §6.4/§7.5 справочника остаются. Точки в рейтинге отсортированы по выручке; активность определяется продажами за 90 дней либо ручной настройкой.</p>
              <p><MetricLabel metricId="store.summary-cost-coverage">Покрытие стоимости в сетевой карточке прибыли</MetricLabel> = (abs(чистой выручки активных точек) − неоценённая абсолютная выручка) ÷ abs(чистой выручки) × 100. При нулевой чистой выручке интерфейс подставляет технические 100%; это не подтверждение полной оценки. Возвраты уменьшают знаменатель, поэтому без обрезки снизу показатель может быть отрицательным. Он не равен доле оценённых товарных ключей или денежной базе Income, где используются абсолютные суммы строк.</p>
              <p>Запас в днях точки = стоимость закрывающего остатка ÷ (себестоимость продаж за фиксированные 28 дней ÷ 28). Себестоимость 28-дневных проданных количеств оценивается тем же доступным ценовым приоритетом. Это денежный показатель по точке; товарная таблица выше показывает отношение количеств по отдельному товару.</p>
              <p>Средний запас точки = AVG оценённой стоимости наблюдаемых моментов снимка, где найден положительный товар; пропущенные и полностью нулевые моменты не дополняются нулями. GMROI точки = (прибыль после потерь × 365 ÷ календарные дни интервала) ÷ этот средний запас. Цены на конец окна применяются ко всем его снимкам. <MetricLabel metricId="stock.snapshot-coverage">Покрытие среднего запаса</MetricLabel> = разные моменты snapshot_at ÷ календарные дни, максимум 100%; несколько моментов в один день не доказывают охват разных дней. Сетевое покрытие взвешено закрывающей стоимостью, не является минимумом по точкам. В сетевую GMROI входят только активные точки с опубликованным средним запасом &gt; 0: суммируются их прибыль и средние запасы. Порог публикации 90% — правило приложения.</p>
              <p>Замороженный запас товара = max(остаток − скорость при наличии × 30, 0) × себестоимость. Скорость здесь = сумма max(чистого количества продаж за дату, 0), присоединённого к положительным наблюдениям остатка за фиксированные 28 дней, ÷ число этих наблюдений. Группировка — по моменту снимка, не уникальному календарному дню: при нескольких снимках в день его продажи могут учитываться повторно. <MetricLabel metricId="stock.frozen-snapshot-coverage">Покрытие этого окна</MetricLabel> также считает разные моменты снимка ÷ 28, максимум 100%. Товар без найденной положительной скорости целиком попадает в замороженный; это не доказанное отсутствие спроса. Доля = замороженная стоимость ÷ закрывающий запас по себестоимости × 100. §6.8 требует дни наличия, но не задаёт числовой норматив; 30 дней — настройка приложения. Пороги справочника ≤10% / &gt;20% не превращены в статус этой карточки.</p>
              <p>Движение запаса = закрывающий остаток по себестоимости − открывающий остаток по себестоимости; не покупки минус продажи, прибыль или денежный поток. Открывающий снимок — последний не позже начала «с», закрывающий — последний не позже момента конца отчёта. Покрытие открытия — доля активных точек с открывающей оценкой; ценовое покрытие закрытия — доля положительных пар «точка/товар» с ценой, не доля штук. Неполная оценка цены не становится доказанным нулём.</p>
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}

export type ManagementPanel = "losses" | "lost-sales" | "cards" | "cash" | "money" | "suppliers" | "store-stock" | "purchasing" | "sources";

export function ManagementDashboard({ dateRange, panel }: { dateRange: DateRangeValue; panel: ManagementPanel }) {
  const [losses, setLosses] = useState<LoadState<LossMetrics>>({ status: "idle" });
  const [acquiring, setAcquiring] = useState<LoadState<AcquiringMetrics>>({ status: "idle" });
  const [cash, setCash] = useState<LoadState<CashArticleMetrics>>({ status: "idle" });
  const [supplierTerms, setSupplierTerms] = useState<LoadState<SupplierTermsMetrics>>({ status: "idle" });
  const [storeStock, setStoreStock] = useState<LoadState<StoreStockMetrics>>({ status: "idle" });
  const [moneyPosition, setMoneyPosition] = useState<LoadState<MoneyPositionMetrics>>({ status: "idle" });
  const [lostSales, setLostSales] = useState<LoadState<LostSalesMetrics>>({ status: "idle" });
  const [purchasing, setPurchasing] = useState<LoadState<PurchasingRecommendations>>({ status: "idle" });
  const [sourceHealth, setSourceHealth] = useState<LoadState<SourceHealth>>({ status: "idle" });

  useEffect(() => {
    const controller = new AbortController();
    const filters = { ...dateRange, limit: 20 };
    if (panel === "sources") {
      let pending = false;
      const refresh = () => {
        if (pending || controller.signal.aborted) return;
        pending = true;
        api.sourceHealth(filters, controller.signal)
          .then((data) => {
            if (!controller.signal.aborted) setSourceHealth({ status: "success", data });
          })
          .catch((caught) => {
            if (!controller.signal.aborted) {
              setSourceHealth((previous) => ({
                status: "error",
                data: previous.data,
                error: caught instanceof Error ? caught.message : "Не удалось проверить обновление данных"
              }));
            }
          })
          .finally(() => { pending = false; });
      };
      setSourceHealth({ status: "loading" });
      refresh();
      const interval = window.setInterval(refresh, 30_000);
      return () => {
        window.clearInterval(interval);
        controller.abort();
      };
    }

    const load = <T,>(
      request: Promise<T>,
      setter: React.Dispatch<React.SetStateAction<LoadState<T>>>,
      fallback: string
    ) => {
      setter({ status: "loading" });
      request
        .then((data) => {
          if (!controller.signal.aborted) setter({ status: "success", data });
        })
        .catch((caught) => {
          if (!controller.signal.aborted) {
            setter({ status: "error", error: caught instanceof Error ? caught.message : fallback });
          }
        });
    };

    if (panel === "losses") load(api.lossMetrics(filters, controller.signal), setLosses, "Не удалось загрузить потери");
    if (panel === "lost-sales") load(api.lostSalesMetrics(filters, controller.signal), setLostSales, "Не удалось оценить упущенные продажи");
    if (panel === "cards") load(api.acquiringMetrics(filters, controller.signal), setAcquiring, "Не удалось загрузить оплаты картой");
    if (panel === "cash") load(api.cashArticleMetrics(filters, controller.signal), setCash, "Не удалось загрузить кассовые операции");
    if (panel === "money") load(api.moneyPositionMetrics(filters, controller.signal), setMoneyPosition, "Не удалось загрузить деньги в кассах");
    if (panel === "suppliers") load(api.supplierTermsMetrics(filters, controller.signal), setSupplierTerms, "Не удалось загрузить платежи поставщикам");
    if (panel === "store-stock") load(api.storeStockMetrics(filters, controller.signal), setStoreStock, "Не удалось загрузить запасы магазинов");
    if (panel === "purchasing") load(api.purchasingRecommendations(filters, controller.signal), setPurchasing, "Не удалось сформировать рекомендации к заказу");

    return () => controller.abort();
  }, [dateRange.from, dateRange.to, panel]);

  if (panel === "losses") return <LossMetricsPanel state={losses} />;
  if (panel === "lost-sales") return <LostSalesPanel state={lostSales} />;
  if (panel === "cards") return <AcquiringMetricsPanel state={acquiring} />;
  if (panel === "cash") return <CashArticleMetricsPanel state={cash} />;
  if (panel === "money") return <MoneyPositionPanel state={moneyPosition} />;
  if (panel === "suppliers") return <SupplierTermsPanel state={supplierTerms} />;
  if (panel === "store-stock") return <StoreStockPanel state={storeStock} />;
  if (panel === "purchasing") return <PurchasingRecommendationsPanel state={purchasing} />;
  return <SourceHealthPanel state={sourceHealth} />;
}
