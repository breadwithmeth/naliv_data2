// Separate plan, plan against fact and day schedule of the stores ("точки") and of the call center.
import { Fragment } from "react";
import type { SalesPlanReport, SalesPlanSplitPart } from "../api";
import { formatDecimal, formatNumber } from "../format";
import { FactCells } from "./SalesPlanFact";

export type SalesPart = "all" | "points" | "calls";
type Split = NonNullable<SalesPlanReport["split"]>;
type PartProps = { report: SalesPlanReport; split: Split; part: "points" | "calls" };

const money = (value: number) => formatNumber(Math.round(value));
const dayMonth = (date: string) => date.split("-").reverse().join(".");
const names = { points: "Точки", calls: "Колл-центр" } as const;
const weekday = new Intl.DateTimeFormat("ru-RU", { weekday: "short", timeZone: "UTC" });
const totalOf = ({ split, part }: Pick<PartProps, "split" | "part">, pick: (p: SalesPlanSplitPart) => number | null) => split.stores.reduce((a, s) => a + (pick(s[part]) ?? 0), 0);

export function PartSwitch({ value, onChange }: { value: SalesPart; onChange: (part: SalesPart) => void }) {
  return <div className="plan-depth" role="group" aria-label="Состав продаж">
    {([["all", "Все продажи"], ["points", "Точки"], ["calls", "Колл-центр"]] as const).map(([key, text]) => <button key={key} type="button" className={value === key ? "active" : ""} aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>)}
  </div>;
}

export function SplitPlanSheet({ report, split, part }: PartProps) {
  const total = (pick: (p: SalesPlanSplitPart) => number | null) => totalOf({ split, part }, pick);
  const base = split.stores.some((s) => s[part].base !== null), all = split.stores.reduce((a, s) => a + s.plan, 0);
  const share = (value: number, of: number) => of > 0 ? `${formatDecimal(value / of * 100, 1)}%` : "";
  const unknown = split.stores.filter((s) => s.plan > 0 && !s.calls.plan);
  return <>
    <p className="context-note">{part === "calls"
      ? "План колл-центра считается от оплаченных заказов покупателей по той же формуле, что и план магазинов. Расчёт — на вкладке «Колл-центр»."
      : "План точек — план магазина без плана колл-центра. Вместе они дают план магазина."}{unknown.length ? ` Нет плана колл-центра, весь план отнесён к точкам: ${unknown.map((s) => s.name).join("; ")}.` : ""}</p>
    <div className="sheet-wrap"><table className="sheet" aria-label={`План: ${names[part]}`}>
      <thead><tr><th>{names[part]}: план на {report.month}</th>{base ? <th>продажи {report.baseMonths[0]}</th> : null}<th>план</th><th>доля в плане магазина</th><th>с 1 по 10</th><th>с 11 по 20</th><th>с 21 по {report.daysInMonth}</th></tr></thead>
      <tbody>
        {split.stores.map((s) => { const p = s[part]; return <tr key={s.key}><th scope="row">{s.name}</th>{base ? <td>{money(p.base ?? 0)}</td> : null}<td><strong>{money(p.plan)}</strong></td><td>{share(p.plan, s.plan)}</td>{p.periods.map((v, i) => <td key={i}>{money(v)}</td>)}</tr>; })}
        <tr className="sheet-total"><th scope="row">Итого</th>{base ? <td>{money(total((p) => p.base))}</td> : null}<td>{money(total((p) => p.plan))}</td><td>{share(total((p) => p.plan), all)}</td>{[0, 1, 2].map((i) => <td key={i}>{money(total((p) => p.periods[i]!))}</td>)}</tr>
      </tbody>
    </table></div>
  </>;
}

