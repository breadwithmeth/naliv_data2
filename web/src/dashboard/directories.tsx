import { BarChart3, Receipt, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ManagementSettings } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatMoney, formatNumber } from "../format";
import { MetricCard } from "./MetricCard";
import { FullScreenState } from "./FullScreenState";

export function ObligationDirectory() {
  const [rows, setRows] = useState<ManagementSettings["obligations"]>([]);
  const [suggestions, setSuggestions] = useState<ManagementSettings["recurringExpenseSuggestions"]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.managementSettings(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setRows(data.obligations);
        setSuggestions(data.recurringExpenseSuggestions);
        setStatus("ready");
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setMessage(caught instanceof Error ? caught.message : "Не удалось загрузить обязательства");
          setStatus("error");
        }
      });
    return () => controller.abort();
  }, []);

  const updateRow = <K extends keyof ManagementSettings["obligations"][number]>(
    index: number,
    field: K,
    value: ManagementSettings["obligations"][number][K]
  ) => setRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row));

  const save = async (row: ManagementSettings["obligations"][number], index: number) => {
    setMessage(null);
    try {
      const result = await api.updateObligation({
        id: row.id || undefined,
        kind: row.kind,
        name: row.name,
        amount: row.amount,
        dueDate: row.dueDate,
        frequency: row.frequency,
        active: row.active
      });
      updateRow(index, "id", result.id);
      setMessage("Обязательство сохранено.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "Не удалось сохранить обязательство");
    }
  };

  return (
    <section className="reports-section">
      <div className="section-heading row">
        <div>
          <h2>Обязательства, ФОТ и займы</h2>
          <span>ручной источник для будущего платёжного календаря; суммы не включаются в свободные деньги без банка</span>
        </div>
        <button type="button" onClick={() => {
          setRows((current) => [...current, { id: 0, kind: "permanent", name: "", amount: 0, dueDate: null, frequency: "monthly", active: true }]);
          setStatus("ready");
        }}>Добавить</button>
      </div>
      {status === "loading" ? <FullScreenState title="Загружаем обязательства" compact /> : null}
      {status === "error" ? <div className="empty-state">{message}</div> : null}
      {status === "ready" ? (
        <>
          <section className="metric-grid report-metric-grid">
            <MetricCard
              icon={<Receipt size={18} />}
              metricId="money.registered-obligations"
              value={formatMoney(rows.filter((row) => row.active).reduce((sum, row) => sum + row.amount, 0))}
              status="partial"
              detail={`${formatNumber(rows.filter((row) => row.active).length)} активных записей`}
            />
          </section>
          <details className="report-disclosure">
            <summary>Как рассчитаны обязательства и предложения из РКО</summary>
            <p className="context-note">Введённая сумма, дата и периодичность — ручные записи, не результат банковской сверки. Итог = сумма amount всех активных строк; частота и дата не разворачиваются в будущие платежи, суммы разных периодичностей не нормализуются. Счётчик рядом — число активных строк; даже пустой реестр не означает отсутствие реальных обязательств. Предложения РКО: за последние шесть месяцев суммы расходных кассовых ордеров группируются по статье и месяцу; среднее = сумма месячных значений ÷ число месяцев, где статья встречалась (месяцы без строк не входят). Предлагаются статьи минимум с двумя такими месяцами; «N мес.» — число наблюдаемых месяцев, не срок обязательства. Принятие предложения копирует округлённую сумму в редактируемую строку; сохранение выполняется отдельно. Без банка/правил резерва этот реестр не рассчитывает свободные деньги.</p>
          </details>
          {suggestions.length > 0 ? (
            <div className="suggestion-list">
              <strong>Повторяющиеся РКО — предложения для проверки</strong>
              {suggestions.map((suggestion) => (
                <button
                  type="button"
                  key={suggestion.articleKey}
                  onClick={() => {
                    setRows((current) => [...current, {
                      id: 0,
                      kind: "permanent",
                      name: suggestion.articleName,
                      amount: Math.round(suggestion.averageMonthlyAmount),
                      dueDate: null,
                      frequency: "monthly",
                      active: true
                    }]);
                    setSuggestions((current) => current.filter((item) => item.articleKey !== suggestion.articleKey));
                  }}
                >
                  {suggestion.articleName}: ≈ {formatMoney(suggestion.averageMonthlyAmount)} / мес.
                  <small>{suggestion.activeMonths} мес. с расходом · принять</small>
                </button>
              ))}
            </div>
          ) : null}
          <div className="data-table-wrap">
          <table className="data-table settings-table">
            <thead><tr><th scope="col">Тип</th><th scope="col">Название</th><th scope="col"><MetricLabel metricId="money.registered-obligations">Сумма</MetricLabel></th><th scope="col">Дата</th><th scope="col">Периодичность</th><th scope="col">Активно</th><th scope="col" /></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.id || `new-${index}`}>
                  <td>
                    <select value={row.kind} onChange={(event) => updateRow(index, "kind", event.target.value as typeof row.kind)}>
                      <option value="permanent">Постоянный платёж</option>
                      <option value="payroll">ФОТ</option>
                      <option value="loan">Займ / кредит</option>
                    </select>
                  </td>
                  <td><input value={row.name} onChange={(event) => updateRow(index, "name", event.target.value)} /></td>
                  <td><input type="number" min="0" value={row.amount} onChange={(event) => updateRow(index, "amount", Number(event.target.value))} /></td>
                  <td><input type="date" value={row.dueDate ?? ""} onChange={(event) => updateRow(index, "dueDate", event.target.value || null)} /></td>
                  <td><input value={row.frequency} onChange={(event) => updateRow(index, "frequency", event.target.value)} /></td>
                  <td><input type="checkbox" checked={row.active} onChange={(event) => updateRow(index, "active", event.target.checked)} /></td>
                  <td><button type="button" disabled={!row.name.trim()} onClick={() => save(row, index)}>Сохранить</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {message ? <div className="metric-note">{message}</div> : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

export function ProjectDirectory() {
  const [rows, setRows] = useState<ManagementSettings["projects"]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.managementSettings(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setRows(data.projects);
        setStatus("ready");
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setMessage(caught instanceof Error ? caught.message : "Не удалось загрузить проекты");
          setStatus("error");
        }
      });
    return () => controller.abort();
  }, []);

  const updateRow = <K extends keyof ManagementSettings["projects"][number]>(
    index: number,
    field: K,
    value: ManagementSettings["projects"][number][K]
  ) => setRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row));

  const save = async (row: ManagementSettings["projects"][number], index: number) => {
    setMessage(null);
    try {
      const result = await api.updateProject({
        id: row.id || undefined,
        name: row.name,
        budget: row.budget,
        actual: row.actual,
        startDate: row.startDate,
        status: row.status
      });
      updateRow(index, "id", result.id);
      setMessage("Проект сохранён.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "Не удалось сохранить проект");
    }
  };

  return (
    <section className="reports-section">
      <div className="section-heading row">
        <div>
          <h2>Проекты развития</h2>
          <span>Бюджеты и фактические расходы. Для окупаемости нужны подтвержденные доходы, затраты и денежные потоки.</span>
        </div>
        <button type="button" onClick={() => {
          setRows((current) => [...current, { id: 0, name: "", budget: 0, actual: 0, startDate: null, status: "planned" }]);
          setStatus("ready");
        }}>Добавить проект</button>
      </div>
      {status === "loading" ? <FullScreenState title="Загружаем проекты" compact /> : null}
      {status === "error" ? <div className="empty-state">{message}</div> : null}
      {status === "ready" ? (
        <>
          <section className="metric-grid report-metric-grid">
            <MetricCard icon={<Receipt size={18} />} metricId="reinvest.budget" value={formatMoney(rows.reduce((sum, row) => sum + row.budget, 0))} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="reinvest.actual" value={formatMoney(rows.reduce((sum, row) => sum + row.actual, 0))} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="reinvest.deviation" value={formatMoney(rows.reduce((sum, row) => sum + row.actual - row.budget, 0))} />
          </section>
          <details className="report-disclosure">
            <summary>Как рассчитаны бюджет, факт и отклонение проекта</summary>
            <p className="context-note">Бюджет и факт вводятся вручную в ₸. Отклонение = факт − бюджет: положительное означает расход выше бюджета, отрицательное — пока ниже. Сводные карточки складывают все строки, в том числе запланированные, завершённые и отменённые; они не фильтруются общим периодом продаж и не являются банковскими платежами. Дата старта — ручная дата проекта. Без подтверждённого денежного потока, прибыли новой точки и полной цены открытия срок окупаемости и лимит новых открытий по §§8.5–8.8 не рассчитаны.</p>
          </details>
          <div className="data-table-wrap">
            <table className="data-table settings-table">
              <thead><tr><th scope="col">Проект</th><th scope="col"><MetricLabel metricId="reinvest.budget">Бюджет</MetricLabel></th><th scope="col"><MetricLabel metricId="reinvest.actual">Факт</MetricLabel></th><th scope="col"><MetricLabel metricId="reinvest.deviation">Отклонение</MetricLabel></th><th scope="col">Старт</th><th scope="col">Статус</th><th scope="col" /></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.id || `new-${index}`}>
                  <td><input value={row.name} onChange={(event) => updateRow(index, "name", event.target.value)} /></td>
                  <td><input type="number" min="0" value={row.budget} onChange={(event) => updateRow(index, "budget", Number(event.target.value))} /></td>
                  <td><input type="number" min="0" value={row.actual} onChange={(event) => updateRow(index, "actual", Number(event.target.value))} /></td>
                  <td>{formatMoney(row.actual - row.budget)}</td>
                  <td><input type="date" value={row.startDate ?? ""} onChange={(event) => updateRow(index, "startDate", event.target.value || null)} /></td>
                  <td>
                    <select value={row.status} onChange={(event) => updateRow(index, "status", event.target.value as typeof row.status)}>
                      <option value="planned">План</option>
                      <option value="active">В работе</option>
                      <option value="completed">Завершён</option>
                      <option value="cancelled">Отменён</option>
                    </select>
                  </td>
                  <td><button type="button" disabled={!row.name.trim()} onClick={() => save(row, index)}>Сохранить</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {message ? <div className="metric-note">{message}</div> : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
