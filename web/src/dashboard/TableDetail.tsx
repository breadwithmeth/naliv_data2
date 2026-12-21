import { useEffect, useRef, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import type { TableProfile, TimeSeriesPoint } from "../api";
import { formatStorageBytes, formatCell, formatCompact, formatDate, formatNumber } from "../format";
import type { LoadState } from "./types";

export function TableDetail({ tableName, onTableRemoved }: { tableName: string; onTableRemoved: () => void }) {
  const [profileState, setProfileState] = useState<LoadState<TableProfile>>({
    status: "loading"
  });
  const [dateColumn, setDateColumn] = useState("");
  const [metricColumn, setMetricColumn] = useState("");
  const [series, setSeries] = useState<LoadState<TimeSeriesPoint[]>>({
    status: "idle"
  });
  const profileReloaded = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    profileReloaded.current = false;
    setProfileState({ status: "loading" });
    setSeries({ status: "idle" });
    api
      .table(tableName, controller.signal)
      .then((profile) => {
        if (controller.signal.aborted) return;
        const firstDate = profile.columns.find((column) => column.isTemporal)?.name ?? "";
        setProfileState({ status: "success", data: profile });
        setDateColumn(firstDate);
        setMetricColumn("");
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        if (caught instanceof Error && "statusCode" in caught && caught.statusCode === 404) {
          onTableRemoved();
          return;
        }
        setProfileState({
          status: "error",
          error: caught instanceof Error ? caught.message : "Не удалось загрузить таблицу"
        });
      });
    return () => controller.abort();
  }, [tableName, onTableRemoved]);

  useEffect(() => {
    if (!dateColumn) {
      return;
    }

    const controller = new AbortController();
    setSeries({ status: "loading" });
    async function loadSeries() {
      try {
        let points: TimeSeriesPoint[];
        try {
          points = await api.timeSeries(tableName, dateColumn, metricColumn || undefined, controller.signal);
        } catch (caught) {
          if (controller.signal.aborted) return;
          if (!(caught instanceof Error) || !("statusCode" in caught) || caught.statusCode !== 400 || profileReloaded.current) {
            throw caught;
          }
          // One recovery per selected table. A repeated 400 is a visible error, not a retry loop.
          profileReloaded.current = true;
          const refreshed = await api.table(tableName, controller.signal);
          if (controller.signal.aborted) return;
          const nextDate = refreshed.columns.some((column) => column.name === dateColumn && column.isTemporal)
            ? dateColumn : refreshed.columns.find((column) => column.isTemporal)?.name ?? "";
          const nextMetric = refreshed.columns.some((column) => column.name === metricColumn && column.isNumeric)
            ? metricColumn : "";
          setProfileState({ status: "success", data: refreshed });
          setDateColumn(nextDate);
          setMetricColumn(nextMetric);
          // Changed controls start one new effect and abort this request on cleanup.
          if (nextDate !== dateColumn || nextMetric !== metricColumn) {
            setSeries({ status: "idle" });
            return;
          }
          points = await api.timeSeries(tableName, nextDate, nextMetric || undefined, controller.signal);
        }
        if (!controller.signal.aborted) setSeries({ status: "success", data: points });
      } catch (caught) {
        if (controller.signal.aborted) return;
        if (caught instanceof Error && "statusCode" in caught && caught.statusCode === 404) {
          onTableRemoved();
          return;
        }
        setSeries({
          status: "error",
          error: caught instanceof Error ? caught.message : "Не удалось построить график"
        });
      }
    }
    void loadSeries();
    return () => controller.abort();
  }, [dateColumn, metricColumn, tableName, onTableRemoved]);

  if (profileState.status === "loading") {
    return <div className="empty-state">Загружаем таблицу {tableName}</div>;
  }

  if (profileState.status === "error") {
    return <div className="empty-state" role="alert">{profileState.error}</div>;
  }

  if (profileState.status !== "success") {
    return <div className="empty-state">Нет данных для таблицы {tableName}</div>;
  }

  const profile = profileState.data;
  const numericColumns = profile.columns.filter((column) => column.isNumeric);
  const dateColumns = profile.columns.filter((column) => column.isTemporal);
  const sampleColumns = profile.columns.slice(0, 8);

  return (
    <section className="table-detail">
      <div className="section-heading row">
        <div>
          <h2>{tableName}</h2>
          <span>
            {profile.table?.estimatedRows == null ? "Нет оценки строк" : `${formatCompact(profile.table.estimatedRows)} строк`} ·{" "}
            {formatStorageBytes(profile.table?.totalBytes ?? 0)}
          </span>
        </div>
        <div className="column-count">{profile.columns.length} колонок</div>
      </div>
      <details className="report-disclosure">
        <summary>Как читать диагностический график и числа таблицы</summary>
        <div className="stack-list">
          <p>График — техническая агрегация сырой таблицы без бизнес-фильтров проведения, возвратов, ИП или выбранного общего периода. Ось X = date_trunc('day', выбранное поле даты); записи без даты исключены. Ось Y = COUNT(*) строк в дате либо SUM выбранной числовой колонки. SUM пропускает SQL NULL; пустой результат суммы API превращает в 0. Показаны последние 90 дат, для которых есть строки, в хронологическом порядке — это не обязательно 90 календарных дней и не дневная выручка.</p>
          <p>«Строк, оценка» — неотрицательное pg_class.reltuples, при его отсутствии — только положительное n_live_tup, не точный COUNT. Без пригодной статистики показано «Нет оценки». «Размер» = таблица + индексы + TOAST в байтах; КБ/МБ/ГБ — десятичные единицы по 1000. Колонки/числовые/даты — число найденных столбцов соответствующего типа. Минимальная/максимальная дата — MIN/MAX непустых значений по всей таблице. avg = сумма всех не-NULL значений ÷ их количество (нулевые числа включаются); без заполненных значений показывается NULL. _loaded_at — последнее изменение содержимого, не последняя успешная загрузка. Разные колонки могут иметь разные знаменатели.</p>
          <p>Популярное значение = GROUP BY выбранной текстовой/логической колонки и COUNT(*), без строк SQL NULL; выводятся восемь самых частых значений в каждой из доступных целевых колонок. «Пример строк» — LIMIT 25 без сортировки, только первые восемь отображаемых колонок: это произвольная диагностическая выборка, не последние или наиболее важные операции. Поля заголовков/товарных строк не суммируйте между таблицами — это разные уровни детализации.</p>
        </div>
      </details>
      <details className="report-disclosure">
        <summary>Происхождение данных</summary>
        {profile.sources.length > 0 ? <dl className="stack-list">
          {profile.sources.map((source) => <div className="source-resource" key={`${source.sourceEntity}:${source.resourceTemplate}`}>
            <dt>{source.sourceEntity}</dt><dd>{source.resourceTemplate}</dd>
          </div>)}
        </dl> : <p className="context-note">Источник не зарегистрирован в ops.analytics_sources или каталог недоступен. Повторяющиеся URL не хранятся в строках компактной схемы.</p>}
      </details>

      <div className="detail-grid">
        <div className="panel wide">
          <div className="panel-title">
            <h3>Динамика</h3>
            <div className="controls">
              <select
                value={dateColumn}
                aria-label="Поле даты для диагностического графика"
                onChange={(event) => setDateColumn(event.target.value)}
                disabled={dateColumns.length === 0}
              >
                {dateColumns.length === 0 ? (
                  <option>Нет дат</option>
                ) : (
                  dateColumns.map((column) => (
                    <option key={column.name} value={column.name}>
                      {column.name}
                    </option>
                  ))
                )}
              </select>
              <select
                value={metricColumn}
                aria-label="Числовое поле для диагностического графика"
                onChange={(event) => setMetricColumn(event.target.value)}
                disabled={numericColumns.length === 0}
              >
                <option value="">Количество строк</option>
                {numericColumns.map((column) => (
                  <option key={column.name} value={column.name}>
                    Σ {column.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="chart-wrap compact">
            {series.status === "success" && series.data.length > 0 ? (
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={series.data}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    dataKey="bucket"
                    tickFormatter={(value) => formatDate(String(value))}
                    minTickGap={24}
                  />
                  <YAxis tickFormatter={formatCompact} width={68} />
                  <Tooltip
                    labelFormatter={(value) => formatDate(String(value))}
                    formatter={(value) => formatNumber(Number(value))}
                    labelStyle={{ color: "#172033" }}
                  />
                  <Line
                    type="monotone"
                    dataKey="metric"
                    stroke="#22815f"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state inset">
                {dateColumns.length === 0
                  ? "В таблице нет временных колонок"
                  : series.status === "error"
                    ? series.error
                    : "Нет точек для графика"}
              </div>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-title">
            <h3>Диапазоны дат</h3>
          </div>
          <div className="stack-list">
            {profile.temporalSummaries.length === 0 ? (
              <span className="muted">Нет временных колонок</span>
            ) : (
              profile.temporalSummaries.map((item) => (
                <div key={item.column} className="summary-row">
                  <strong>{item.column}</strong>
                  <span>
                    {formatDate(item.min)} — {formatDate(item.max)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-title">
            <h3>Числовые поля</h3>
          </div>
          <div className="stack-list">
            {profile.numericSummaries.length === 0 ? (
              <span className="muted">Нет числовых колонок</span>
            ) : (
              profile.numericSummaries.map((item) => (
                <div key={item.column} className="summary-row">
                  <strong>{item.column}</strong>
                  <span>avg {item.avg === null ? "NULL" : formatNumber(item.avg)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">
          <h3>Колонки</h3>
        </div>
        <div className="column-grid">
          {profile.columns.map((column) => (
            <div key={column.name} className="column-chip" title={column.name}>
              <strong>{column.name}</strong>
              <span>{column.dataType}</span>
            </div>
          ))}
        </div>
      </div>

      {profile.topValues.length > 0 ? (
        <div className="panel">
          <div className="panel-title">
            <h3>Популярные значения</h3>
          </div>
          <div className="top-values">
            {profile.topValues.map((group) => (
              <div key={group.column} className="top-group">
                <strong>{group.column}</strong>
                {group.values.map((value) => (
                  <div key={`${group.column}-${value.value}`} className="top-row">
                    <span>{value.value ?? "NULL"}</span>
                    <b>{formatCompact(value.count)}</b>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="panel">
        <div className="panel-title">
          <h3>Пример строк</h3>
          <span>первые 25 записей</span>
        </div>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {sampleColumns.map((column) => (
                  <th key={column.name} scope="col">{column.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {profile.sampleRows.map((row, index) => (
                <tr key={index}>
                  {sampleColumns.map((column) => (
                    <td key={column.name}>{formatCell(row[column.name])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