/** The plan of a month without sales is on the "План" tab. */
export function SplitFactSheet({ report, split, part }: PartProps) {
  const through = dayMonth(report.factThrough!);
  const total = (pick: (p: SalesPlanSplitPart) => number | null) => totalOf({ split, part }, pick);
  const heads = <><th>факт</th><th>отклонение</th><th>выполнение</th></>;
  const row = (name: string, plan: number, toDate: number, actual: number) => <><th scope="row">{name}</th><td>{money(plan)}</td><td>{money(toDate)}</td><FactCells plan={toDate} actual={actual} /><td>{plan > 0 ? `${formatDecimal(actual / plan * 100, 1)}%` : "—"}</td></>;
  return <>
    <p className="context-note">{part === "calls" ? "Факт колл-центра — чеки, пробитые по заказам покупателей." : "Факт точек — продажи магазина без чеков по заказам покупателей."} Факт по {through} сравнивается с планом на те же дни.</p>
    <div className="sheet-wrap"><table className="sheet" aria-label={`План и факт по магазинам: ${names[part]}`}>
      <thead><tr><th>{names[part]}</th><th>план на месяц</th><th>план по {through}</th>{heads}<th>выполнено от месяца</th></tr></thead>
      <tbody>
        {split.stores.map((s) => <tr key={s.key}>{row(s.name, s[part].plan, s[part].planToDate ?? 0, s[part].actual ?? 0)}</tr>)}
        <tr className="sheet-total">{row("Итого", total((p) => p.plan), total((p) => p.planToDate), total((p) => p.actual))}</tr>
      </tbody>
    </table></div>
    <div className="sheet-wrap"><table className="sheet" aria-label={`План и факт по дням: ${names[part]}`}>
      <thead><tr><th>{names[part]}: все магазины по дням</th><th>план</th>{heads}</tr></thead>
      <tbody>{split.dates.map((date, i) => split.stores[0]![part].days[i]!.actual === null ? null : <tr key={date}><th scope="row">{dayMonth(date)}</th><td>{money(total((p) => p.days[i]!.plan))}</td><FactCells plan={total((p) => p.days[i]!.plan)} actual={total((p) => p.days[i]!.actual)} /></tr>)}</tbody>
    </table></div>
  </>;
}

/** A row per store and a column per day, an orange total after each ten-day period. */
export function SplitDaysSheet({ report, split, part }: PartProps) {
  const last = report.daysInMonth, closes = (day: number) => day === 10 || day === 20 || day === last;
  const table = (title: string, pick: (p: SalesPlanSplitPart, i: number) => number | null) => {
    const line = (key: string, name: string, cell: (i: number) => number | null, className?: string) => {
      const sum = (from: number, to: number) => { let value = 0; for (let i = from; i < to; i++) value += cell(i) ?? 0; return value; };
      return <tr key={key} className={className}><th scope="row">{name}</th>{split.dates.map((date, i) => { const value = cell(i), day = i + 1; return <Fragment key={date}><td>{value === null ? "" : money(value)}</td>{closes(day) ? <td className="sheet-period">{money(sum(day === 10 ? 0 : day === 20 ? 10 : 20, day))}</td> : null}</Fragment>; })}<td>{money(sum(0, last))}</td></tr>;
    };
    return <div className="sheet-wrap"><table className="sheet" aria-label={title}>
      <thead><tr><th>{title}</th>{split.dates.map((date, i) => <Fragment key={date}><th>{dayMonth(date).slice(0, 5)} ({weekday.format(new Date(`${date}T00:00:00Z`))})</th>{closes(i + 1) ? <th className="sheet-period">с {i < 10 ? 1 : i < 20 ? 11 : 21} по {i + 1}</th> : null}</Fragment>)}<th>итого</th></tr></thead>
      <tbody>
        {split.stores.map((s) => line(s.key, s.name, (i) => pick(s[part], i)))}
        {line("total", "Итого", (i) => split.stores[0] && pick(split.stores[0][part], i) !== null ? totalOf({ split, part }, (p) => pick(p, i)) : null, "sheet-total")}
      </tbody>
    </table></div>;
  };
  return <>
    <p className="context-note">{split.shareMonths.length ? `Доли десятидневок колл-центра взяты из его заказов за ${split.shareMonths.join(", ")}` : "Заказов за тот же месяц прошлых лет нет, доли десятидневок колл-центра взяты по магазину"}; внутри десятидневки дни распределены как у магазина. План точек на день — план магазина без плана колл-центра.</p>
    {table(`${names[part]}: план на ${report.month}`, (p, i) => p.days[i]!.plan)}
    {report.factThrough ? table(`${names[part]}: факт по ${dayMonth(report.factThrough)}`, (p, i) => p.days[i]!.actual) : null}
  </>;
}
