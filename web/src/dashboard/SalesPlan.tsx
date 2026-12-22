import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { api } from "../api";
import { DaysSheet, GroupsSheet, PurchaseSheet } from "./SalesPlanStoreSheets";
import { ChecksSheet, hundredths, SalesSheet } from "./SalesPlanYears";
import type { SalesPlanReport } from "../api";
import { formatDecimal, formatNumber } from "../format";
import { FullScreenState } from "./FullScreenState";
import type { LoadState } from "./types";

const percent = (value: number, digits = 1) => `${formatDecimal(value * 100, digits)}%`;
const planSource = { computed: "расчёт", recent: "новый магазин", pace: "новый, предварительно", manual: "вручную", none: "нет базы" } as const;
const money = (value: number) => formatNumber(Math.round(value));
const signed = (value: number) => `${value > 0 ? "+" : ""}${percent(value)}`;
const dayMonth = (date: string) => date.split("-").reverse().join(".");

/** Tabs are named after the sheets of the "Расчет плана продаж" workbook. */
const tabs = [["plan", "План"], ["sales", "Продажи"], ["checks", "Чеки"], ["days", "По дням"], ["groups", "Доли по группам"], ["purchase", "Закуп"]] as const;
type Tab = (typeof tabs)[number][0];

/** Completion of a plan: 100% and above is on target. */
function Completion({ actual, plan }: { actual: number; plan: number }) {
  if (!(plan > 0)) return <>—</>;
  const ratio = actual / plan;
  return <span className={ratio >= 1 ? "plan-met" : "plan-missed"}>{percent(ratio)}</span>;
}

/** Fact, deviation from plan and completion cells; dashes for periods that have not started. */
function FactCells({ actual, plan }: { actual: number | null; plan: number }) {
  if (actual === null) return <><td /><td /><td /></>;
  return <>
    <td>{money(actual)}</td><td>{money(actual - plan)}</td>
    <td><Completion actual={actual} plan={plan} /></td>
  </>;
}

const factHeads = <><th>факт</th><th>отклонение</th><th>выполнение</th></>;

function nextMonth(): string {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function SalesPlan() {
  const [growth, setGrowth] = useState(0.2);
  const [growthText, setGrowthText] = useState("20");
  const [month, setMonth] = useState(nextMonth);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [state, setState] = useState<LoadState<SalesPlanReport>>({ status: "idle" });
  const [details, setDetails] = useState<"idle" | "loading" | "error">("idle");
  const [tab, setTab] = useState<Tab>("plan");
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
  const perStore = tab === "days" || tab === "groups" || tab === "purchase";
  const waiting = details === "error"
    ? <div className="empty-state" role="alert">Не удалось загрузить чеки, штуки и закуп. План рассчитан полностью.</div>
    : <p className="context-note" role="status">Считаем чеки, штуки и закуп…</p>;
  return (
    <section className="plan-page" aria-label="План продаж">
      <div className="plan-controls">
        <label>Месяц плана <input type="month" value={month} onChange={(event) => { if (event.target.value) { setMonth(event.target.value); setOverrides({}); setDraft({}); } }} /></label>
        <label>Рост сети, % <input className="plan-input" inputMode="decimal" value={growthText} onChange={(event) => setGrowthText(event.target.value)}
          onBlur={applyGrowth} onKeyDown={(event) => { if (event.key === "Enter") applyGrowth(); }} /></label>
        <button type="button" onClick={downloadExcel} disabled={download.status === "loading" || !report}><Download size={16} />{download.status === "loading" ? "Готовим файл…" : "Скачать Excel"}</button>
        {state.status === "loading" && report ? <span className="context-note" role="status">Пересчитываем…</span> : null}
      </div>
      {download.status === "error" ? <div className="empty-state" role="alert">{download.error}</div> : null}
      {state.status === "loading" && !report ? <FullScreenState title="Считаем план" compact /> : null}
      {state.status === "error" ? <div className="empty-state" role="alert">{state.error}</div> : null}
      {report ? <>
        <div className="sheet-tabs" role="tablist" aria-label="Листы">
          {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{label}</button>)}
        </div>
        {perStore ? <label className="plan-store">Магазин <select value={selected ?? ""} onChange={(event) => setSelected(event.target.value)}>{report.stores.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}</select></label> : null}
        {tab === "plan" ? <PlanSheet report={report} selected={selected} draft={draft} overrides={overrides}
          onOpen={(key) => { setSelected(key); setTab("days"); }} onDraft={(key, text) => setDraft((d) => ({ ...d, [key]: text }))}
          onApply={applyOverrides} onReset={() => { setOverrides({}); setDraft({}); }} /> : null}
        {tab === "sales" ? <>{report.lfl.some((y) => !y.units) ? waiting : null}<SalesSheet years={report.lfl} /></> : null}
        {tab === "checks" ? report.checks ? <ChecksSheet years={report.checks} /> : waiting : null}
        {store && tab === "days" ? <DaysSheet store={store} report={report} /> : null}
        {store && tab === "groups" ? <GroupsSheet key={store.key} store={store} report={report} /> : null}
        {store && tab === "purchase" ? store.purchase ? <PurchaseSheet key={store.key} store={store} purchase={store.purchase} period={report.purchasePeriod} /> : waiting : null}
      </> : null}
    </section>
  );
}

