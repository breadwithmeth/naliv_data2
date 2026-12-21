import { ArrowLeftRight, BarChart3, Package, Receipt, RotateCcw, ShieldCheck, ShoppingCart, Table2, TrendingUp } from "lucide-react";
import type { AcquiringMetrics, CashArticleMetrics, LossMetrics, ManagementSettings, ReloadReadiness, SourceHealth } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDate, formatDecimal, formatMoney, formatNumber } from "../format";
import type { LoadState } from "./types";
import { UnavailableMetricPanel } from "./shared";
import { MetricCard } from "./MetricCard";
import { FullScreenState } from "./FullScreenState";

export const flowTypeLabels: Record<NonNullable<ManagementSettings["cashArticles"][number]["flowType"]>, string> = {
  operating: "Операционный",
  investing: "Инвестиционный",
  financing: "Финансовый",
  internal: "Внутреннее перемещение"
};

export const reloadReadinessStatusLabels: Record<ReloadReadiness["status"], string> = {
  needs_preparation: "нужна подготовка",
  reloading: "выполняется",
  paused_capacity: "пауза по объёму базы",
  blocked: "заблокирована",
  ready: "завершена"
};

export function reloadReadinessLabel(readiness: ReloadReadiness) {
  let verifiedThrough: string | null = null;
  for (const source of readiness.sources) {
    // Undated references/snapshots have no day boundary; the global status
    // still accounts for their required jobs.
    if (source.status === "unavailable" || source.verifiedThrough === null) continue;
    if (verifiedThrough === null || source.verifiedThrough < verifiedThrough) {
      verifiedThrough = source.verifiedThrough;
    }
  }
  const boundary = verifiedThrough
    ? `источники по датам проверены до ${formatDate(verifiedThrough)} (не включительно)`
    : "проверенная граница недоступна";
  return `Перезагрузка: ${reloadReadinessStatusLabels[readiness.status]} · задания ${formatNumber(readiness.completedJobs)}/${formatNumber(readiness.totalJobs)} · ${boundary}`;
}

