// Sheets of one store in the layout of the plan workbook: by day, by group, purchase.
import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { SalesPlanPurchase, SalesPlanReport, SalesPlanStore } from "../api";
import { formatDecimal, formatNumber } from "../format";
import { hundredths } from "./SalesPlanYears";

const whole = (value: number | null | undefined) => value ? formatNumber(Math.round(value)) : "";
const dayMonth = (date: string) => date.split("-").reverse().join(".");
const weekday = new Intl.DateTimeFormat("ru-RU", { weekday: "short", timeZone: "UTC" });
const periodOf = (day: number) => day <= 10 ? 0 : day <= 20 ? 1 : 2;

export function DaysSheet({ store, report }: { store: SalesPlanStore; report: SalesPlanReport }) {
  const days = Array.from({ length: report.daysInMonth }, (_, i) => i + 1);
  const factDays = report.factThrough ? Number(report.factThrough.slice(8, 10)) : 0;
  const closes = (day: number) => day === 10 || day === 20 || day === report.daysInMonth;
  /** One row: two cells per day, an orange total after each ten-day period, a grand total. */
  const line = (name: string, cells: (day: number) => [string, string], period: (p: number) => string, total: string, className?: string) =>
    <tr className={className}><th scope="row">{name}</th>{days.map((d) => { const [a, b] = cells(d); return <Fragment key={d}><td className="sheet-qty">{a}</td><td>{b}</td>{closes(d) ? <td className="sheet-period">{period(periodOf(d))}</td> : null}</Fragment>; })}<td>{total}</td></tr>;
  const dates = (month: string) => <tr><td className="sheet-corner" />{days.map((d) => {
    const date = new Date(`${month}-${String(d).padStart(2, "0")}T00:00:00Z`), exists = date.getUTCMonth() + 1 === Number(month.slice(5));
    return <Fragment key={d}><th colSpan={2}>{exists ? `${String(d).padStart(2, "0")}.${month.slice(5)}.${month.slice(0, 4)} (${weekday.format(date)})` : ""}</th>{closes(d) ? <th className="sheet-period" /> : null}</Fragment>;
  })}<th>итого</th></tr>;
  const plan = store.days;
  return <>
    {store.baseScope === "network" ? <p className="context-note">Магазин новый: своей истории мало, поэтому доли дней взяты по всей сети.</p> : null}
    <div className="sheet-wrap">
      <table className="sheet sheet-days" aria-label={`По дням: ${store.name}`}>
        {store.baseYears.map((year) => {
          const at = new Map(year.days.map((d) => [d.day, d]));
          const sums = [0, 1, 2].map((p) => year.days.filter((d) => periodOf(d.day) === p).reduce((a, d) => a + d.revenue, 0)) as [number, number, number];
          const total = sums[0] + sums[1] + sums[2];
          const share = (day: number, of: number) => { const v = at.get(day)?.revenue; return v && of > 0 ? hundredths(v / of) : ""; };
          return <tbody key={year.month}>
            {dates(year.month)}
            {line("Магазин", () => ["шт", "тг"], () => "", "", "sheet-units")}
            {line(store.baseScope === "network" ? "Вся сеть" : store.name, (d) => [whole(at.get(d)?.qty), whole(at.get(d)?.revenue)], (p) => whole(sums[p]), whole(total))}
            {line("доля дня", (d) => ["", share(d, total)], () => "", "")}
            {line("по трем меркам", (d) => ["", share(d, sums[periodOf(d) as 0 | 1 | 2])], (p) => total > 0 ? hundredths(sums[p]! / total) : "", "")}
            <tr className="sheet-gap"><td colSpan={days.length * 2 + 5} /></tr>
          </tbody>;
        })}
        <tbody>
          {dates(report.month)}
          {line("Среднее", (d) => ["", hundredths(plan[d - 1]!.dayShare)], (p) => hundredths(store.periods[p]!.share), "")}
          {line("План", (d) => ["", whole(plan[d - 1]!.plan)], (p) => whole(store.periods[p]!.plan), whole(store.plan), "sheet-total")}
          {report.factThrough ? <>
            {line(`Факт по ${dayMonth(report.factThrough)}`, (d) => ["", d <= factDays ? formatNumber(Math.round(plan[d - 1]!.actual ?? 0)) : ""], (p) => whole(store.periods[p]!.actual), whole(store.fact?.actual))}
            {line("Выполнение, %", (d) => ["", d <= factDays && plan[d - 1]!.plan > 0 ? hundredths((plan[d - 1]!.actual ?? 0) / plan[d - 1]!.plan) : ""], () => "", store.fact ? hundredths(store.fact.completion) : "")}
          </> : null}
        </tbody>
      </table>
    </div>
    <div className="sheet-wrap">
      <table className="sheet" aria-label="План по десятидневкам"><tbody>
        <tr className="sheet-total"><th scope="row">План</th><td>{whole(store.plan)}</td><td /></tr>
        {store.periods.map((p) => <tr key={p.period}><th scope="row">с {p.fromDay} по {p.toDay}</th><td>{hundredths(p.share)}</td><td>{whole(p.plan)}</td></tr>)}
      </tbody></table>
    </div>
  </>;
}

