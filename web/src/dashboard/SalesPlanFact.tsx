// Plan against fact of the planned month: by store and by day.
import type { SalesPlanReport } from "../api";
import { formatDecimal, formatNumber } from "../format";
import { SplitFactSheet, type SalesPart } from "./SalesPlanSplit";

const money = (value: number) => formatNumber(Math.round(value));
const dayMonth = (date: string) => date.split("-").reverse().join(".");

/** Fact, deviation from plan and completion: 100% and above is on target. */
export function FactCells({ plan, actual }: { plan: number; actual: number }) {
  return <>
    <td>{money(actual)}</td><td>{money(actual - plan)}</td>
    <td>{plan > 0 ? <span className={actual >= plan ? "plan-met" : "plan-missed"}>{formatDecimal(actual / plan * 100, 1)}%</span> : "—"}</td>
  </>;
}

type SheetProps = { report: SalesPlanReport; currentMonth: string; onMonth: (month: string) => void };

export function PlanFactSheet({ report, currentMonth, onMonth, part }: SheetProps & { part: SalesPart }) {
  if (!report.factThrough || !report.network.fact) return <div className="plan-actions">
    <p className="context-note">За {report.month} ещё нет продаж: сравнивать план не с чем.</p>
    {report.month > currentMonth ? <button type="button" onClick={() => onMonth(currentMonth)}>Показать {currentMonth}</button> : null}
  </div>;
  return report.split && part !== "all" ? <SplitFactSheet report={report} split={report.split} part={part} /> : <StoreFactSheet report={report} factThrough={report.factThrough} fact={report.network.fact} />;
}

function StoreFactSheet({ report, factThrough, fact }: { report: SalesPlanReport; factThrough: string; fact: NonNullable<SalesPlanReport["network"]["fact"]> }) {
  const { network } = report;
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
          <tr className="sheet-total"><th scope="row">Итого</th><td>{money(network.plan)}</td><td>{money(fact.planToDate)}</td>
            <FactCells plan={fact.planToDate} actual={fact.actual} /><td>{network.plan > 0 ? `${formatDecimal(fact.actual / network.plan * 100, 1)}%` : "—"}</td></tr>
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
