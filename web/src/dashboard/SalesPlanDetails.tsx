import { useState } from "react";
import type { SalesPlanChecksRow, SalesPlanChecksYear, SalesPlanPurchase, SalesPlanReport } from "../api";
import { formatDecimal, formatMoney, formatNumber } from "../format";

const monthNames = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const percent = (value: number, digits = 1) => `${formatDecimal(value * 100, digits)}%`;
const signed = (value: number | null) => value === null ? "—" : `${value > 0 ? "+" : ""}${percent(value)}`;
const dayMonth = (date: string) => date.split("-").reverse().join(".");
const moneyOrDash = (value: number | null) => value === null ? "—" : formatMoney(value);
const units = (value: number) => value < 1 ? formatDecimal(value, 2) : formatNumber(value);

export function PurchasePlan({ purchase, period }: { purchase: SalesPlanPurchase; period: SalesPlanReport["purchasePeriod"] }) {
  const [group, setGroup] = useState<string | null>(null);
  if (!purchase.groups.length) return null;
  const current = purchase.groups.find((g) => g.key === group);
  const margin = (profit: number, sales: number) => sales ? percent(profit / sales) : "—";
  return <>
    <h3>План закупа и валовая прибыль</h3>
    <p className="context-note">
      План группы делится между товарами по проданным штукам за {dayMonth(period.from)}–{dayMonth(period.to)}, затем переводится в штуки по розничной цене. Меньше половины штуки остаётся дробью.
      {" "}Остатки не вычитаются. Нажмите на группу, чтобы увидеть товары.
    </p>
    <div className="data-table-wrap">
      <table className="data-table">
        <thead><tr><th>Группа</th><th className="num">План группы, ₸</th><th className="num">План продаж, ₸</th><th className="num">План закупа, ₸</th><th className="num">Валовая прибыль, ₸</th><th className="num">Маржа</th><th className="num">Без цены, товаров</th></tr></thead>
        <tbody>
          {purchase.groups.map((g) => <tr key={g.key} className={g.key === group ? "selected" : undefined}>
            <td><button type="button" className="link-button" aria-expanded={g.key === group} onClick={() => setGroup(g.key === group ? null : g.key)}>{g.name}</button></td>
            <td className="num">{formatMoney(g.plan)}</td><td className="num">{formatMoney(g.sales)}</td><td className="num">{formatMoney(g.cost)}</td><td className="num">{formatMoney(g.profit)}</td>
            <td className="num">{margin(g.profit, g.sales)}</td><td className="num">{g.unpriced || "—"}</td>
          </tr>)}
          <tr className="plan-group"><td>Итого</td><td className="num">{formatMoney(purchase.groups.reduce((a, g) => a + g.plan, 0))}</td><td className="num">{formatMoney(purchase.sales)}</td>
            <td className="num">{formatMoney(purchase.cost)}</td><td className="num">{formatMoney(purchase.profit)}</td><td className="num">{margin(purchase.profit, purchase.sales)}</td><td /></tr>
        </tbody>
      </table>
    </div>
    {current ? <>
      <h3>Закуп: {current.name}</h3>
      <div className="data-table-wrap plan-items">
        <table className="data-table">
          <thead><tr><th>Товар</th><th className="num">Продано, шт</th><th className="num">Доля</th><th className="num">Норматив</th><th className="num">Закуп, ₸</th><th className="num">Розница, ₸</th><th className="num">План, шт</th><th className="num">Продажи, ₸</th><th className="num">Закуп всего, ₸</th><th className="num">Прибыль, ₸</th></tr></thead>
          <tbody>{purchase.items.filter((i) => i.group === current.key).map((i) => <tr key={i.key}>
            <td>{i.name}</td><td className="num">{formatNumber(Math.round(i.sold))}</td><td className="num">{percent(i.share, 2)}</td><td className="num">{i.normative ?? "—"}</td>
            <td className="num">{moneyOrDash(i.buy)}</td><td className="num">{moneyOrDash(i.retail)}</td>
            {i.units === null ? <><td className="num">—</td><td className="num">—</td><td className="num">—</td><td className="num">—</td></>
              : <><td className="num">{units(i.units)}</td><td className="num">{formatMoney(i.sales)}</td><td className="num">{formatMoney(i.cost)}</td><td className="num">{formatMoney(i.profit)}</td></>}
          </tr>)}</tbody>
        </table>
      </div>
    </> : null}
  </>;
}

export function ChecksTables({ years }: { years: SalesPlanChecksYear[] }) {
  const [year, setYear] = useState(years.at(-1)?.year);
  const [mode, setMode] = useState<"actual" | "workbook">("actual");
  const current = years.find((y) => y.year === year) ?? years.at(-1);
  if (!current) return null;
  const view = current[mode];
  const table = (title: string, cells: (row: SalesPlanChecksRow) => (string | number)[], total: (row: SalesPlanChecksRow) => string) => {
    const line = (key: string, name: string, row: SalesPlanChecksRow, strong = false) => <tr key={key} className={strong ? "plan-group" : undefined}>
      <td>{name}</td>{cells(row).map((v, i) => <td className="num" key={current.months[i]}>{v}</td>)}<td className="num">{total(row)}</td></tr>;
    return <>
      <h3>{title}</h3>
      <div className="data-table-wrap"><table className="data-table">
        <thead><tr><th>Магазин</th>{current.months.map((m) => <th className="num" key={m}>{monthNames[Number(m.slice(5)) - 1]}</th>)}<th className="num">За год</th></tr></thead>
        <tbody>{view.stores.map((s) => line(s.key, s.name, s))}{line("total", "Итого", view.total, true)}{line("lfl", "LFL итого", view.lfl, true)}</tbody>
      </table></div>
    </>;
  };
  return (
    <div className="plan-detail">
      <h2>Чеки и средний чек</h2>
      <div className="plan-depth" role="group" aria-label="Год чеков">
        {years.map((y) => <button key={y.year} type="button" className={y.year === current.year ? "active" : ""} onClick={() => setYear(y.year)}>{y.year}</button>)}
      </div>
      <div className="plan-depth" role="group" aria-label="Способ подсчёта чеков">
        <button type="button" className={mode === "actual" ? "active" : ""} onClick={() => setMode("actual")}>Все чеки</button>
        <button type="button" className={mode === "workbook" ? "active" : ""} onClick={() => setMode("workbook")}>Как в таблице</button>
      </div>
      <p className="context-note">
        {mode === "actual" ? "Каждый проведённый чек продажи, возвраты не входят." : "Число разных сумм чеков за месяц: чеки на одинаковую сумму считаются одним, поэтому их меньше, а средний чек выше настоящего."}
        {view.countGrowth !== null ? <> LFL к тем же месяцам {current.year - 1}: чеки <strong>{signed(view.countGrowth)}</strong>, средний чек <strong>{signed(view.averageGrowth)}</strong>.</> : null}
      </p>
      {table("Чеки, шт", (r) => r.counts.map((c) => c ? formatNumber(c) : "—"), (r) => formatNumber(r.count))}
      {table("Средний чек, ₸", (r) => r.averages.map(moneyOrDash), (r) => moneyOrDash(r.average))}
    </div>
  );
}