export function SourceHealthPanel({ state }: { state: LoadState<SourceHealth> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Качество и полнота источников</h2>
        <span>нули не считаются достоверными, когда источник отсутствует</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Проверяем источники" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <p className="metric-note" role="status">{reloadReadinessLabel(state.data.reloadReadiness)}</p>
          <div className="source-health-grid">
            {state.data.issues.map((issue) => (
              <article className={`source-health-card ${issue.severity}`} key={issue.key}>
                <strong>{issue.title}</strong>
                <span>{issue.detail}</span>
              </article>
            ))}
          </div>
          <div className="metric-note">
            {state.data.reconciliation.grossHeaderRevenue === 0 &&
            state.data.reconciliation.grossLineRevenue === 0 ? (
              <>Отчёты розницы за выбранный период не загружены — сверка шапок и строк недоступна.</>
            ) : (
              <>
                Сверка продаж: заголовки {formatMoney(state.data.reconciliation.grossHeaderRevenue)},
                строки {formatMoney(state.data.reconciliation.grossLineRevenue)}; возвраты в
                заголовках {formatMoney(state.data.reconciliation.headerReturns)}, в строках{" "}
                {formatMoney(state.data.reconciliation.lineReturns)}.
              </>
            )}
          </div>
          <details className="report-disclosure">
            <summary>Формулы покрытия и сверки исходных данных</summary>
            <div className="stack-list">
              <p>Границы наличия чеков — самая ранняя/поздняя дата проведённых, неудалённых документов во всей загруженной таблице. Счётчик периода — все такие чеки внутри выбранного окна, включая возвраты; «дни» — число уникальных календарных дат. Покрытие = эти даты ÷ календарные дни от начала окна до меньшего из его конца и начала сегодняшнего дня × 100, максимум 100%. Статус готовности начинается от 90% (правило приложения). Один чек в дате делает её присутствующей, но не доказывает загрузку всех чеков.</p>
              <p>Площади: заполнено = карточки магазинов с ploschad_torgovogo_zala &gt; 0; всего = карточки без пометки удаления (не только активные точки). Табели/зарплата — число проведённых документов за окно; их наличие само по себе не подтверждает распределение ФОТ по точкам. Банк — число таблиц со словами «raschetnogo_scheta» или «bankovskaya_vypiska» в имени; это обнаружение источника, не баланс и не проверка полноты выписок.</p>
              <p>Покрытие отдельного поля НДС = количество продажных строк, где abs(summa_nds) &gt; 0,000001, ÷ все продажные строки × 100. Строка с нулевым полем не доказывает, что цена без НДС: владелец подтвердил включённый НДС; цены сохраняются, вычет не выполнен. Порог 90% здесь только технический сигнал заполнения поля, не налоговое правило.</p>
              <p>Сверка (₸) относится к проведённым отчётам розницы внутри окна: заголовки = Σ summa_dokumenta; товарные строки = Σ summa; возвраты заголовков = Σ summa_vozvratov; возвратные строки = Σ summa отдельной возвращённой табличной части. Для чистых сумм вычитайте возвраты из соответствующего источника, не перекрёстно. Расхождение уровней не является потерей, прибылью или доказанным налогом.</p>
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}

export function LossMetricsPanel({ state }: { state: LoadState<LossMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Потери по точкам</h2>
        <span>списания минус оприходованные излишки</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Считаем потери" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid" aria-label="Метрики потерь">
            <MetricCard icon={<Receipt size={18} />} metricId="loss.writeoffs" label="Списания" value={formatMoney(state.data.summary.writeoffs)} />
            <MetricCard icon={<Package size={18} />} metricId="loss.surpluses" label="Излишки" value={formatMoney(state.data.summary.surpluses)} />
            <MetricCard
              icon={<TrendingUp size={18} />}
              metricId="loss.result"
              label="Результат ревизий"
              value={state.data.summary.netLosses < 0 ? `Излишек ${formatMoney(Math.abs(state.data.summary.netLosses))}` : formatMoney(state.data.summary.netLosses)}
            />
            <MetricCard icon={<BarChart3 size={18} />} metricId="loss.rate" label="Потери / выручка" value={`${formatDecimal(state.data.summary.lossPct, 2)}%`} />
          </section>
          <div className="metric-note">{state.data.definition}</div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Точка</th>
                  <th scope="col"><MetricLabel metricId="loss.writeoffs">Списания</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="loss.surpluses">Излишки</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="loss.result">Результат ревизий</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="loss.rate">% выручки</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.stores.map((row) => (
                  <tr key={row.storeKey}>
                    <td>{row.storeName}</td>
                    <td>{formatMoney(row.writeoffs)}</td>
                    <td>{formatMoney(row.surpluses)}</td>
                    <td>{row.netLosses < 0 ? `Излишек ${formatMoney(Math.abs(row.netLosses))}` : formatMoney(row.netLosses)}</td>
                    <td>{row.lossPct === null ? "—" : `${formatDecimal(row.lossPct, 2)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}

export function AcquiringMetricsPanel({ state }: { state: LoadState<AcquiringMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Оплата картой</h2>
        <span>Продажи, возвраты и доступные сведения о комиссии.</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Считаем эквайринг" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid six-metrics" aria-label="Метрики эквайринга">
            <MetricCard icon={<TrendingUp size={18} />} metricId="acquiring.sales" label="Продажи картами" value={formatMoney(state.data.summary.sales)} />
            <MetricCard icon={<RotateCcw size={18} />} metricId="acquiring.returns" label="Возвраты на карты" value={formatMoney(state.data.summary.returns)} />
            <MetricCard icon={<Receipt size={18} />} metricId="acquiring.turnover" label="Чистый карточный оборот" value={formatMoney(state.data.summary.turnover)} />
            <MetricCard icon={<ShoppingCart size={18} />} metricId="acquiring.commission" label="Комиссия" value={state.data.summary.commission === null ? null : formatMoney(state.data.summary.commission)} status={state.data.summary.commissionStatus} reason={state.data.summary.commission === null ? "Суммы комиссии не заполнены. Это не означает, что банк работает без комиссии." : undefined} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="acquiring.rate" label="Средняя ставка" value={state.data.summary.commissionPct === null ? null : `${formatDecimal(state.data.summary.commissionPct, 2)}%`} status={state.data.summary.commissionStatus} />
            <MetricCard icon={<Table2 size={18} />} metricId="acquiring.lines" label="Строк операций по картам" value={formatNumber(state.data.summary.recordCount)} />
          </section>
          <div className="metric-note warning">Банковские зачисления пока не загружены, поэтому деньги в пути не рассчитаны. Незаполненная комиссия не считается нулевой.</div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Точка</th>
                  <th scope="col"><MetricLabel metricId="acquiring.sales">Продажи</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="acquiring.returns">Возвраты</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="acquiring.turnover">Чистый оборот</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="acquiring.commission">Комиссия</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="acquiring.rate">Ставка</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.stores.map((row) => (
                  <tr key={row.storeKey}>
                    <td>{row.storeName}</td>
                    <td>{formatMoney(row.sales)}</td>
                    <td>{formatMoney(row.returns)}</td>
                    <td>{formatMoney(row.turnover)}</td>
                    <td>{row.commission === null ? "Нет данных" : formatMoney(row.commission)}</td>
                    <td>{row.commissionPct === null ? "Нет данных" : `${formatDecimal(row.commissionPct, 2)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}

export function CashArticleMetricsPanel({ state }: { state: LoadState<CashArticleMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Движение наличных</h2>
        <span>Поступления и расходы по кассовым документам. Банковские операции не включены.</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Собираем кассовые движения" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid" aria-label="Кассовые движения">
            <MetricCard
              icon={<TrendingUp size={18} />}
              metricId="cash.inflow"
              label="Поступления после исключений"
              value={formatMoney(state.data.summary.externalInflow)}
              status="partial"
              reason={`Внутренние перемещения исключены на ${formatMoney(state.data.summary.internalInflow)}. Неподтвержденные финансистом статьи перемещений пока остаются в поступлениях.`}
            />
            <MetricCard
              icon={<Receipt size={18} />}
              metricId="cash.outflow"
              label="Расходы после исключений"
              value={formatMoney(state.data.summary.externalOutflow)}
              status="partial"
              reason={`Внутренние перемещения исключены на ${formatMoney(state.data.summary.internalOutflow)}. Неподтвержденные финансистом статьи перемещений пока остаются в расходах.`}
            />
            <MetricCard
              icon={<BarChart3 size={18} />}
              metricId="cash.net"
              label="Разница поступлений и расходов"
              value={formatMoney(state.data.summary.net)}
              status="partial"
              reason="До подтверждения статей-перемещений это не полный внешний денежный поток."
            />
            <MetricCard icon={<Table2 size={18} />} metricId="cash.categorized" label="Строк со статьёй" value={`${formatDecimal(state.data.summary.categorizedPct, 1)}%`} />
          </section>
          <details className="report-disclosure">
            <summary>Денежные потоки и внутренние перемещения</summary>
          <section className="metric-grid report-metric-grid" aria-label="Три потока кассового ОДДС">
            <MetricCard
              icon={<TrendingUp size={18} />}
              metricId="cash.operating-inflow"
              label="Поступления операционного потока"
              value={state.data.statement.flows.operating.inflow === null ? null : formatMoney(state.data.statement.flows.operating.inflow)}
              status={state.data.statement.flows.operating.inflow === null ? "unavailable" : "partial"}
              reason={state.data.statement.flows.operating.inflow === null ? "Нет подтверждённых внешних статей в выбранной кассовой выборке." : "Только кассовые строки с подтверждённым операционным типом; банк не подключён."}
            />
            <MetricCard
              icon={<Receipt size={18} />}
              metricId="cash.operating-outflow"
              label="Расходы операционного потока"
              value={state.data.statement.flows.operating.outflow === null ? null : formatMoney(state.data.statement.flows.operating.outflow)}
              status={state.data.statement.flows.operating.outflow === null ? "unavailable" : "partial"}
              reason={state.data.statement.flows.operating.outflow === null ? "Нет подтверждённых внешних статей в выбранной кассовой выборке." : "Только кассовые строки с подтверждённым операционным типом; банк не подключён."}
            />
            <MetricCard
              icon={<TrendingUp size={18} />}
              metricId="cash.operating"
              value={state.data.statement.flows.operating.net === null ? null : formatMoney(state.data.statement.flows.operating.net)}
              status={state.data.statement.flows.operating.net === null ? "unavailable" : "partial"}
              reason={state.data.statement.flows.operating.net === null ? "Нет подтверждённых внешних статей в выбранной кассовой выборке." : "Кассовая часть потока; банковская часть не подключена."}
            />
            <MetricCard
              icon={<BarChart3 size={18} />}
              metricId="cash.investing"
              value={state.data.statement.flows.investing.net === null ? null : formatMoney(state.data.statement.flows.investing.net)}
              status={state.data.statement.flows.investing.net === null ? "unavailable" : "partial"}
              reason={state.data.statement.flows.investing.net === null ? "Нет подтверждённых внешних статей в выбранной кассовой выборке." : "Кассовая часть потока; банковская часть не подключена."}
            />
            <MetricCard
              icon={<Receipt size={18} />}
              metricId="cash.financing"
              value={state.data.statement.flows.financing.net === null ? null : formatMoney(state.data.statement.flows.financing.net)}
              status={state.data.statement.flows.financing.net === null ? "unavailable" : "partial"}
              reason={state.data.statement.flows.financing.net === null ? "Нет подтверждённых внешних статей в выбранной кассовой выборке." : "Кассовая часть потока; банковская часть не подключена."}
            />
            <MetricCard
              icon={<ShieldCheck size={18} />}
              metricId="cash.unclassified"
              value={formatMoney(state.data.statement.unclassifiedTurnover)}
              status={state.data.statement.unclassifiedTurnover > 0 ? "partial" : "ready"}
              reason={`Покрытие подтверждённой классификацией: ${formatDecimal(state.data.statement.classifiedCoveragePct, 1)}%. Неподтверждённые статьи-перемещения остаются здесь до решения финансиста.`}
            />
            <MetricCard
              icon={<ArrowLeftRight size={18} />}
              metricId="cash.internal"
              label="Внутренние перемещения"
              value={state.data.statement.internalTransferStatus === "unavailable" ? null : formatMoney(state.data.statement.internalTransferTurnover)}
              status={state.data.statement.internalTransferStatus}
              reason={state.data.statement.internalTransferStatus === "unavailable" ? "Финансист ещё не подтвердил статьи внутренних перемещений." : `Из трёх потоков исключено; ${formatNumber(state.data.statement.unallocatedInternalDocumentCount)} документов без строк учтены по суммам заголовков.`}
            />
          </section>
          <p className="context-note">Операционные поступления и расходы — разные суммы подтверждённых операционных строк; чистый поток = поступления − расходы. Инвестиционный и финансовый поток рассчитаны так же. Если во всей выбранной внешней выборке нет ни одной подтверждённой статьи, все три потока недоступны. Если подтверждён хотя бы один внешний тип, другой поток без отнесённых строк может показывать технический 0: это не доказательство отсутствия реальных операций, особенно без банка. Поле статьи и её подтверждённый тип — разные виды покрытия. Внутренние суммы исключаются из внешних потоков, ордера без расшифровки учитываются отдельно по заголовку.</p>
          </details>
          <div className="metric-note warning"><MetricLabel metricId="cash.classified-coverage">Подтверждённая классификация: {formatDecimal(state.data.statement.classifiedCoveragePct, 1)}% оборота.</MetricLabel> Переводы между своими кассами и выемки из кассовых аппаратов исключаются; неподтверждённые статьи перемещений остаются в расчётах до решения финансиста. Это не полный денежный поток сети.</div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Статья ДДС</th>
                  <th scope="col">Подтверждённый поток</th>
                  <th scope="col"><MetricLabel metricId="cash.inflow">Приход после исключений</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="cash.outflow">Расход после исключений</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="cash.net">Чистое движение</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="cash.internal">Внутри</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="cash.lines">Строк расшифровки</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.articles.map((row) => (
                  <tr key={row.articleKey}>
                    <td>{row.articleName}</td>
                    <td>{row.flowType ? flowTypeLabels[row.flowType] : "Не классифицировано"}</td>
                    <td>{formatMoney(row.inflow)}</td>
                    <td>{formatMoney(row.outflow)}</td>
                    <td>{formatMoney(row.net)}</td>
                    <td>{row.internalLineCount > 0 ? formatMoney(Math.abs(row.internalInflow) + Math.abs(row.internalOutflow)) : "—"}</td>
                    <td>{formatNumber(row.lineCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <UnavailableMetricPanel title="Что нужно для полной финансовой картины" metrics={[
            { metricId: "cash.reconciliation", reason: "Для сверки нужны банковские выписки и остатки по счетам." },
            { metricId: "pnl.intercompany-markup", reason: "Для устранения внутренней наценки нужны правила учета и связи поставок между собственными организациями." }
          ]} />
        </>
      ) : null}
    </section>
  );
}