function PlanSheet({ report, selected, draft, overrides, onOpen, onDraft, onApply, onReset }: {
  report: SalesPlanReport; selected: string | null; draft: Record<string, string>; overrides: Record<string, number>;
  onOpen: (key: string) => void; onDraft: (key: string, text: string) => void; onApply: () => void; onReset: () => void;
}) {
  const { network: net, factThrough } = report;
  const total = (pick: (s: SalesPlanReport["stores"][number]) => number) => money(report.stores.reduce((a, s) => a + pick(s), 0));
  const noted = report.stores.filter((s) => s.notes.length);
  return <>
    <div className="sheet-wrap">
      <table className="sheet" aria-label="План сети">
        <thead><tr><th>План на {report.month}</th><th>итого {net.windowMonths[0]} – {net.windowMonths.at(-1)}</th><th>рост</th><th>итого с ростом</th><th>доля месяца</th><th>план сети</th></tr></thead>
        <tbody><tr><th scope="row">Вся сеть</th><td>{money(net.windowSales)}</td><td>{formatDecimal(1 + net.growth, 2)}</td><td>{money(net.grownSales)}</td><td title={`Точно ${percent(net.monthShareExact, 2)}`}>{percent(net.monthShare, 0)}</td><td><strong>{money(net.target)}</strong></td></tr></tbody>
      </table>
    </div>
    {report.stores.some((s) => s.planSource === "recent" || s.planSource === "pace") ? <p className="context-note">
      Недавно открытые магазины считаются отдельно: продажи прошлого месяца{report.newStoreCoefficient ? ` и средний прирост LFL ${report.newStoreCoefficient.year} года (${signed(report.newStoreCoefficient.value)})` : ""}, поэтому сумма отличается от плана сети. Любой план можно ввести вручную.
    </p> : null}
    <div className="sheet-wrap">
      <table className="sheet" aria-label="План по магазинам">
        <thead><tr>
          <th>магазин</th><th>продажи {report.baseMonths[0]}</th><th>итого за период</th><th>доля магазина</th><th>план</th><th>свой план</th><th>как получен</th>
          <th>с 1 по 10</th><th>с 11 по 20</th><th>с 21 по {report.daysInMonth}</th>{factThrough ? <><th>план по {dayMonth(factThrough)}</th>{factHeads}</> : null}
        </tr></thead>
        <tbody>
          {report.stores.map((s) => <tr key={s.key} className={s.key === selected ? "sheet-selected" : undefined}>
            <th scope="row"><button type="button" className="link-button" onClick={() => onOpen(s.key)}>{s.name}</button></th>
            <td>{money(s.baseSales)}</td><td>{money(s.windowSales)}</td><td>{hundredths(s.share)}</td><td><strong>{money(s.plan)}</strong></td>
            <td><input className="plan-input" inputMode="decimal" aria-label={`Свой план: ${s.name}`} placeholder={money(s.computedPlan)}
              value={draft[s.key] ?? (overrides[s.key] !== undefined ? String(overrides[s.key]) : "")}
              onChange={(event) => onDraft(s.key, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") onApply(); }} /></td>
            <td className="sheet-text">{planSource[s.planSource]}</td>
            {s.periods.map((p) => <td key={p.period}>{money(p.plan)}</td>)}
            {factThrough ? <><td>{s.fact ? money(s.fact.planToDate) : ""}</td><FactCells actual={s.fact?.actual ?? null} plan={s.fact?.planToDate ?? 0} /></> : null}
          </tr>)}
          <tr className="sheet-total"><th scope="row">Итого</th><td>{total((s) => s.baseSales)}</td><td>{total((s) => s.windowSales)}</td><td /><td>{money(net.plan)}</td><td /><td />
            {[0, 1, 2].map((p) => <td key={p}>{total((s) => s.periods[p]!.plan)}</td>)}
            {factThrough ? <><td>{net.fact ? money(net.fact.planToDate) : ""}</td><FactCells actual={net.fact?.actual ?? null} plan={net.fact?.planToDate ?? 0} /></> : null}</tr>
        </tbody>
      </table>
    </div>
    <div className="plan-actions">
      <button type="button" onClick={onApply}>Пересчитать со своими планами</button>
      {Object.keys(overrides).length ? <button type="button" onClick={onReset}>Сбросить свои планы</button> : null}
    </div>
    {noted.length ? <div className="context-note"><strong>Примечания</strong><ul className="plan-notes">{noted.map((s) => <li key={s.key}>{s.name}: {s.notes.join(" ")}</li>)}</ul></div> : null}
  </>;
}
