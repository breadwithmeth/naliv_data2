import { CalendarDays, Clock, Package, Receipt, RotateCcw, ShoppingCart, Store, TrendingUp } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import type { SalesPeriod, SalesReport } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatCompact, formatDecimal, formatMoney, formatMoneyCompact, formatNumber } from "../format";
import type { LoadState, DateRangeValue } from "./types";
import { SeriesGrouping, ReloadCoverageNotice } from "./ReportFilterBar";
import { MetricCard } from "./MetricCard";

export function SalesReports({ dateRange, view }: { dateRange: DateRangeValue; view: string }) {
  const [period, setPeriod] = useState<SalesPeriod>("day");
  const [reportState, setReportState] = useState<LoadState<SalesReport>>({
    status: "loading"
  });

  useEffect(() => {
    const controller = new AbortController();
    setReportState({ status: "loading" });
    api
      .salesReport({ period, ...dateRange }, controller.signal)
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
          error: caught instanceof Error ? caught.message : "Не удалось загрузить отчеты"
        });
      });

    return () => controller.abort();
  }, [dateRange.from, dateRange.to, period]);

  return (
    <section className="reports-section">
      {view === "summary" ? <div className="report-toolbar">
        <SeriesGrouping period={period} onChange={setPeriod} label="Динамика продаж" />
      </div> : null}

      {reportState.status === "loading" ? (
        <div className="empty-state">Загружаем отчеты</div>
      ) : null}

      {reportState.status === "error" ? (
        <div className="empty-state">{reportState.error}</div>
      ) : null}

      {reportState.status === "success" ? (
        <SalesReportBody report={reportState.data} period={period} view={view} />
      ) : null}
    </section>
  );
}