function Depth<T extends string | number>({ label, options, value, onChange }: { label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void }) {
  return <div className="plan-depth" role="group" aria-label={label}>{options.map(([key, text]) => <button key={key} type="button" className={value === key ? "active" : ""} aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>)}</div>;
}

export function GroupsSheet({ store, report }: { store: SalesPlanStore; report: SalesPlanReport }) {
  const [depth, setDepth] = useState(99);
  const groups = useMemo(() => store.groups.filter((g) => g.depth <= depth), [store.groups, depth]);
  if (!store.groups.length) return <p className="context-note">Нет продаж для разбивки по группам.</p>;
  const fact = !!report.factThrough;
  const top = store.groups.filter((g) => g.depth === 0);
  const ratio = (value: number) => value.toLocaleString("ru-RU", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return <>
    <p className="context-note">Продажи за {dayMonth(store.groupPeriod.from)}–{dayMonth(store.groupPeriod.to)}. Доля каждой строки считается от вышестоящей группы. В долях и плане только товары с галочкой «Нормативный запас» в 1С.</p>
    <Depth label="Глубина групп" value={depth} onChange={setDepth} options={[[0, "Группы"], [1, "2 уровня"], [2, "3 уровня"], [99, "До товаров"]]} />
    <div className="sheet-wrap sheet-tall">
      <table className="sheet sheet-names" aria-label={`Доли по группам: ${store.name}`}>
        <thead><tr><th>Номенклатура</th><th>Количество товаров</th><th>Сумма продаж</th><th>доля</th><th>план</th>{fact ? <th>факт по {dayMonth(report.factThrough!)}</th> : null}</tr></thead>
        <tbody>
          <tr className="sheet-total"><th scope="row">{store.name}</th><td>{whole(top.reduce((a, g) => a + g.qty, 0))}</td><td>{whole(top.reduce((a, g) => a + g.revenue, 0))}</td><td /><td>{whole(store.plan)}</td>{fact ? <td>{whole(store.fact?.actual)}</td> : null}</tr>
          {groups.map((g, i) => <tr key={`${g.key}-${i}`} className={g.folder ? "sheet-total" : undefined}>
            <th scope="row" style={{ paddingLeft: `${1 + g.depth}rem` }}>{g.name}</th><td>{formatDecimal(g.qty, 3)}</td><td>{whole(g.revenue)}</td><td>{ratio(g.parentShare)}</td><td>{whole(g.plan)}</td>{fact ? <td>{whole(g.actual)}</td> : null}
          </tr>)}
          {store.unplanned ? <tr><th scope="row">Без галочки ({store.unplanned.items}), не в плане</th><td>{formatDecimal(store.unplanned.qty, 3)}</td><td>{whole(store.unplanned.revenue)}</td><td /><td />{fact ? <td>{whole(store.unplanned.actual)}</td> : null}</tr> : null}
        </tbody>
      </table>
    </div>
  </>;
}

const monthNames = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

export function PurchaseSheet({ store, month, period, mode, onMode }: { store: SalesPlanStore; month: string; period: SalesPlanReport["purchasePeriod"]; mode: "month" | "year"; onMode: (mode: "month" | "year") => void }) {
  const year = store.yearPlan, purchase: SalesPlanPurchase = (mode === "year" ? store.purchaseYear : store.purchase)!;
  const [view, setView] = useState<"groups" | "items">("items");
  const modes = <Depth label="Период закупа" value={mode} onChange={onMode} options={[["month", `На месяц (${month})`], ["year", `На ${year.year} год`]]} />;
  if (!purchase.groups.length) return <>{modes}<p className="context-note">{store.plan > 0 ? "Нет продаж для плана закупа." : "Введите план магазина на вкладке «План», чтобы рассчитать закуп."}</p></>;
  const pieces = (value: number | null) => !value ? "" : value < 1 ? formatDecimal(value, 2) : formatNumber(value);
  const row = (key: string, name: string, indent: number, cells: ReactNode[], total = false) =>
    <tr key={key} className={total ? "sheet-total" : undefined}><th scope="row" style={{ paddingLeft: `${indent + 0.4}rem` }}>{name}</th>{cells.map((c, i) => <td key={i}>{c}</td>)}</tr>;
  const ratio = (value: number) => value.toLocaleString("ru-RU", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return <>
    {modes}
    {mode === "year" ? <>
      <p className="context-note">{store.isNew ? "План года нового магазина — его план месяца по сезонности магазинов LFL." : "План года — продажи прошлого года с ростом сети; для выбранного месяца взят его план."}{year.projected ? ` Месяц ${year.projected} ещё не закончен и пересчитан на полный по прошедшим дням.` : ""}{year.missing.length ? ` Не рассчитаны, нет продаж за прошлый год: ${year.missing.join(", ")}.` : ""}</p>
      <div className="sheet-wrap"><table className="sheet" aria-label={`План по месяцам: ${store.name}`}>
        <thead><tr><th>План продаж</th>{year.months.map((m, i) => <th key={m.month}>{monthNames[i]}</th>)}<th>{year.year} год</th></tr></thead>
        <tbody><tr><th scope="row">{store.name}</th>{year.months.map((m) => <td key={m.month}>{whole(m.plan)}</td>)}<td><strong>{whole(year.total)}</strong></td></tr></tbody>
      </table></div>
    </> : null}
    <p className="context-note">План группы делится по проданным штукам за {dayMonth(period.from)}–{dayMonth(period.to)} между товарами с галочкой «Нормативный запас» и переводится в штуки по розничной цене. Меньше половины штуки остаётся дробью. Остатки на складе не вычитаются.</p>
    <Depth label="Строки закупа" value={view} onChange={setView} options={[["groups", "Группы"], ["items", "До товаров"]]} />
    <div className="sheet-wrap sheet-tall">
      <table className="sheet sheet-names" aria-label={`Закуп: ${store.name}`}>
        <thead><tr><th>Номенклатура</th><th>продажи шт</th><th>доля продаж</th><th>Нормативный запас</th><th>Цена закуп</th><th>Розничная цена</th><th>план, тг</th><th>план, шт</th><th>план продаж</th><th>план закуп</th><th>валовая прибыль</th></tr></thead>
        <tbody>
          {row("store", store.name, 0, ["", "", "", "", "", whole(mode === "year" ? year.total : store.plan), "", whole(purchase.sales), whole(purchase.cost), whole(purchase.profit)], true)}
          {purchase.groups.map((g) => {
            const items = purchase.items.filter((i) => i.group === g.key);
            return <Fragment key={g.key}>
              {row(g.key, `${g.name}${[g.inactive ? ` (без галочки: ${g.inactive})` : "", g.unpriced ? ` (без цены: ${g.unpriced})` : ""].join("")}`, 1, [whole(items.reduce((a, i) => a + i.sold, 0)), "", "", "", "", whole(g.plan), "", whole(g.sales), whole(g.cost), whole(g.profit)], true)}
              {view === "items" ? items.map((i) => row(i.key, i.name, 2, [formatDecimal(i.sold, 2), ratio(i.share), i.normative ?? "", whole(i.buy), whole(i.retail), whole(i.target), pieces(i.units), whole(i.sales), whole(i.cost), whole(i.profit)])) : null}
            </Fragment>;
          })}
        </tbody>
      </table>
    </div>
  </>;
}
