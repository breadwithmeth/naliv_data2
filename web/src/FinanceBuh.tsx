import { ArrowLeftRight, BarChart3, Database, Receipt, ShieldCheck, Table2, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api";
import type {
  FinanceCashFlow,
  FinanceFlag,
  FinanceFlow,
  FinanceFlowTotals,
  FinanceMoney,
  FinancePeriodStatus,
  FinanceReconciliation,
  ReportDateRange
} from "./api";
import { formatBytes, formatDateTime, formatDecimal, formatMoney, formatNumber } from "./format";
import { MetricCard } from "./MetricCard";
import { MetricLabel } from "./MetricHint";

type LoadState<T> =
  | { status: "loading"; data?: undefined; error?: undefined }
  | { status: "success"; data: T; error?: undefined }
  | { status: "error"; data?: undefined; error: string };

function useFinanceData<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[], failure: string): LoadState<T> {
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ status: "success", data });
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setState({ status: "error", error: caught instanceof Error ? caught.message : failure });
        }
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

function Loading({ title }: { title: string }) {
  return (
    <div className="empty-state">
      <div className="loader" />
      <span>{title}</span>
    </div>
  );
}

const periodLabels: Record<FinancePeriodStatus["status"], string> = {
  verified: "сверен",
  failed: "сверка не сошлась",
  missing: "нет данных"
};

const flowLabels: Record<FinanceFlow, string> = {
  operating: "Операционный",
  investing: "Инвестиционный",
  financing: "Финансовый",
  internal: "Внутреннее перемещение",
  unclassified: "Не распределено"
};

const checkKindLabels: Record<string, string> = {
  payment_out: "Платёжки исходящие",
  payment_in: "Платёжки входящие",
  cash_in: "ПКО",
  cash_out: "РКО",
  supplier_receipt: "Поступления товаров"
};

const checkLabels: Record<string, string> = {
  R1_count: "Число документов: 1С = PostgreSQL",
  R1_audit: "Число документов (аудит)",
  R2_sum: "Сумма: прочитано = записано",
  R3_lines: "Сумма строк = шапка"
};

const checkStatusLabels: Record<string, string> = { ok: "сошлось", explained: "объяснено", mismatch: "расхождение" };

function checkLabel(checkId: string) {
  const [kind, doc] = checkId.split(":");
  return `${checkLabels[kind] ?? kind}${doc ? ` · ${checkKindLabels[doc] ?? doc}` : ""}`;
}

function FlagNotes({ flags }: { flags: FinanceFlag[] }) {
  const open = flags.filter((flag) => flag.status === "open");
  if (open.length === 0) return null;
  return (
    <div className="metric-note warning">
      Открытые отметки качества данных: {open.map((flag) => `${flag.flag} (${flag.scope})${flag.note ? ` — ${flag.note}` : ""}`).join("; ")}.
    </div>
  );
}

function OfflineNotice({ reason }: { reason: string }) {
  return <div className="empty-state">{reason} Это не означает нулевых значений.</div>;
}

// ---------------------------------------------------------------- money

export function BuhMoneyPanel({ dateRange }: { dateRange: ReportDateRange }) {
  const state = useFinanceData((signal) => api.financeMoney({ to: dateRange.to }, signal), [dateRange.to], "Не удалось загрузить остатки Бухгалтерии");
  const data = state.data;
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Бухгалтерия (1С): касса и банк</h2>
        <span>Остатки регистра бухгалтерского учёта на начало дня снимка. С данными Рознички не смешиваются.</span>
      </div>
      {state.status === "loading" ? <Loading title="Собираем остатки Бухгалтерии" /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {data && !data.available ? <OfflineNotice reason={data.reason} /> : null}
      {data?.available && !data.summary ? (
        <div className="empty-state">На выбранную дату нет снимка остатков Бухгалтерии. Это не означает, что денег нет.</div>
      ) : null}
      {data?.available && data.summary ? <MoneyBody data={data} /> : null}
    </section>
  );
}