export function SalesReportBody({ report, period, view }: { report: SalesReport; period: SalesPeriod; view: string }) {
  const [selectedWeekday, setSelectedWeekday] = useState(1);
  const [heatmapMetric, setHeatmapMetric] = useState<HeatmapMetric>("checks");
  const heatmapWeekdays = useMemo(() => getHeatmapWeekdays(report.heatmap.days), [report.heatmap.days]);
  const activeWeekday = heatmapWeekdays.find((weekday) => weekday.value === selectedWeekday) ?? heatmapWeekdays[0] ?? null;
  const unavailable = report.summary.dateFrom === null;
  const checkStatus = report.reloadCoverage.status === "verified" ? report.summary.checkStatus : "partial";

  return <>
    <ReloadCoverageNotice coverage={report.reloadCoverage} />
    {view === "summary" ? <section className="metric-grid report-metric-grid six-metrics" aria-label="Основные показатели продаж">
      <MetricCard icon={<TrendingUp size={18} />} metricId="sales.check-net" label="Выручка после возвратов" value={unavailable ? null : formatMoney(report.summary.revenue)} status={checkStatus} coveragePct={report.summary.checkCoveragePct ?? undefined} />
      <MetricCard icon={<Receipt size={18} />} metricId="sales.check-gross" label="Продажи до возвратов" value={unavailable ? null : formatMoney(report.summary.grossRevenue)} status={checkStatus} coveragePct={report.summary.checkCoveragePct ?? undefined} />
      <MetricCard icon={<RotateCcw size={18} />} metricId="sales.check-returns" label="Возвраты" value={unavailable ? null : formatMoney(report.summary.returns)} status={checkStatus} detail={`${formatNumber(report.summary.returnCount)} возвратных чеков`} />
      <MetricCard icon={<ShoppingCart size={18} />} metricId="sales.net-checks" label="Чистое число чеков" value={unavailable ? null : formatNumber(report.summary.orderCount - report.summary.returnCount)} status={checkStatus} coveragePct={report.summary.checkCoveragePct ?? undefined} detail={`${formatNumber(report.summary.orderCount)} продаж · ${formatNumber(report.summary.returnCount)} возвратов`} />
      <MetricCard icon={<CalendarDays size={18} />} metricId="sales.avg-check" value={unavailable || report.summary.avgCheck === null ? null : formatMoney(report.summary.avgCheck)} status={checkStatus} coveragePct={report.summary.checkCoveragePct ?? undefined} />
      <MetricCard icon={<Package size={18} />} metricId="sales.avg-items-per-check" label="Количество на чек" value={unavailable ? null : formatDecimal(report.summary.avgItemsPerCheck, 2)} status={checkStatus} />
    </section> : null}
    {unavailable ? <p className="availability-summary">За выбранный период нет загруженных чеков. Это не означает нулевые продажи.</p> : report.summary.checkStatus === "partial" ? <p className="metric-note warning">
      Есть чеки за {formatNumber(report.summary.coveredDays)} из {formatDecimal(report.summary.expectedDays ?? 0)} прошедших дней периода. Показатели рассчитаны по доступным данным и могут быть неполными.
    </p> : null}

    {view === "summary" ? <>
      <section className="panel report-chart-panel">
        <div className="panel-title"><h2><MetricLabel metricId="sales.check-net">Как менялся чековый оборот</MetricLabel></h2></div>
        <div className="chart-wrap compact">
          {report.revenueSeries.length ? <ResponsiveContainer width="100%" height={260}>
            <BarChart data={report.revenueSeries}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="bucket" tickFormatter={(value) => formatBucket(String(value), period)} minTickGap={18} />
              <YAxis tickFormatter={formatMoneyCompact} width={78} />
              <Tooltip labelFormatter={(value) => formatBucket(String(value), period)} formatter={(value) => [formatMoney(Number(value)), "Выручка по чекам"]} labelStyle={{ color: "#172033" }} />
              <Bar dataKey="revenue" fill="#2864d8" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer> : <div className="empty-state inset">Нет данных для графика за выбранный период</div>}
        </div>
      </section>
      <details className="report-disclosure">
        <summary>Как читать график выручки</summary>
        <p className="context-note">Чековый оборот: сумма проведённых чеков минус сумма возвратных чеков. Это заголовочные суммы чеков, а не строки товаров. Средний чек по справочнику считается иначе: чистая выручка проведённых отчётов розницы минус возвраты, делённая на чеки продажи минус чеки возврата. Расчёт среднего чека подавляется, если чеки ИЛИ отчёты розницы покрывают менее 90% календарных дней в выбранном периоде (это правило публикации приложения, не порог справочника), либо чистое число чеков неположительное. Даты на экране включительны, а API фильтрует от даты «с» до полуночи после даты «по»: <code>date &gt;= from AND date &lt; toExclusive</code>. Отсутствие загруженных чеков в дате нельзя считать нулём продаж.</p>
        <p className="context-note">Ось X — дата начала корзины дня, недели или месяца по дате чека; ось Y и подсказка — чистая сумма заголовков в ₸. Столбец — сумма всей корзины, не среднее на день и не официальный средний чек; K/«тыс.» и «млн» сокращают только масштаб подписи. Даты без загруженных чеков не создают доказанные нулевые столбцы, возвратная корзина может иметь отрицательный оборот.</p>
      </details>
      <details className="report-disclosure">
        <summary>Почему продажи и доходность могут отличаться</summary>
        <p className="context-note">Разница = чистая сумма заголовков чеков − чистая сумма заголовков розничных отчётов (в том числе поля возвратов отчёта). Это сверка источников, не прибыль. Она доступна, если найден хотя бы один подходящий чек, включая возвратный, и число дней с отчётами составляет не менее 80% числа дней с такими чеками. Сравниваются количества дней, не доказанное пересечение дат (технический порог приложения, не норматив справочника). «Загружено чеков» — проведённые неудалённые документы с ненулевой заголовочной суммой, включая возвратные. «Связаны» — их доля с заполненной непустой ссылкой на розничный отчёт; это ещё не подтверждение существования связанного документа в загрузке. Счётчик розничных отчётов — число разных непустых ссылок в этих чеках, не число всех отчётов базы. Дни с отчётами и периоды графика — наблюдаемые календарные даты и группы соответственно; полноту загрузки они не доказывают.</p>
        <div className="stack-list">
          <div className="summary-row"><strong>Загружено чеков</strong><span>{formatNumber(report.reconciliation.loadedCheckCount)}</span></div>
          <div className="summary-row"><strong>Связаны с розничными отчетами</strong><span>{formatDecimal(report.reconciliation.linkedCheckPct, 1)}%</span></div>
          <div className="summary-row"><strong>Розничных отчётов, указанных в чеках</strong><span>{formatNumber(report.summary.reportCount)}</span></div>
          <div className="summary-row"><strong>Разница выручки</strong><span>{report.reconciliation.difference === null ? "Нет данных для сравнения" : formatMoney(report.reconciliation.difference)}</span></div>
          <div className="summary-row"><strong>Дней с розничными отчетами</strong><span>{formatNumber(report.reconciliation.retailReportDays)}</span></div>
          <div className="summary-row"><strong>Периодов на графике</strong><span>{formatNumber(report.revenueSeries.length)}</span></div>
        </div>
      </details>
    </> : null}

    {view === "products" ? <section className="panel">
      <details className="report-disclosure">
        <summary>Как читать состав чеков</summary>
        <p className="context-note">Показаны до 30 товаров, отсортированных по сумме строк после возвратов. Количество и сумма берутся из строк «Товары» чека; возвратные строки и количество записываются со знаком минус. «Чеки» — число уникальных чеков продажи с этим товаром; один чек с несколькими товарами входит в несколько строк. «Доля чеков» делит этот счётчик товара на все чеки продажи, поэтому доли товаров могут складываться более чем в 100 %. Сумма строк товара может не совпадать с суммой заголовков чека; сверка показана отдельно.</p>
      </details>
      <div className="panel-title"><h2>Какие товары покупают</h2><span>Доля продажных чеков с товаром; доли могут пересекаться.</span></div>
      <div className="data-table-wrap"><table className="data-table">
        <thead><tr><th scope="col">Товар</th><th scope="col" className="num"><MetricLabel metricId="sales.item-quantity">Количество</MetricLabel></th><th scope="col" className="num"><MetricLabel metricId="sales.item-checks">Чеки</MetricLabel></th><th scope="col" className="num"><MetricLabel metricId="sales.item-check-share">Доля чеков</MetricLabel></th><th scope="col" className="num"><MetricLabel metricId="sales.item-revenue">Выручка после возвратов</MetricLabel></th></tr></thead>
        <tbody>{report.composition.map((row) => <tr key={row.itemKey}>
          <td>{row.itemName}</td><td className="num">{formatDecimal(row.quantity, 2)}</td><td className="num">{formatNumber(row.checkCount)}</td><td className="num">{formatDecimal(row.checkSharePct, 1)}%</td><td className="num">{formatMoney(row.revenue)}</td>
        </tr>)}</tbody>
      </table></div>
    </section> : null}

    {view === "activity" ? <section className="panel">
      <div className="panel-title"><h2>Когда покупают</h2><span>Сравните магазины по часам выбранного дня недели.</span></div>
      <div className="view-switcher">
        <div className="segmented-control" role="group" aria-label="Показатель активности">
          <button type="button" className={heatmapMetric === "checks" ? "active" : ""} aria-pressed={heatmapMetric === "checks"} onClick={() => setHeatmapMetric("checks")}>Чеки</button>
          <button type="button" className={heatmapMetric === "revenue" ? "active" : ""} aria-pressed={heatmapMetric === "revenue"} onClick={() => setHeatmapMetric("revenue")}>Выручка</button>
        </div>
        <div className="weekday-selector" role="group" aria-label="День недели">
          {heatmapWeekdays.map((weekday) => <button key={weekday.key} className={activeWeekday?.value === weekday.value ? "active" : ""} aria-pressed={activeWeekday?.value === weekday.value} type="button" onClick={() => setSelectedWeekday(weekday.value)} title={weekday.title}>{weekday.label}</button>)}
        </div>
      </div>
      {activeWeekday ? <SalesHeatmap report={report} metric={heatmapMetric} weekday={activeWeekday.value} weekdayLabel={activeWeekday.label} /> : <div className="empty-state inset">Нет данных для выбранного времени</div>}
      <details className="report-disclosure">
        <summary>Как читать тепловую карту активности</summary>
        <p className="context-note">Строка — торговая точка, столбец — час по времени чека; фильтры выбирают день недели и число продажных чеков либо деньги. Ячейка суммирует значения за выбранные дни недели внутри всего выбранного интервала, а не среднее за четыре недели. Число чеков исключает возвраты; деньги учитывают суммы продаж минус возвраты. Интенсивность цвета равна значению ячейки, делённому на максимум по всем показанным точкам и часам (максимум = 100%). Это внутриграфиковое сравнение; справочник §6.3 требует среднее по четырём неделям, которого здесь пока нет.</p>
      </details>
    </section> : null}
  </>;
}

