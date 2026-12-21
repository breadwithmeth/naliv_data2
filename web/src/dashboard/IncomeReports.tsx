import { BarChart3, Package, Receipt, ShieldCheck, ShoppingCart, TrendingUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import type { IncomeReport, SalesPeriod } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDecimal, formatMoney, formatMoneyCompact, formatNumber } from "../format";
import type { LoadState, DateRangeValue } from "./types";
import { SeriesGrouping, ReloadCoverageNotice } from "./ReportFilterBar";
import { formatBucket } from "./SalesReports";
import { MetricCard } from "./MetricCard";

export function IncomeReports({ dateRange }: { dateRange: DateRangeValue }) {
  const [period, setPeriod] = useState<SalesPeriod>("day");
  const [view, setView] = useState("summary");
  const [reportState, setReportState] = useState<LoadState<IncomeReport>>({
    status: "loading"
  });

  useEffect(() => {
    const controller = new AbortController();
    setReportState({ status: "loading" });
    api
      .incomeReport({ period, ...dateRange }, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          setReportState({ status: "success", data: report });
        }
      })
      .catch((caught) => {
        if (controller.signal.aborted) {
          return;
        }

        setReportState({
          status: "error",
          error: caught instanceof Error ? caught.message : "Не удалось загрузить отчет о доходе"
        });
      });

    return () => controller.abort();
  }, [dateRange.from, dateRange.to, period]);

  return (
    <section className="reports-section">
      {view === "summary" ? <div className="report-toolbar">
        <SeriesGrouping period={period} onChange={setPeriod} label="Динамика доходности" />
      </div> : null}

      {reportState.status === "loading" ? (
        <div className="empty-state">Загружаем отчет о доходе</div>
      ) : null}

      {reportState.status === "error" ? (
        <div className="empty-state">{reportState.error}</div>
      ) : null}

      {reportState.status === "success" ? (
        <IncomeReportBody report={reportState.data} period={period} view={view} onViewChange={setView} />
      ) : null}
    </section>
  );
}

