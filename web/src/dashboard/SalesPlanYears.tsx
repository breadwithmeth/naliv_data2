// Yearly tables of the plan workbook: sales with LFL, and receipts with the average receipt.
import { Fragment, useState, type ReactNode } from "react";
import type { SalesPlanChecksRow, SalesPlanChecksYear, SalesPlanLflYear } from "../api";
import { formatNumber } from "../format";

const monthNames = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const whole = (value: number | null | undefined) => value ? formatNumber(Math.round(value)) : "";
/** The workbook shows shares and changes in hundredths, without a percent sign. */
export const hundredths = (ratio: number | null | undefined) => ratio === null || ratio === undefined ? "" : (ratio * 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const change = (values: readonly (number | null)[], i: number) => i && values[i] && values[i - 1] ? values[i]! / values[i - 1]! - 1 : null;

function YearTable({ title, year, months, pair, totals, children }: { title: string; year: number; months: string[]; pair: [string, string]; totals: [string, string]; children: ReactNode }) {
  return (
    <div className="sheet-wrap">
      <table className="sheet" aria-label={`${title} ${year}`}>
        <thead>
          <tr><th>{title}</th>{months.map((m) => <th key={m} colSpan={2}>{monthNames[Number(m.slice(5)) - 1]}.{m.slice(2, 4)}</th>)}<th rowSpan={2}>{totals[0]}</th><th rowSpan={2}>{totals[1]}</th></tr>
          <tr><th>магазин</th>{months.map((m) => <Fragment key={m}><th>{pair[0]}</th><th>{pair[1]}</th></Fragment>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Pairs({ months, cells, outside }: { months: string[]; cells: (i: number) => [string, string]; outside?: (i: number) => boolean }) {
  return <>{months.map((m, i) => { const [a, b] = cells(i); const name = outside?.(i) ? "outside-lfl" : undefined; return <Fragment key={m}><td className={name ?? "sheet-qty"}>{a}</td><td className={name}>{b}</td></Fragment>; })}</>;
}

export function SalesSheet({ years, title = "Продажи" }: { years: SalesPlanLflYear[]; title?: string }) {
  return <>{years.map((year) => {
    const { months, units } = year;
    return <Fragment key={year.year}>
      <YearTable title={title} year={year.year} months={months} pair={["шт", "тг"]} totals={["итого", "доля магазина"]}>
        {year.stores.map((s) => <tr key={s.key}><th scope="row">{s.name}</th>
          <Pairs months={months} cells={(i) => [whole(s.units?.[i]), whole(s.months[i])]} outside={(i) => s.months[i]! > 0 && !s.comparable[i]} />
          <td>{whole(s.total)}</td><td>{hundredths(s.share)}</td></tr>)}
        <tr className="sheet-total"><th scope="row">Итого</th><Pairs months={months} cells={(i) => [whole(units?.totals[i]), whole(year.totals[i])]} /><td>{whole(year.total)}</td><td title="Вся сеть к тем же месяцам прошлого года, %">{hundredths(year.totalGrowth)}</td></tr>
        <tr className="sheet-total"><th scope="row">LFL итого</th><Pairs months={months} cells={(i) => [whole(units?.lfl[i]), whole(year.lfl[i])]} /><td>{whole(year.lflTotal)}</td><td title="LFL к прошлому году, %">{hundredths(year.lflGrowth)}</td></tr>
        <tr><th scope="row">кэф</th><Pairs months={months} cells={(i) => [hundredths(units ? change(units.lfl, i) : null), hundredths(year.change[i])]} /><td /><td /></tr>
        {year.yearChange.some((v) => v !== null) ? <tr><th scope="row">LFL к {year.year - 1}, %</th><Pairs months={months} cells={(i) => ["", hundredths(year.yearChange[i])]} /><td /><td /></tr> : null}
        <tr><th scope="row">доля месяца</th><Pairs months={months} cells={(i) => ["", hundredths(year.total > 0 ? year.totals[i]! / year.total : null)]} /><td /><td /></tr>
      </YearTable>
      {year.comparableGrowth !== null ? <p className="context-note">При одинаковом составе магазинов LFL к {year.year - 1}: <strong>{hundredths(year.comparableGrowth)}%</strong>. Серым курсивом отмечены месяцы, в которых магазин не входит в LFL.</p> : null}
    </Fragment>;
  })}</>;
}

export function ChecksSheet({ years }: { years: SalesPlanChecksYear[] }) {
  const [mode, setMode] = useState<"actual" | "workbook">("actual");
  return <>
    <div className="plan-depth" role="group" aria-label="Способ подсчёта чеков">
      <button type="button" className={mode === "actual" ? "active" : ""} aria-pressed={mode === "actual"} onClick={() => setMode("actual")}>Все чеки</button>
      <button type="button" className={mode === "workbook" ? "active" : ""} aria-pressed={mode === "workbook"} onClick={() => setMode("workbook")}>Считать как в таблице</button>
    </div>
    <p className="context-note">{mode === "actual" ? "Каждый проведённый чек продажи, возвраты не входят." : "Число разных сумм чеков за месяц: чеки на одинаковую сумму считаются одним, поэтому их меньше, а средний чек выше настоящего."}</p>
    {years.map((year) => {
      const view = year[mode], months = year.months;
      const line = (key: string, name: string, row: SalesPlanChecksRow, total = false) => <tr key={key} className={total ? "sheet-total" : undefined}><th scope="row">{name}</th>
        <Pairs months={months} cells={(i) => [whole(row.counts[i]), whole(row.averages[i])]} /><td>{whole(row.count)}</td><td>{whole(row.average)}</td></tr>;
      return <Fragment key={year.year}>
        <YearTable title="Чеки" year={year.year} months={months} pair={["шт", "средний чек"]} totals={["итого шт", "Средний чек за год"]}>
          {view.stores.map((s) => line(s.key, s.name, s))}
          {line("total", "Итого", view.total, true)}{line("lfl", "LFL итого", view.lfl, true)}
          <tr><th scope="row">кэф</th><Pairs months={months} cells={(i) => [hundredths(change(view.total.counts, i)), hundredths(change(view.total.averages, i))]} /><td /><td /></tr>
          {view.monthlyGrowth ? <tr><th scope="row">LFL к {year.year - 1}, %</th><Pairs months={months} cells={(i) => [hundredths(view.monthlyGrowth!.counts[i]), hundredths(view.monthlyGrowth!.averages[i])]} /><td>{hundredths(view.countGrowth)}</td><td>{hundredths(view.averageGrowth)}</td></tr> : null}
        </YearTable>
        {view.countGrowth !== null ? <p className="context-note">LFL к {year.year - 1}: чеки <strong>{hundredths(view.countGrowth)}%</strong>, средний чек <strong>{hundredths(view.averageGrowth)}%</strong>.</p> : null}
      </Fragment>;
    })}
  </>;
}
