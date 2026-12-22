import { useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import { api } from "../api";
import { PurchasePlan, ChecksTables } from "./SalesPlanDetails";
import type { SalesPlanLflYear, SalesPlanReport, SalesPlanStore } from "../api";
import { formatDecimal, formatMoney, formatNumber } from "../format";
import { FullScreenState } from "./FullScreenState";
import type { LoadState } from "./types";

const percent = (value: number, digits = 1) => `${formatDecimal(value * 100, digits)}%`;
const planSource = { computed: "расчёт", recent: "новый магазин", pace: "новый, предварительно", manual: "вручную", none: "нет базы" } as const;
const periodLabel = (from: number, to: number) => `${from}–${to}`;
const dayMonth = (date: string) => date.split("-").reverse().join(".");

/** Completion of a plan: 100% and above is on target. */
function Completion({ actual, plan }: { actual: number; plan: number }) {
  if (!(plan > 0)) return <>—</>;
  const ratio = actual / plan;
  return <span className={ratio >= 1 ? "plan-met" : "plan-missed"}>{percent(ratio)}</span>;
}

/** Fact, deviation from plan and completion cells; dashes for periods that have not started. */
function FactCells({ actual, plan }: { actual: number | null; plan: number }) {
  if (actual === null) return <><td className="num">—</td><td className="num">—</td><td className="num">—</td></>;
  return <>
    <td className="num">{formatMoney(actual)}</td><td className="num">{formatMoney(actual - plan)}</td>
    <td className="num"><Completion actual={actual} plan={plan} /></td>
  </>;
}

const factHeads = <><th className="num">Факт, ₸</th><th className="num">Отклонение, ₸</th><th className="num">Выполнение</th></>;

function nextMonth(): string {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

function StoreDetail({ store, daysInMonth, factThrough, purchasePeriod }: { purchasePeriod: SalesPlanReport["purchasePeriod"]; store: SalesPlanStore; daysInMonth: number; factThrough: string | null }) {
  const [depth, setDepth] = useState(1);
  const factDays = factThrough ? Number(factThrough.slice(8, 10)) : 0;
  // Plan of the elapsed days: of a period, and (as a share of the month) of a group.
  const periodPlanToDate = (period: number) => store.days.filter((d) => d.period === period && d.day <= factDays).reduce((a, d) => a + d.plan, 0);
  const elapsedShare = factDays ? store.days.filter((d) => d.day <= factDays).reduce((a, d) => a + d.share, 0) : 0;
  const groups = useMemo(() => store.groups.filter((g) => g.depth <= depth), [store.groups, depth]);
  return (
    <div className="plan-detail">
      {store.notes.length ? <ul className="context-note plan-notes">{store.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
      <h3>Периоды и дни</h3>
      <p className="context-note">Доли берутся за {store.shareMonths.length ? store.shareMonths.join(", ") : "—"}: доля десятидневки в месяце и доля дня внутри десятидневки усредняются по этим месяцам.</p>
      <div className="data-table-wrap">
        <table className="data-table">
          <thead><tr><th>Период</th><th className="num">Доля месяца</th><th className="num">План, ₸</th>{factThrough ? <><th className="num">План на дату, ₸</th>{factHeads}</> : null}</tr></thead>
          <tbody>{store.periods.map((p) => <tr key={p.period}>
            <td>{periodLabel(p.fromDay, p.toDay)}</td><td className="num">{percent(p.share, 2)}</td><td className="num">{formatMoney(p.plan)}</td>
            {factThrough ? <><td className="num">{p.actual === null ? "—" : formatMoney(periodPlanToDate(p.period))}</td><FactCells actual={p.actual} plan={periodPlanToDate(p.period)} /></> : null}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="data-table-wrap">
        <table className="data-table plan-days">
          <thead><tr><th>День</th><th className="num">Доля в периоде</th><th className="num">Доля месяца</th><th className="num">План, ₸</th>{factThrough ? factHeads : null}</tr></thead>
          <tbody>{store.days.map((d) => <tr key={d.date}>
            <td>{d.day}</td><td className="num">{percent(d.dayShare, 2)}</td><td className="num">{percent(d.share, 2)}</td><td className="num">{formatMoney(d.plan)}</td>
            {factThrough ? <FactCells actual={d.actual} plan={d.plan} /> : null}
          </tr>)}</tbody>
        </table>
      </div>
      <h3>План по группам — доли продаж за {dayMonth(store.groupPeriod.from)}–{dayMonth(store.groupPeriod.to)}</h3>
      {store.groups.length ? <>
        <div className="plan-depth" role="group" aria-label="Глубина групп">
          {[1, 2, 3, 99].map((d) => <button key={d} type="button" className={depth === d ? "active" : ""} onClick={() => setDepth(d)}>{d === 99 ? "До товаров" : `Уровней: ${d + 1}`}</button>)}
        </div>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead><tr><th>Группа / товар</th><th className="num">Продажи базы, ₸</th><th className="num">Кол-во</th><th className="num">Доля в вышестоящей группе</th><th className="num">План, ₸</th>{factThrough ? <><th className="num">План на дату, ₸</th>{factHeads}</> : null}</tr></thead>
            <tbody>{groups.map((g, i) => <tr key={`${g.key}-${i}`} className={g.folder ? "plan-group" : undefined}>
              <td style={{ paddingLeft: `${0.75 + g.depth * 1.1}rem` }}>{g.name}</td>
              <td className="num">{formatMoney(g.revenue)}</td><td className="num">{formatNumber(Math.round(g.qty))}</td>
              <td className="num">{percent(g.parentShare, 2)}</td><td className="num">{formatMoney(g.plan)}</td>
              {factThrough ? <><td className="num">{formatMoney(g.plan * elapsedShare)}</td><FactCells actual={g.actual} plan={g.plan * elapsedShare} /></> : null}
            </tr>)}</tbody>
          </table>
        </div>
      </> : <p className="context-note">Нет продаж для разбивки по группам.</p>}
      {store.purchase ? <PurchasePlan key={store.key} purchase={store.purchase} period={purchasePeriod} /> : null}
      <p className="context-note">Всего дней в месяце: {daysInMonth}.</p>
    </div>
  );
}

const monthNames = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const signed = (value: number | null) => value === null ? "—" : `${value > 0 ? "+" : ""}${percent(value)}`;

function LflTables({ years }: { years: SalesPlanLflYear[] }) {
  const [year, setYear] = useState(years.at(-1)?.year);
  const current = years.find((y) => y.year === year) ?? years.at(-1);
  if (!current) return null;
  return (
    <div className="plan-detail">
      <h2>Продажи по месяцам и LFL</h2>
      <div className="plan-depth" role="group" aria-label="Год">
        {years.map((y) => <button key={y.year} type="button" className={y.year === current.year ? "active" : ""} onClick={() => setYear(y.year)}>{y.year}</button>)}
      </div>
      {current.lflGrowth !== null ? <p className="context-note">
        К тем же месяцам {current.year - 1}: вся сеть <strong>{signed(current.totalGrowth)}</strong>, LFL как в таблице <strong>{signed(current.lflGrowth)}</strong>,
        {" "}LFL при одинаковом составе магазинов <strong>{signed(current.comparableGrowth)}</strong>. В LFL магазин входит с тех месяцев, в которых он продавал и год назад; серым отмечены месяцы вне LFL.
        {" "}«Как в таблице» сравнивает строки LFL двух лет, в которых набор магазинов может отличаться.
      </p> : null}
      <div className="data-table-wrap">
        <table className="data-table">
          <thead><tr><th>Магазин</th>{current.months.map((m) => <th className="num" key={m}>{monthNames[Number(m.slice(5)) - 1]}</th>)}<th className="num">Итого</th><th className="num">Доля</th></tr></thead>
          <tbody>
            {current.stores.map((s) => <tr key={s.key}><td>{s.name}</td>
              {s.months.map((v, i) => <td key={current.months[i]} className={s.comparable[i] ? "num" : "num plan-outside-lfl"}>{v ? formatMoney(v) : "—"}</td>)}
              <td className="num">{formatMoney(s.total)}</td><td className="num">{percent(s.share, 2)}</td></tr>)}
            <tr className="plan-group"><td>Итого</td>{current.totals.map((v, i) => <td className="num" key={current.months[i]}>{formatMoney(v)}</td>)}<td className="num">{formatMoney(current.total)}</td><td className="num">100%</td></tr>
            <tr className="plan-group"><td>LFL итого</td>{current.lfl.map((v, i) => <td className="num" key={current.months[i]}>{formatMoney(v)}</td>)}<td className="num">{formatMoney(current.lflTotal)}</td><td /></tr>
            <tr><td>кэф к прошлому месяцу</td>{current.change.map((v, i) => <td className="num" key={current.months[i]}>{signed(v)}</td>)}<td /><td /></tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SalesPlan() {
  const [growth, setGrowth] = useState(0.2);
  const [growthText, setGrowthText] = useState("20");
  const [month, setMonth] = useState(nextMonth);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [state, setState] = useState<LoadState<SalesPlanReport>>({ status: "idle" });
  const [details, setDetails] = useState<"idle" | "loading" | "error">("idle");
  const [selected, setSelected] = useState<string | null>(null);
  const [download, setDownload] = useState<{ status: "idle" | "loading" | "error"; error?: string }>({ status: "idle" });

  useEffect(() => {
    const controller = new AbortController();
    setState((previous) => ({ status: "loading", data: previous.data }));
    const request = { month, growth, plans: overrides };
    setDetails("idle");
    // The plan is shown at once; receipts and the purchase plan take longer and follow.
    void (async () => {
      try {
        const data = await api.salesPlan(request, controller.signal);
        setState({ status: "success", data });
        setSelected((key) => key && data.stores.some((s) => s.key === key) ? key : data.stores[0]?.key ?? null);
      } catch (caught) {
        if (!controller.signal.aborted) setState({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось рассчитать план" });
        return;
      }
      setDetails("loading");
      try {
        const data = await api.salesPlan({ ...request, details: true }, controller.signal);
        setState({ status: "success", data }); setDetails("idle");
      } catch { if (!controller.signal.aborted) setDetails("error"); }
    })();
    return () => controller.abort();
  }, [month, growth, overrides]);

  async function downloadExcel() {
    setDownload({ status: "loading" });
    try {
      const result = await api.salesPlanWorkbook({ month, growth, plans: overrides });
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url; link.download = result.filename; document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setDownload({ status: "idle" });
    } catch (caught) {
      setDownload({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось скачать файл" });
    }
  }

  function applyOverrides() {
    const next: Record<string, number> = {};
    for (const [key, text] of Object.entries(draft)) {
      const value = Number(text.replace(/\s/g, "").replace(",", "."));
      if (text.trim() !== "" && Number.isFinite(value) && value >= 0) next[key] = value;
    }
    setOverrides(next);
  }

  function applyGrowth() {
    const value = Number(growthText.replace(",", "."));
    if (growthText.trim() !== "" && Number.isFinite(value) && value >= -90 && value <= 500) setGrowth(Math.round(value * 100) / 10_000);
    else setGrowthText(String(growth * 100));
  }

  const report = state.data;
  const store = report?.stores.find((s) => s.key === selected) ?? null;
  return (
    <section className="plan-page" aria-label="План продаж">
      <div className="plan-controls">
        <label>Месяц плана <input type="month" value={month} onChange={(event) => { if (event.target.value) { setMonth(event.target.value); setOverrides({}); setDraft({}); } }} /></label>
        <label>Рост сети, % <input className="plan-input" inputMode="decimal" value={growthText} onChange={(event) => setGrowthText(event.target.value)}
          onBlur={applyGrowth} onKeyDown={(event) => { if (event.key === "Enter") applyGrowth(); }} /></label>
        <button type="button" onClick={downloadExcel} disabled={download.status === "loading" || !report}><Download size={16} />{download.status === "loading" ? "Готовим файл…" : "Скачать Excel"}</button>
      </div>
      {download.status === "error" ? <div className="empty-state" role="alert">{download.error}</div> : null}
      {state.status === "loading" && !report ? <FullScreenState title="Считаем план" compact /> : null}
      {state.status === "error" ? <div className="empty-state" role="alert">{state.error}</div> : null}
      {report ? <>
        <p className="context-note">
          План сети = продажи за {report.network.windowMonths[0]} – {report.network.windowMonths.at(-1)} ({formatMoney(report.network.windowSales)}) × {formatDecimal(1 + report.network.growth, 2)} × доля месяца {percent(report.network.monthShare, 0)}
          {" "}(точно {percent(report.network.monthShareExact)}) = <strong>{formatMoney(report.network.target)}</strong>. План магазина = план сети × доля магазина за тот же период.
          Доли десятидневок и дней усредняются за {report.baseMonths.join(", ")}. Сумма по магазинам: <strong>{formatMoney(report.network.plan)}</strong>.
          {report.stores.some((s) => s.planSource === "recent" || s.planSource === "pace") ? ` Недавно открытые магазины считаются отдельно: продажи прошлого месяца${report.newStoreCoefficient ? ` и средний прирост LFL ${report.newStoreCoefficient.year} года (${signed(report.newStoreCoefficient.value)})` : ""}, поэтому сумма отличается от плана сети. Любой план можно ввести вручную.` : ""}
          {state.status === "loading" ? " Пересчитываем…" : ""}
        </p>
        {report.factThrough && report.network.fact ? <p className="context-note">
          Факт по {dayMonth(report.factThrough)}: <strong>{formatMoney(report.network.fact.actual)}</strong> из {formatMoney(report.network.fact.planToDate)} плана на эти дни —
          выполнение <Completion actual={report.network.fact.actual} plan={report.network.fact.planToDate} />.
        </p> : null}
        <div className="data-table-wrap">
          <table className="data-table">
            <thead><tr>
              <th>Магазин</th><th className="num">План на месяц, ₸</th>{report.factThrough ? <><th className="num">План на дату, ₸</th>{factHeads}</> : null}
              <th className="num">Продажи {report.baseMonths[0]}, ₸</th><th className="num">Продажи за период, ₸</th><th className="num">Доля магазина</th><th>Источник</th><th className="num">Свой план, ₸</th>
              {["1–10", "11–20", `21–${report.daysInMonth}`].map((label) => <th className="num" key={label}>{label}</th>)}
            </tr></thead>
            <tbody>{report.stores.map((s) => <tr key={s.key} className={s.key === selected ? "selected" : undefined}>
              <td><button type="button" className="link-button" onClick={() => setSelected(s.key)}>{s.name}</button></td>
              <td className="num"><strong>{formatMoney(s.plan)}</strong></td>
              {report.factThrough && s.fact ? <><td className="num">{formatMoney(s.fact.planToDate)}</td><FactCells actual={s.fact.actual} plan={s.fact.planToDate} /></> : null}
              <td className="num">{formatMoney(s.baseSales)}</td>
              <td className="num">{formatMoney(s.windowSales)}</td><td className="num">{percent(s.share, 2)}</td>
              <td>{planSource[s.planSource]}</td>
              <td className="num"><input className="plan-input" inputMode="decimal" aria-label={`Свой план: ${s.name}`} placeholder={formatMoney(s.computedPlan)}
                value={draft[s.key] ?? (overrides[s.key] !== undefined ? String(overrides[s.key]) : "")}
                onChange={(event) => setDraft((d) => ({ ...d, [s.key]: event.target.value }))}
                onKeyDown={(event) => { if (event.key === "Enter") applyOverrides(); }} /></td>
              {s.periods.map((p) => <td className="num" key={p.period}>{formatMoney(p.plan)}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
        <div className="plan-actions">
          <button type="button" onClick={applyOverrides}>Пересчитать со своими планами</button>
          {Object.keys(overrides).length ? <button type="button" onClick={() => { setOverrides({}); setDraft({}); }}>Сбросить свои планы</button> : null}
        </div>
        {store ? <><h2>{store.name}</h2><StoreDetail store={store} daysInMonth={report.daysInMonth} factThrough={report.factThrough} purchasePeriod={report.purchasePeriod} /></> : null}
        <LflTables years={report.lfl} />
        {details === "loading" ? <p className="context-note" role="status">Считаем чеки и закуп…</p> : null}
        {details === "error" ? <div className="empty-state" role="alert">Не удалось посчитать чеки и закуп. План выше рассчитан полностью.</div> : null}
        {report.checks ? <ChecksTables years={report.checks} /> : null}
      </> : null}
    </section>
  );
}