export function IncomeReportBody({
  report,
  period,
  view,
  onViewChange
}: {
  report: IncomeReport;
  period: SalesPeriod;
  view: string;
  onViewChange: (view: string) => void;
}) {
  const storeItemGroups = useMemo(() => {
    const map = new Map<string, typeof report.storeItems>();
    for (const si of report.storeItems) {
      const group = map.get(si.storeKey);
      if (group) {
        group.push(si);
      } else {
        map.set(si.storeKey, [si]);
      }
    }
    // Sort groups by total store revenue (from stores array)
    const storeRevenue = new Map(report.stores.map((s) => [s.key, s.revenue]));
    return [...map.entries()].sort(
      (a, b) => (storeRevenue.get(b[0]) ?? 0) - (storeRevenue.get(a[0]) ?? 0)
    );
  }, [report.storeItems, report.stores]);

  const [showAllSummaryItems, setShowAllSummaryItems] = useState(false);
  const visibleSummaryItems = showAllSummaryItems ? report.items : report.items.slice(0, 15);
  const [showAllStores, setShowAllStores] = useState(false);
  const visibleStores = showAllStores ? report.stores : report.stores.slice(0, 15);
  const [selectedStore, setSelectedStore] = useState("");
  const [showAllStoreItems, setShowAllStoreItems] = useState(false);
  const selectedStoreGroup = storeItemGroups.find(([key]) => key === selectedStore) ?? storeItemGroups[0];
  // An empty retail-report window means the figures are unknown, not zero.
  const noSalesRows = report.summary.dateFrom === null;
  const incompleteReload = report.reloadCoverage.status !== "verified";

  return (
    <>
      <div className="report-toolbar">
        <label>Показать
          <select value={view} onChange={(event) => onViewChange(event.target.value)}>
            <option value="summary">Результат и динамика</option>
            <option value="stores">Сравнение магазинов</option>
            <option value="items">Доходность товаров</option>
            <option value="store-items">Товары в выбранном магазине</option>
          </select>
        </label>
      </div>
      <ReloadCoverageNotice coverage={report.reloadCoverage} />
      {noSalesRows ? (
        <div className="metric-note warning">
          В выбранном интервале нет строк отчётов розницы: выручка, стоимость проданного и прибыльность неизвестны, а не равны нулю. Потери из отдельных документов показываются независимо. Периоды дат в ответе относятся только к найденным строкам продаж; отсутствие строк не доказывает отсутствие фактических продаж при неполной загрузке отчётов.
        </div>
      ) : null}
      {!noSalesRows ? <p className="context-note">Даты начала и конца относятся к найденным строкам розничных продаж, а не к диапазону документов потерь. Даты без строк не считаются нулевыми продажами.</p> : null}
      {view === "summary" ? (
      <section className="metric-grid report-metric-grid six-metrics" aria-label="Метрики дохода">
        <MetricCard
          icon={<Receipt size={18} />}
          metricId="income.revenue"
          label="Чистая выручка"
          status={incompleteReload ? "partial" : undefined}
          value={noSalesRows ? null : formatMoney(report.summary.revenue)}
        />
        <MetricCard
          icon={<ShoppingCart size={18} />}
          metricId="income.cost"
          label="Оценочная стоимость проданного"
          status={incompleteReload ? "partial" : undefined}
          value={noSalesRows ? null : formatMoney(report.summary.cost)}
        />
        <MetricCard
          icon={<Package size={18} />}
          metricId="income.losses"
          label="Потери: списания и недостачи − излишки"
          status={incompleteReload ? "partial" : undefined}
          value={formatMoney(report.summary.losses)}
        />
        <MetricCard
          icon={<TrendingUp size={18} />}
          metricId="income.profit-after-loss"
          status={noSalesRows || incompleteReload || report.summary.unvaluedRevenue > 0 ? "partial" : "ready"}
          coveragePct={report.summary.costCoveragePct}
          label="Валовая прибыль после потерь"
          value={noSalesRows ? null : formatMoney(report.summary.grossProfitAfterLoss)}
        />
        <MetricCard
          icon={<BarChart3 size={18} />}
          metricId="income.margin-after-loss"
          status={noSalesRows ? "unavailable" : incompleteReload || report.summary.unvaluedRevenue > 0 ? "partial" : "ready"}
          label="Маржа после потерь"
          value={noSalesRows || report.summary.marginAfterLossPct === null ? null : `${formatDecimal(report.summary.marginAfterLossPct, 1)}%`}
        />
        <MetricCard
          icon={<ShieldCheck size={18} />}
          metricId="income.cost-coverage"
          label="Покрытие себестоимости"
          status={incompleteReload ? "partial" : undefined}
          value={noSalesRows ? null : `${formatDecimal(report.summary.costCoveragePct, 1)}%`}
          detail={noSalesRows ? undefined : `Без оценки цены: ${formatMoney(report.summary.unvaluedRevenue)}`}
        />
      </section>
      ) : null}
      <div className="metric-note warning">
        Потери вычтены (списания и недостачи ревизий минус оприходования и излишки). Отчётные суммы сохранены с НДС, который уже включён в цену; НДС не вычитался. Справочник требует выручку P&amp;L без НДС — это известное отличие, а не подтверждение соответствия. Внутренняя наценка между ИП также не устранена. Результаты остаются оценочными при неполном покрытии себестоимости.
      </div>
      <details className="report-disclosure">
        <summary>Полная формула, источники и отличия от справочника</summary>
        <div className="stack-list">
          <p>Период фильтруется полуоткрыто: дата документа ≥ начала выбранного интервала и &lt; полуночи после включительной даты «по». Продажи и возвраты берутся из строк проведённых отчётов розничных продаж: сумма строк продажи − сумма возвращённых товарных строк. Это построчная чистая выручка; она может отличаться от заголовочных сумм документов, используемых сверкой и средним чеком в разделе «Продажи». Записанные суммы включают НДС в цене по подтверждению владельца; вычет НДС не рассчитан, хотя справочник требует P&amp;L без НДС.</p>
          <p>Оценочная стоимость проданного = сумма количества строки × доступная цена единицы. Приоритет: активный регистр точки → проведённая установка себестоимости этой точки → последняя установка товара, найденная среди точек → средневзвешенная сумма поступлений за 90 дней (с вычетом записанного НДС строк). Все источники ограничены датой строго до конца выбранного интервала: period &lt; to для регистра, date &lt; to для документов; активность регистра — active IS NOT FALSE. Полученная цена применяется ко всем продажам окна, а не на каждую дату продажи. «Глобальная» установка может быть записью другой точки. Расходники (стаканы/крышки/лента/CO₂) автоматически не исключаются: §6.4 требует исключение, но подтверждённой классификации нет. Неизвестная цена не является доверенной нулевой стоимостью; сумма таких строк показана покрытием. Недостающие значения 1С попадут в отчёт после синхронизации.</p>
          <p>Прибыль до потерь = построчная выручка − оценочная себестоимость. Потери = списания + недостачи − оприходования − излишки. Для пересчёта используется денежная разница summa_fakt − coalesce(summa, 0), не разница количеств; отрицательная разница — недостача, положительная — излишек. Для пары документ/товар выбирается последняя строка line_number; при других измерениях повторные строки не суммируются. Документы должны быть проведены и без пометки удаления. Прибыль после потерь = прибыль до потерь − потери. Маржа после потерь = прибыль после потерь ÷ выручка × 100, только если выручка &gt; 0; при нуле или отрицательной выручке маржа не определена. Итоговую прибыль по товарам и точкам нельзя получить сложением процентных марж.</p>
          <p>Потери не распределяются по товарам: прибыль/маржа товарной таблицы остаются до потерь. Поля dokument_osnovanie / dokument_osnovanie_type документов корректировки и dokument_osnovanie_key пересчёта могут указывать на общий приказ инвентаризации; такие связи в базе обнаружены, но расчёт потерь их не использует. Равенство суммы само по себе не доказывает, какую строку и дату нужно исключить: повторный учёт остаётся риском, а сумма потерь — непроверенным учётным результатом. Это валовой результат, не чистая прибыль: ФОТ, аренда, налоги, банковские расходы и внутренняя наценка не вычитаются.</p>
          <p>Справочник требует исключить НДС, внутреннюю наценку и расходники из товарной себестоимости; эти исключения не выполнены. Календарный момент для исторической цены не установлен однозначно: сейчас используется последняя цена до конца окна для всех его продаж. Норма маржи точки относительно медианы сети −2/−5 процентных пунктов пока не рассчитана как статус. До подтверждённой политики цены/классификация не менялись; покрытие и эти различия нужно читать вместе с суммой прибыли.</p>
        </div>
      </details>

      {view === "summary" ? (
      <div className="reports-grid">
        <section className="panel report-chart-panel">
          <div className="panel-title">
            <h3><MetricLabel metricId="income.profit-after-loss">Валовая прибыль после потерь по периодам</MetricLabel></h3>
          </div>
          <div className="chart-wrap compact">
            {report.incomeSeries.length > 0 ? (
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={report.incomeSeries}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    dataKey="bucket"
                    tickFormatter={(value) => formatBucket(String(value), period)}
                    minTickGap={18}
                  />
                  <YAxis tickFormatter={formatMoneyCompact} width={78} />
                  <Tooltip
                    labelFormatter={(value) => formatBucket(String(value), period)}
                    formatter={(value, name) => [formatMoney(Number(value)), String(name)]}
                    labelStyle={{ color: "#172033" }}
                  />
                  <Legend />
                  <Bar dataKey="revenue" name="Выручка" fill="#2864d8" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="cost" name="Себестоимость" fill="#e07b5a" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="losses" name="Потери" fill="#b54708" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="grossProfitAfterLoss" name="Прибыль после потерь" fill="#22815f" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state inset">Нет данных о доходе за выбранный период</div>
            )}
          </div>
          <details className="report-disclosure">
            <summary>Как рассчитаны столбцы прибыли по периодам</summary>
            <p className="context-note">Ось X — день, неделя или месяц по дате документа розничного отчёта. Ось Y — сумма в ₸: синее = построчная выручка; оранжевое = оценочная себестоимость найденных строк; коричневое = чистые потери (может быть отрицательным, когда излишки превышают списания); зелёное = выручка − стоимость − потери. Столбцы — суммы за корзину периода, не среднее на день и не денежный поток. Неизвестная себестоимость не является доказанным нулём; покрытие и оценочный статус вынесены выше.</p>
            <p className="context-note">Дата корзины потерь определяется отдельно по дате документа списания, оприходования или пересчёта. Корзина только с потерями тоже попадает на график: её технические 0 выручки/стоимости не доказывают отсутствие торговли. Начало недельной/месячной корзины может находиться раньше выбранной даты «с», но суммы включают только документы внутри окна.</p>
          </details>
        </section>

        <section className="panel report-side-panel">
          <div className="panel-title">
            <h3><MetricLabel metricId="income.margin-after-loss">Маржа после потерь по периодам</MetricLabel></h3>
          </div>
          <div className="chart-wrap compact">
            {report.incomeSeries.length > 0 ? (
              <ResponsiveContainer width="100%" height={260}>
                <LineChart data={report.incomeSeries}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    dataKey="bucket"
                    tickFormatter={(value) => formatBucket(String(value), period)}
                    minTickGap={18}
                  />
                  <YAxis
                    tickFormatter={(value) => `${formatDecimal(value, 0)}%`}
                    width={48}
                  />
                  <Tooltip
                    labelFormatter={(value) => formatBucket(String(value), period)}
                    formatter={(value) => `${formatDecimal(Number(value), 1)}%`}
                    labelStyle={{ color: "#172033" }}
                  />
                  <Legend />
                  <Line
                    name="Маржа после потерь"
                    type="monotone"
                    dataKey="marginAfterLossPct"
                    stroke="#2864d8"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state inset">Нет данных о маржинальности</div>
            )}
          </div>
          <details className="report-disclosure">
            <summary>Как рассчитана линия маржи</summary>
            <p className="context-note">Точка периода = (выручка за период − оценочная себестоимость − чистые потери) ÷ выручка за период × 100. Это отношение сумм периода, а не среднее процентов товаров/точек. При нулевой или отрицательной выручке маржа не определена и линия должна иметь разрыв; пропуск не означает 0%. НДС в цене и внутренняя наценка остаются, стоимость берётся на конец выбранного интервала.</p>
          </details>
        </section>
      </div>
      ) : null}

      {view === "stores" ? (
      <section className="panel">
        <div className="panel-title">
          <div>
            <h3>Доход по магазинам</h3>
            <span>{formatNumber(report.stores.length)} магазинов</span>
          </div>
          {report.stores.length > 15 ? (
            <button
              onClick={() => setShowAllStores((v) => !v)}
              type="button"
              style={{ border: "1px solid #e4e7ec", borderRadius: "6px", padding: "4px 12px", cursor: "pointer", background: "#fff", fontSize: "13px" }}
            >
              {showAllStores ? "Свернуть" : `Показать все (${formatNumber(report.stores.length)})`}
            </button>
          ) : null}
        </div>
        <details className="report-disclosure">
          <summary>Как читать сравнение магазинов</summary>
          <p className="context-note">Строки отсортированы по построчной выручке из отчётов розницы, от большей к меньшей; по умолчанию показаны первые 15, кнопка раскрывает остальные. Потери берутся отдельно по точке, а прибыль = выручка − известная оценочная стоимость − чистые потери. Магазин, где в загруженных строках нет продаж, может всё равно показывать потери, нулевую строковую выручку/себестоимость и прибыль после потерь ниже нуля; отсутствие строк продаж не доказывает нулевую фактическую торговлю при неполной загрузке. Маржа отсутствует, если выручка ≤ 0. Неоценённая себестоимость строк включается в общий процент покрытия, но на уровне отдельной точки своего процента покрытия здесь нет.</p>
        </details>
        {visibleStores.length > 0 ? (
          <div className="heatmap-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Магазин</th>
                  <th scope="col" className="num"><MetricLabel metricId="income.revenue">Выручка по строкам</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.cost">Себестоимость</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.losses">Потери</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.store-profit-after-loss">Прибыль после потерь</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.store-margin-after-loss">Маржа после потерь</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {visibleStores.map((store) => (
                  <tr key={store.key}>
                    <td>{store.name}</td>
                    <td className="num">{formatMoney(store.revenue)}</td>
                    <td className="num">{formatMoney(store.cost)}</td>
                    <td className="num">{formatMoney(store.losses)}</td>
                    <td className="num">{formatMoney(store.grossProfitAfterLoss)}</td>
                    <td className="num">{store.marginAfterLossPct === null ? "—" : `${formatDecimal(store.marginAfterLossPct, 1)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state inset">Нет данных по магазинам</div>
        )}
      </section>
      ) : null}

      {view === "items" ? (
      <section className="panel">
        <div className="panel-title">
          <div>
            <h3>Доход по товарам — сводно</h3>
            <span>{formatNumber(report.items.length)} позиций</span>
          </div>
          {report.items.length > 15 ? (
            <button
              onClick={() => setShowAllSummaryItems((v) => !v)}
              type="button"
              style={{ border: "1px solid #e4e7ec", borderRadius: "6px", padding: "4px 12px", cursor: "pointer", background: "#fff", fontSize: "13px" }}
            >
              {showAllSummaryItems ? "Свернуть" : `Показать все (${formatNumber(report.items.length)})`}
            </button>
          ) : null}
        </div>
        <details className="report-disclosure">
          <summary>Как читать сводную доходность товаров</summary>
          <p className="context-note">Одна строка объединяет товар по всем точкам; сортировка по чистой построчной выручке по убыванию. Сначала показаны 15 позиций, остальные доступны кнопкой. Количество и сумма учитывают строки возврата со знаком минус; суммарные проценты по товарам не складываются в общую маржу. Прибыль и маржа — до потерь: общие потери не распределяются по товарам. Себестоимость суммирует только известные цены, а в SQL неизвестная цена участвует как ноль; поэтому прибыль/маржа товара могут быть завышены. Для отдельных товарных строк процент покрытия стоимости не возвращается — сверяйте с общим покрытием выше и перечнем «без оценки».</p>
        </details>
        {visibleSummaryItems.length > 0 ? (
          <div className="heatmap-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Товар</th>
                  <th scope="col" className="num"><MetricLabel metricId="income.sold-quantity">Продано</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.item-revenue">Выручка по строкам</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.item-cost">Известная себестоимость</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.item-profit-before-loss">Прибыль до потерь</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="income.item-margin-before-loss">Маржа до потерь</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {visibleSummaryItems.map((item) => (
                  <tr key={item.key}>
                    <td>{item.name}</td>
                    <td className="num">{formatDecimal(item.soldQty, 1)}</td>
                    <td className="num">{formatMoney(item.revenue)}</td>
                    <td className="num">{formatMoney(item.cost)}</td>
                    <td className="num">{formatMoney(item.grossProfit)}</td>
                    <td className="num">{item.marginPct === null ? "—" : `${formatDecimal(item.marginPct, 1)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state inset">Нет данных по товарам</div>
        )}
      </section>
      ) : null}

      {view === "store-items" ? <>
        <div className="report-toolbar">
          <label>Магазин
            <select value={selectedStoreGroup?.[0] ?? ""} onChange={(event) => { setSelectedStore(event.target.value); setShowAllStoreItems(false); }}>
              {storeItemGroups.map(([key, rows]) => <option key={key} value={key}>{rows[0]?.storeName ?? "Магазин без названия"}</option>)}
            </select>
          </label>
        </div>
        {(selectedStoreGroup ? [selectedStoreGroup] : []).map(([storeKey, storeItems]) => {
        const storeTotal = storeItems.reduce((s, i) => s + i.revenue, 0);
        return (
          <section key={storeKey} className="panel">
            <div className="panel-title">
              <div>
                <h3>Доходность товаров — {storeItems[0]?.storeName ?? "Магазин без названия"}</h3>
                <span>{formatNumber(storeItems.length)} позиций · {formatMoney(storeTotal)}</span>
              </div>
              {storeItems.length > 30 ? <button type="button" className="chip" onClick={() => setShowAllStoreItems((value) => !value)}>{showAllStoreItems ? "Свернуть" : `Показать все (${formatNumber(storeItems.length)})`}</button> : null}
            </div>
            <details className="report-disclosure">
              <summary>Как читать доходность товара в выбранной точке</summary>
              <p className="context-note">Товарные строки этой точки отсортированы по чистой построчной выручке; по умолчанию видны 30 самых крупных. Выручка, известная себестоимость и прибыль относятся к этой точке и периоду, но потери на товар не распределены: прибыль/маржа до потерь. В строках с отсутствующей ценой себестоимость подставляется как 0 только для арифметики, а не как доказанная нулевая цена; отдельное покрытие для точки/товара не показано. Неоценённые строки могут завышать прибыль и маржу до загрузки себестоимости из 1С.</p>
            </details>
            <div className="heatmap-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Товар</th>
                    <th scope="col" className="num"><MetricLabel metricId="income.sold-quantity">Продано</MetricLabel></th>
                    <th scope="col" className="num"><MetricLabel metricId="income.item-revenue">Выручка по строкам</MetricLabel></th>
                    <th scope="col" className="num"><MetricLabel metricId="income.item-cost">Известная себестоимость</MetricLabel></th>
                    <th scope="col" className="num"><MetricLabel metricId="income.item-profit-before-loss">Прибыль до потерь</MetricLabel></th>
                    <th scope="col" className="num"><MetricLabel metricId="income.item-margin-before-loss">Маржа до потерь</MetricLabel></th>
                  </tr>
                </thead>
                <tbody>
                  {(showAllStoreItems ? storeItems : storeItems.slice(0, 30)).map((item) => (
                    <tr key={item.itemKey}>
                      <td>{item.itemName}</td>
                      <td className="num">{formatDecimal(item.soldQty, 1)}</td>
                      <td className="num">{formatMoney(item.revenue)}</td>
                      <td className="num">{formatMoney(item.cost)}</td>
                      <td className="num">{formatMoney(item.grossProfit)}</td>
                      <td className="num">{item.marginPct === null ? "—" : `${formatDecimal(item.marginPct, 1)}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
        {storeItemGroups.length === 0 ? <div className="empty-state">Нет данных о товарах по магазинам</div> : null}
      </> : null}
    </>
  );
}
