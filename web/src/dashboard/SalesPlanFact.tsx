// Plan against fact of the planned month: by store and by day.
import { useState } from "react";
import type { SalesPlanReport } from "../api";
import { formatDecimal, formatNumber } from "../format";

const money = (value: number) => formatNumber(Math.round(value));
const dayMonth = (date: string) => date.split("-").reverse().join(".");

/** Fact, deviation from plan and completion: 100% and above is on target. */
function FactCells({ plan, actual }: { plan: number; actual: number }) {
  return <>
    <td>{money(actual)}</td><td>{money(actual - plan)}</td>
    <td>{plan > 0 ? <span className={actual >= plan ? "plan-met" : "plan-missed"}>{formatDecimal(actual / plan * 100, 1)}%</span> : "—"}</td>
  </>;
}

type SheetProps = { report: SalesPlanReport; currentMonth: string; onMonth: (month: string) => void };

export function PlanFactSheet(props: SheetProps) {
  const [mode, setMode] = useState<"all" | "hall">("all");
  if (!props.report.hall) return <StoreFactSheet {...props} />;
  return <>
    <div className="plan-depth" role="group" aria-label="Состав продаж">
      {([["all", "Все продажи"], ["hall", "Без колл-центра"]] as const).map(([key, text]) => <button key={key} type="button" className={mode === key ? "active" : ""} aria-pressed={mode === key} onClick={() => setMode(key)}>{text}</button>)}
    </div>
    {mode === "hall" ? <HallFactSheet {...props} hall={props.report.hall} /> : <StoreFactSheet {...props} />}
  </>;
}

/** The plan is shown for a month without sales too: it is not on the "План" tab. */
function HallFactSheet({ report, hall, currentMonth, onMonth }: SheetProps & { hall: NonNullable<SalesPlanReport["hall"]> }) {
  const through = report.factThrough, days = hall.days.filter((d) => d.actual !== null);
  const sum = (pick: (s: (typeof hall.stores)[number]) => number | null) => hall.stores.reduce((a, s) => a + (pick(s) ?? 0), 0);
  const heads = <><th>факт без колл-центра</th><th>отклонение</th><th>выполнение</th></>;
  return <>
    <p className="context-note">Из плана и факта магазина вычтены заказы колл-центра: чеки, пробитые по заказам покупателей.{through ? ` Факт по ${dayMonth(through)} сравнивается с планом на те же дни.` : ` За ${report.month} ещё нет продаж, показан только план.`}</p>
    {!through && report.month > currentMonth ? <div className="plan-actions"><button type="button" onClick={() => onMonth(currentMonth)}>Показать {currentMonth}</button></div> : null}
    <div className="sheet-wrap">
      <table className="sheet" aria-label="План и факт без колл-центра по магазинам">
        <thead><tr><th>магазин</th><th>план магазина</th><th>из него колл-центр</th><th>план без колл-центра</th>{through ? <><th>план по {dayMonth(through)}</th>{heads}<th>колл-центр, факт</th></> : null}</tr></thead>
        <tbody>
          {hall.stores.map((s) => <tr key={s.key}><th scope="row">{s.name}</th><td>{money(s.plan)}</td><td>{money(s.callPlan)}</td><td><strong>{money(s.hallPlan)}</strong></td>
            {through ? <><td>{money(s.planToDate ?? 0)}</td><FactCells plan={s.planToDate ?? 0} actual={s.actual ?? 0} /><td>{money(s.callActual ?? 0)}</td></> : null}</tr>)}
          <tr className="sheet-total"><th scope="row">Итого</th><td>{money(sum((s) => s.plan))}</td><td>{money(sum((s) => s.callPlan))}</td><td>{money(sum((s) => s.hallPlan))}</td>
            {through ? <><td>{money(sum((s) => s.planToDate))}</td><FactCells plan={sum((s) => s.planToDate)} actual={sum((s) => s.actual)} /><td>{money(sum((s) => s.callActual))}</td></> : null}</tr>
        </tbody>
      </table>
    </div>
    {days.length ? <div className="sheet-wrap">
      <table className="sheet" aria-label="План и факт без колл-центра по дням">
        <thead><tr><th>вся сеть по дням</th><th>план</th>{heads}</tr></thead>
        <tbody>{days.map((d) => <tr key={d.date}><th scope="row">{dayMonth(d.date)}</th><td>{money(d.plan)}</td><FactCells plan={d.plan} actual={d.actual!} /></tr>)}</tbody>
      </table>
    </div> : null}
  </>;
}

function StoreFactSheet({ report, currentMonth, onMonth }: SheetProps) {
  const { factThrough, network } = report;
  if (!factThrough || !network.fact) return <div className="plan-actions">
    <p className="context-note">За {report.month} ещё нет продаж: сравнивать план не с чем.</p>
    {report.month > currentMonth ? <button type="button" onClick={() => onMonth(currentMonth)}>Показать {currentMonth}</button> : null}
  </div>;
  const days = report.totalsByDay.filter((d) => d.actual !== null);
  const missing = report.stores.filter((s) => s.planSource === "none");
  const heads = <><th>факт</th><th>отклонение</th><th>выполнение</th></>;
  return <>
    <p className="context-note">Факт по {dayMonth(factThrough)} сравнивается с планом на те же дни.{missing.length ? ` Без плана: ${missing.map((s) => s.name).join("; ")}. Введите его на вкладке «План».` : ""}</p>
    <div className="sheet-wrap">
      <table className="sheet" aria-label="План и факт по магазинам">
        <thead><tr><th>магазин</th><th>план на месяц</th><th>план по {dayMonth(factThrough)}</th>{heads}<th>выполнено от месяца</th></tr></thead>
        <tbody>
          {report.stores.map((s) => <tr key={s.key}><th scope="row">{s.name}</th><td>{money(s.plan)}</td><td>{money(s.fact?.planToDate ?? 0)}</td>
            <FactCells plan={s.fact?.planToDate ?? 0} actual={s.fact?.actual ?? 0} /><td>{s.plan > 0 ? `${formatDecimal((s.fact?.actual ?? 0) / s.plan * 100, 1)}%` : "—"}</td></tr>)}
          <tr className="sheet-total"><th scope="row">Итого</th><td>{money(network.plan)}</td><td>{money(network.fact.planToDate)}</td>
            <FactCells plan={network.fact.planToDate} actual={network.fact.actual} /><td>{network.plan > 0 ? `${formatDecimal(network.fact.actual / network.plan * 100, 1)}%` : "—"}</td></tr>
        </tbody>
      </table>
    </div>
    <div className="sheet-wrap">
      <table className="sheet" aria-label="План и факт сети по дням">
        <thead><tr><th>вся сеть по дням</th><th>план</th>{heads}</tr></thead>
        <tbody>{days.map((d) => <tr key={d.date}><th scope="row">{dayMonth(d.date)}</th><td>{money(d.plan)}</td><FactCells plan={d.plan} actual={d.actual!} /></tr>)}</tbody>
      </table>
    </div>
  </>;
}