function MoneyBody({ data }: { data: Extract<FinanceMoney, { available: true }> }) {
  const summary = data.summary!;
  const verified = data.period?.status === "verified";
  const anomalies = data.organizations.filter((row) => row.cashNegative || row.bankNegative);
  const statusReason = verified
    ? undefined
    : "Месяц снимка не подтверждён сверкой с 1С: данные могут быть неполны.";
  const cardStatus = verified && anomalies.length === 0 ? "partial" : "experimental";
  const lag = data.snapshotDate !== null && data.snapshotDate < data.asOf;
  return (
    <>
      <section className="metric-grid report-metric-grid" aria-label="Остатки Бухгалтерии">
        <MetricCard icon={<Receipt size={18} />} metricId="money.cash-buh" label="Касса" value={formatMoney(summary.cash)} status={cardStatus} asOf={data.snapshotDate} reason={statusReason} />
        <MetricCard icon={<Database size={18} />} metricId="money.bank-buh" label="Банк" value={formatMoney(summary.bank)} status={cardStatus} asOf={data.snapshotDate} reason={statusReason} />
        <MetricCard
          icon={<TrendingUp size={18} />}
          metricId="money.cash-bank-buh"
          label="Касса и банк"
          value={formatMoney(summary.total)}
          status="partial"
          asOf={data.snapshotDate}
          reason={statusReason ?? "Эквайринг в пути не включён."}
        />
      </section>
      <div className="metric-note">
        Снимок на начало {data.snapshotDate!.split("-").reverse().join(".")} (конец предыдущего дня){lag ? `; на запрошенную дату ${data.asOf.split("-").reverse().join(".")} снимка нет, показан ближайший ранний` : ""}.
        {data.period ? ` Месяц ${data.period.period}: ${periodLabels[data.period.status]}.` : ""}
      </div>
      {anomalies.length > 0 ? (
        <div className="metric-note warning">
          Отрицательный остаток: {anomalies.map((row) => `${row.orgName} — ${[row.cashNegative ? `касса ${formatMoney(row.cash)}` : "", row.bankNegative ? `банк ${formatMoney(row.bank)}` : ""].filter(Boolean).join(", ")}`).join("; ")}.
          Это аномалия учёта, не подтверждённая бухгалтером; значение показано как есть.
        </div>
      ) : null}
      <FlagNotes flags={data.flags} />
      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">ИП</th>
              <th scope="col" className="num"><MetricLabel metricId="money.cash-buh">Касса</MetricLabel></th>
              <th scope="col" className="num"><MetricLabel metricId="money.bank-buh">Банк</MetricLabel></th>
              <th scope="col" className="num"><MetricLabel metricId="money.cash-bank-buh">Итого</MetricLabel></th>
            </tr>
          </thead>
          <tbody>
            {data.organizations.map((row) => (
              <tr key={row.orgKey}>
                <td>{row.orgName}</td>
                <td className="num">{formatMoney(row.cash)}{row.cashNegative ? " ⚠" : ""}</td>
                <td className="num">{formatMoney(row.bank)}{row.bankNegative ? " ⚠" : ""}</td>
                <td className="num">{formatMoney(row.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- cash flow

function flowValue(totals: FinanceFlowTotals) {
  return { net: formatMoney(totals.net), detail: `приход ${formatMoney(totals.inflow)} · расход ${formatMoney(totals.outflow)}` };
}

export function BuhCashPanel({ dateRange }: { dateRange: ReportDateRange }) {
  const state = useFinanceData((signal) => api.financeCashFlow({ from: dateRange.from, to: dateRange.to }, signal), [dateRange.from, dateRange.to], "Не удалось загрузить движение денег Бухгалтерии");
  const data = state.data;
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Бухгалтерия (1С): движение денег</h2>
        <span>Платёжные поручения и кассовые ордера Бухгалтерии: наличные и банк. С данными Рознички не смешиваются.</span>
      </div>
      {state.status === "loading" ? <Loading title="Собираем движение денег Бухгалтерии" /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {data && !data.available ? <OfflineNotice reason={data.reason} /> : null}
      {data?.available ? <CashBody data={data} /> : null}
    </section>
  );
}

function CoverageNote({ data }: { data: Extract<FinanceCashFlow, { available: true }> }) {
  const excluded = data.coverage.periods.filter((item) => item.status !== "verified");
  if (excluded.length === 0) return null;
  return (
    <div className="metric-note warning">
      В цифры не вошли месяцы без полной сверки с 1С: {excluded.map((item) => `${item.period} — ${periodLabels[item.status]}`).join("; ")}.
      Такие месяцы показываются как «нет данных», а не как ноль.
    </div>
  );
}

function CashBody({ data }: { data: Extract<FinanceCashFlow, { available: true }> }) {
  if (data.coverage.verified.length === 0) {
    return (
      <>
        <CoverageNote data={data} />
        <div className="empty-state">За выбранный период нет месяцев, подтверждённых сверкой с 1С. Выберите другой период.</div>
      </>
    );
  }
  const { flows } = data;
  const operating = flowValue(flows.operating);
  const investing = flowValue(flows.investing);
  const financing = flowValue(flows.financing);
  const external = (["operating", "investing", "financing", "unclassified"] as const).reduce((sum, flow) => sum + flows[flow].net, 0);
  const unclassifiedTurnover = flows.unclassified.inflow + flows.unclassified.outflow;
  const marking = `Разметка автоматическая (${formatNumber(data.markup.automaticRules)} правил, подтверждено финансистом: ${formatNumber(data.markup.approvedRules)}).`;
  const reconciliation = data.reconciliation;
  return (
    <>
      <CoverageNote data={data} />
      <section className="metric-grid report-metric-grid" aria-label="Потоки движения денег">
        <MetricCard icon={<TrendingUp size={18} />} metricId="buh.cash.operating" label="Операционный поток" value={operating.net} detail={operating.detail} status="partial" reason={marking} />
        <MetricCard icon={<BarChart3 size={18} />} metricId="buh.cash.investing" label="Инвестиционный поток" value={investing.net} detail={investing.detail} status="partial" reason={marking} />
        <MetricCard icon={<Receipt size={18} />} metricId="buh.cash.financing" label="Финансовый поток" value={financing.net} detail={financing.detail} status="partial" reason={marking} />
        <MetricCard
          icon={<ShieldCheck size={18} />}
          metricId="buh.cash.unclassified"
          label="Не распределено"
          value={formatMoney(unclassifiedTurnover)}
          status={unclassifiedTurnover > 0 ? "partial" : "ready"}
          detail={`приход ${formatMoney(flows.unclassified.inflow)} · расход ${formatMoney(flows.unclassified.outflow)}`}
        />
        <MetricCard
          icon={<ArrowLeftRight size={18} />}
          metricId="buh.cash.internal"
          label="Внутренние перемещения"
          value={formatMoney(flows.internal.inflow + flows.internal.outflow)}
          status={Math.abs(flows.internal.inflow - flows.internal.outflow) < 1 ? "ready" : "partial"}
          detail={`приход ${formatMoney(flows.internal.inflow)} · расход ${formatMoney(flows.internal.outflow)}`}
          reason={Math.abs(flows.internal.inflow - flows.internal.outflow) < 1 ? undefined : "Приход и расход внутренних перемещений не равны: вторая сторона части переводов не найдена в загруженных документах."}
        />
        <MetricCard icon={<BarChart3 size={18} />} metricId="buh.cash.net" label="Чистое движение" value={formatMoney(external)} status="partial" reason="Без внутренних перемещений; нераспределённый оборот включён." />
        <MetricCard icon={<Table2 size={18} />} metricId="buh.cash.coverage" label="Распределено потоками" value={data.classifiedCoveragePct === null ? null : `${formatDecimal(data.classifiedCoveragePct, 1)}%`} status={data.classifiedCoveragePct !== null && data.classifiedCoveragePct >= 98 ? "ready" : "partial"} reason={data.classifiedCoveragePct === null ? "Нет внешнего оборота." : undefined} />
        <MetricCard icon={<Table2 size={18} />} metricId="buh.cash.categorized" label="Строк со статьёй" value={data.categorizedPct === null ? null : `${formatDecimal(data.categorizedPct, 1)}%`} status={data.categorizedPct !== null && data.categorizedPct >= 98 ? "ready" : "partial"} detail={`строк: ${formatNumber(data.lineCount)}`} />
        <MetricCard
          icon={<ShieldCheck size={18} />}
          metricId="buh.cash.reconciliation"
          label="Сверка изменения денег"
          value={reconciliation.difference === null ? null : formatMoney(reconciliation.difference)}
          status={reconciliation.status === "ok" ? "ready" : "experimental"}
          reason={reconciliation.status === "unavailable" ? reconciliation.reason ?? undefined : reconciliation.status === "mismatch" ? `Остатки и внешние документы не сходятся: разница не объяснена. Внутренние перемещения (приход − расход) ${formatMoney(reconciliation.internalNet ?? 0)}: часть переводов уходит на счета вне кассы и расчётных счетов.` : undefined}
        />
      </section>
      <div className="metric-note">
        Месяцы в расчёте: {data.coverage.verified.join(", ")}. Платёжки и ордера, у которых строки не сходятся с шапкой (зарплата, налоги, возвраты, переводы), взяты по сумме шапки.
      </div>
      {reconciliation.status !== "unavailable" ? (
        <div className="data-table-wrap">
          <table className="data-table">
            <caption>Сверка изменения денег (касса + банк): остатки против документов</caption>
            <thead>
              <tr>
                <th scope="col">ИП</th>
                <th scope="col" className="num">На начало</th>
                <th scope="col" className="num">На конец</th>
                <th scope="col" className="num">Изменение</th>
                <th scope="col" className="num">Внешнее по документам</th>
                <th scope="col" className="num">Разница</th>
                <th scope="col" className="num">Внутренние (приход − расход)</th>
              </tr>
            </thead>
            <tbody>
              {reconciliation.organizations.map((row) => (
                <tr key={row.orgKey}>
                  <td>{row.orgName}</td>
                  <td className="num">{formatMoney(row.opening)}</td>
                  <td className="num">{formatMoney(row.closing)}</td>
                  <td className="num">{formatMoney(row.delta)}</td>
                  <td className="num">{formatMoney(row.documentNet)}</td>
                  <td className="num">{formatMoney(row.difference)}</td>
                  <td className="num">{formatMoney(row.internalNet)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="data-table-wrap">
        <table className="data-table">
          <caption>Потоки по ИП</caption>
          <thead>
            <tr>
              <th scope="col">ИП</th>
              <th scope="col" className="num"><MetricLabel metricId="buh.cash.operating">Операционный</MetricLabel></th>
              <th scope="col" className="num"><MetricLabel metricId="buh.cash.investing">Инвестиционный</MetricLabel></th>
              <th scope="col" className="num"><MetricLabel metricId="buh.cash.financing">Финансовый</MetricLabel></th>
              <th scope="col" className="num"><MetricLabel metricId="buh.cash.internal">Внутренние (приход / расход)</MetricLabel></th>
              <th scope="col" className="num"><MetricLabel metricId="buh.cash.unclassified">Не распределено</MetricLabel></th>
            </tr>
          </thead>
          <tbody>
            {data.organizations.map((row) => (
              <tr key={row.orgKey}>
                <td>{row.orgName}</td>
                <td className="num">{formatMoney(row.flows.operating.net)}</td>
                <td className="num">{formatMoney(row.flows.investing.net)}</td>
                <td className="num">{formatMoney(row.flows.financing.net)}</td>
                <td className="num">{formatMoney(row.flows.internal.inflow)} / {formatMoney(row.flows.internal.outflow)}</td>
                <td className="num">{formatMoney(row.flows.unclassified.inflow + row.flows.unclassified.outflow)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="data-table-wrap">
        <table className="data-table">
          <caption>Статьи движения денег (первые {formatNumber(data.articles.length)} по обороту)</caption>
          <thead>
            <tr>
              <th scope="col">Статья ДДС</th>
              <th scope="col">Поток (авторазметка)</th>
              <th scope="col" className="num">Приход</th>
              <th scope="col" className="num">Расход</th>
              <th scope="col" className="num">Чистое</th>
              <th scope="col" className="num">Строк</th>
            </tr>
          </thead>
          <tbody>
            {data.articles.map((row) => (
              <tr key={`${row.articleKey ?? "none"}:${row.flow}`}>
                <td>{row.articleName ?? "Без статьи"}</td>
                <td>{flowLabels[row.flow]}</td>
                <td className="num">{formatMoney(row.inflow)}</td>
                <td className="num">{formatMoney(row.outflow)}</td>
                <td className="num">{formatMoney(row.net)}</td>
                <td className="num">{formatNumber(row.lines)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- reconciliation

export function BuhReconciliationPanel() {
  const state = useFinanceData((signal) => api.financeReconciliation(signal), [], "Не удалось загрузить сверку с 1С");
  const data = state.data;
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Сверка с 1С Бухгалтерией</h2>
        <span>Результаты проверок загрузки по месяцам и последние запуски. Месяц попадает в отчёты только после полной сверки.</span>
      </div>
      {state.status === "loading" ? <Loading title="Собираем результаты сверки" /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {data && !data.available ? <OfflineNotice reason={data.reason} /> : null}
      {data?.available ? <ReconciliationBody data={data} /> : null}
    </section>
  );
}

function ReconciliationBody({ data }: { data: Extract<FinanceReconciliation, { available: true }> }) {
  return (
    <>
      <FlagNotes flags={data.flags} />
      {data.periods.length === 0 ? <div className="empty-state">Результатов сверки пока нет: месяцы ещё не загружены.</div> : null}
      {data.periods.map((period) => (
        <details className="report-disclosure" key={period.period} open={period.status !== "verified"}>
          <summary>{period.period} — {periodLabels[period.status]}{period.missingChecks.length > 0 ? ` (нет проверок: ${period.missingChecks.length})` : ""}</summary>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Проверка</th>
                  <th scope="col">Результат</th>
                  <th scope="col" className="num">1С</th>
                  <th scope="col" className="num">PostgreSQL</th>
                  <th scope="col" className="num">Разница</th>
                  <th scope="col">Примечание</th>
                </tr>
              </thead>
              <tbody>
                {period.checks.map((check) => (
                  <tr key={check.checkId}>
                    <td>{checkLabel(check.checkId)}</td>
                    <td>{checkStatusLabels[check.status] ?? check.status}</td>
                    <td className="num">{check.value1c === null ? "—" : formatNumber(check.value1c)}</td>
                    <td className="num">{check.valuePg === null ? "—" : formatNumber(check.valuePg)}</td>
                    <td className="num">{check.diff === null ? "—" : formatNumber(check.diff)}</td>
                    <td>{check.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ))}
      <div className="data-table-wrap">
        <table className="data-table">
          <caption>Последние запуски загрузки</caption>
          <thead>
            <tr>
              <th scope="col">№</th>
              <th scope="col">Режим</th>
              <th scope="col">Итог</th>
              <th scope="col">Начало</th>
              <th scope="col" className="num">Запросов к 1С</th>
              <th scope="col" className="num">Объём</th>
              <th scope="col" className="num">Секунд</th>
              <th scope="col">Примечание</th>
            </tr>
          </thead>
          <tbody>
            {data.runs.map((run) => (
              <tr key={run.runId}>
                <td>{run.runId}</td>
                <td>{run.mode}</td>
                <td>{run.status}</td>
                <td>{formatDateTime(run.startedAt)}</td>
                <td className="num">{formatNumber(run.requests)}</td>
                <td className="num">{formatBytes(run.bytes)}</td>
                <td className="num">{run.seconds === null ? "—" : formatDecimal(run.seconds, 0)}</td>
                <td>{run.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
