// Plan of receipts and plan of call center orders: network line and stores.
import { useState } from "react";
import type { SalesPlanDerived, SalesPlanReport } from "../api";
import { formatDecimal, formatNumber } from "../format";
import { hundredths } from "./SalesPlanYears";

const whole = (value: number | null | undefined) => value ? formatNumber(Math.round(value)) : "";
const percent = (value: number | null) => value === null ? "" : `${value > 0 ? "+" : ""}${formatDecimal(value * 100, 2)}%`;

/** `onGrowth(undefined)` returns to the growth computed from last year. */
export function DerivedPlanSheet({ report, plan, kind, onGrowth }: { report: SalesPlanReport; plan: SalesPlanDerived; kind: "checks" | "orders"; onGrowth?: (growth: number | undefined) => void }) {
  const shown = String(Math.round(plan.growth * 10_000) / 100).replace(".", ",");
  const [text, setText] = useState(shown);
  const months = report.network.windowMonths, checks = kind === "checks", through = report.factThrough;
  const salesPlan = new Map(report.stores.map((s) => [s.key, s.plan]));
  const sum = (pick: (s: SalesPlanDerived["stores"][number]) => number | null) => plan.stores.reduce((a, s) => a + (pick(s) ?? 0), 0);
  const planned = plan.stores.filter((s) => s.plan);
  const fact = (toDate: number | null, actual: number | null) => through ? <><td>{whole(toDate)}</td><td>{whole(actual)}</td><td>{toDate ? <span className={(actual ?? 0) >= toDate ? "plan-met" : "plan-missed"}>{formatDecimal((actual ?? 0) / toDate * 100, 1)}%</span> : ""}</td></> : null;
  function apply() {
    const value = Number(text.replace(",", "."));
    if (text.trim() === "") onGrowth?.(undefined);
    else if (text !== shown && Number.isFinite(value) && value >= -90 && value <= 500) onGrowth?.(value / 100);
    else setText(shown);
  }
  return <>
    {checks ? <>
      <div className="plan-controls"><label>Прирост чеков, % <input className="plan-input" inputMode="decimal" value={text} onChange={(event) => setText(event.target.value)} onBlur={apply} onKeyDown={(event) => { if (event.key === "Enter") apply(); }} /></label>
        <button type="button" onClick={() => onGrowth?.(undefined)}>Как к прошлому году</button></div>
      <p className="context-note">Прирост чеков берётся из изменения магазинов LFL к прошлому году ({percent(plan.yearGrowth)}), его можно поменять. Дальше расчёт как у плана продаж. Для новых магазинов: их план продаж, делённый на средний чек последних месяцев.</p>
    </> : null}
    <div className="sheet-wrap"><table className="sheet" aria-label={checks ? "План чеков LFL" : "План заказов LFL"}>
      <thead><tr><th>{checks ? "План чеков, шт" : "План заказов, тг"} на {report.month}</th><th>LFL {months[0]} – {months.at(-1)}</th><th>прирост</th><th>итого с приростом</th><th>доля месяца</th><th>план</th><th>LFL к прошлому году</th></tr></thead>
      <tbody><tr><th scope="row">Магазины LFL</th><td>{whole(plan.windowSum)}</td><td>{percent(plan.growth)}</td><td>{whole(plan.windowSum * (1 + plan.growth))}</td><td>{formatDecimal(plan.monthShare * 100, 0)}%</td><td><strong>{whole(plan.target)}</strong></td><td>{percent(plan.yearGrowth)}</td></tr></tbody>
    </table></div>
    <div className="sheet-wrap"><table className="sheet" aria-label={checks ? "План чеков по магазинам" : "План заказов по магазинам"}>
      <thead><tr><th>магазин</th><th>{report.baseMonths[0]}</th><th>итого за период</th><th>прирост к прошлому году</th><th>доля магазина</th><th>план</th>{checks ? <th>средний чек по плану</th> : null}{through ? <><th>план по {through.split("-").reverse().join(".")}</th><th>факт</th><th>выполнение</th></> : null}</tr></thead>
      <tbody>
        {plan.stores.map((s) => <tr key={s.key}><th scope="row">{s.name}</th><td>{whole(s.base)}</td><td>{whole(s.window)}</td><td>{percent(s.yearGrowth)}</td><td>{s.isNew ? "" : hundredths(s.share)}</td><td><strong>{whole(s.plan)}</strong></td>
          {checks ? <td>{s.plan ? whole((salesPlan.get(s.key) ?? 0) / s.plan) : ""}</td> : null}{fact(s.planToDate, s.actual)}</tr>)}
        <tr className="sheet-total"><th scope="row">Итого</th><td>{whole(sum((s) => s.base))}</td><td>{whole(sum((s) => s.window))}</td><td /><td /><td>{whole(plan.plan)}</td>
          {checks ? <td>{plan.plan > 0 ? whole(planned.reduce((a, s) => a + (salesPlan.get(s.key) ?? 0), 0) / plan.plan) : ""}</td> : null}{fact(sum((s) => s.planToDate), sum((s) => s.actual))}</tr>
      </tbody>
    </table></div>
  </>;
}