export type HeatmapMetric = "checks" | "revenue";

export const weekdayLabels = [
  "",
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
  "Воскресенье"
];

export function getHeatmapWeekdays(days: string[]) {
  return Array.from(new Set(days.map(getIsoWeekday)))
    .filter((weekday) => weekday > 0)
    .sort((left, right) => left - right)
    .map((weekday) => {
      const weekdayDays = days
        .filter((day) => getIsoWeekday(day) === weekday)
        .sort();

      return {
        key: `weekday-${weekday}`,
        value: weekday,
        label: weekdayLabels[weekday],
        title: formatHeatmapDateList(weekdayDays)
      };
    });
}

export function SalesHeatmap({
  report,
  metric,
  weekday,
  weekdayLabel
}: {
  report: SalesReport;
  metric: HeatmapMetric;
  weekday: number;
  weekdayLabel: string;
}) {
  const aggregatedCells = useMemo(() => {
    const cells = new Map<string, { revenue: number; orderCount: number }>();

    for (const cell of report.heatmap.cells) {
      if (getIsoWeekday(cell.day) !== weekday) {
        continue;
      }

      const key = `${cell.storeKey}-${cell.hour}`;
      const current = cells.get(key) ?? { revenue: 0, orderCount: 0 };
      current.revenue += cell.revenue;
      current.orderCount += cell.orderCount;
      cells.set(key, current);
    }

    return cells;
  }, [report.heatmap.cells, weekday]);

  const heatmapRows = useMemo(
    () =>
      report.heatmap.stores.filter((store) =>
        report.heatmap.hours.some((hour) => {
          const cell = aggregatedCells.get(`${store.key}-${hour}`);
          return Boolean(cell && (cell.orderCount > 0 || cell.revenue > 0));
        })
      ),
    [aggregatedCells, report.heatmap.hours, report.heatmap.stores]
  );
  const maxMetricValue = useMemo(() => {
    return Math.max(
      ...Array.from(aggregatedCells.values()).map((cell) =>
        metric === "revenue" ? cell.revenue : cell.orderCount
      ),
      0
    );
  }, [aggregatedCells, metric]);

  if (report.heatmap.stores.length === 0 || report.heatmap.days.length === 0) {
    return <div className="empty-state inset">Нет данных для тепловой карты</div>;
  }

  if (heatmapRows.length === 0) {
    return <div className="empty-state inset">Нет данных за {weekdayLabel}</div>;
  }

  return (
    <div className="heatmap-scroll">
      <div
        className="heatmap-grid"
        style={
          {
            gridTemplateColumns: `minmax(340px, 1.6fr) repeat(${report.heatmap.hours.length}, minmax(${metric === "revenue" ? 58 : 36}px, 1fr))`
          } as CSSProperties
        }
      >
        <div className="heatmap-label heatmap-head">Магазин</div>
        {report.heatmap.hours.map((hour) => (
          <div key={hour} className="heatmap-hour heatmap-head">
            {hour}
          </div>
        ))}

        {heatmapRows.map((store) => (
          <Fragment key={store.key}>
            <div className="heatmap-label stacked" title={store.name}>
              <Store size={14} />
              <div>
                <b>{store.name}</b>
                <span>{weekdayLabel}</span>
              </div>
            </div>
            {report.heatmap.hours.map((hour) => {
              const cell = aggregatedCells.get(`${store.key}-${hour}`);
              const metricValue =
                metric === "revenue" ? (cell?.revenue ?? 0) : (cell?.orderCount ?? 0);
              const intensity = maxMetricValue > 0 ? metricValue / maxMetricValue : 0;

              return (
                <div
                  key={`${store.key}-${hour}`}
                  className={metric === "revenue" ? "heatmap-cell money" : "heatmap-cell"}
                  title={
                    metric === "revenue"
                      ? `${store.name}, ${weekdayLabel}, ${hour}:00 · ${formatMoney(cell?.revenue ?? 0)}`
                      : `${store.name}, ${weekdayLabel}, ${hour}:00 · ${formatNumber(cell?.orderCount ?? 0)} чеков · ${formatMoney(cell?.revenue ?? 0)}`
                  }
                  style={{ "--heat": intensity } as CSSProperties}
                >
                  {metricValue
                    ? metric === "revenue"
                      ? formatMoneyCompact(metricValue)
                      : formatCompact(metricValue)
                    : ""}
                </div>
              );
            })}
          </Fragment>
        ))}
      </div>
      <div className="heatmap-legend">
        <Clock size={14} />
        <span>
          {metric === "revenue"
            ? `Чистый чековый оборот за выбранные даты недели ${weekdayLabel.toLowerCase()} по часам: продажные суммы минус возвратные.`
            : `Количество продажных чеков за выбранные даты недели ${weekdayLabel.toLowerCase()} по часам; возвратные чеки в счётчик не входят.`}
        </span>
      </div>
    </div>
  );
}

export function getIsoWeekday(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 0;
  }

  const weekday = date.getDay();
  return weekday === 0 ? 7 : weekday;
}

export function formatHeatmapDay(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(date);
}

export function formatHeatmapDateList(days: string[]) {
  if (days.length === 0) {
    return "нет дат";
  }

  const visibleDays = days.slice(0, 24).map(formatHeatmapDay);
  const hiddenCount = days.length - visibleDays.length;

  return hiddenCount > 0
    ? `${visibleDays.join(", ")} и еще ${formatNumber(hiddenCount)}`
    : visibleDays.join(", ");
}

export function formatBucket(value: string, period: SalesPeriod) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  if (period === "month") {
    return new Intl.DateTimeFormat("ru-RU", {
      month: "short",
      year: "numeric"
    }).format(date);
  }

  if (period === "week") {
    return `с ${new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "2-digit"
    }).format(date)}`;
  }

  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit"
  }).format(date);
}
