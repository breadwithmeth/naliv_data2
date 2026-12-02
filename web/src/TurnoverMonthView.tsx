import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import type { MonthAmount, MonthDay, MonthMetrics, MonthRow, TurnoverMonthItem, TurnoverMonthReport } from "../../api/src/services/turnover-month-types";
import "./turnover-month.css";

const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const quantity = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const labels: ReadonlyArray<[keyof Pick<MonthMetrics, "opening" | "closing" | "average" | "grossRevenue" | "refundRevenue" | "netRevenue" | "netCost" | "purchases">, string]> = [
  ["opening", "Остаток на 01.11"], ["closing", "Остаток на 01.12"], ["average", "Средний запас"],
  ["grossRevenue", "Выручка до возвратов"], ["refundRevenue", "Возвраты и отрицательные корректировки"],
  ["netRevenue", "Выручка нетто"], ["netCost", "Себестоимость нетто"], ["purchases", "Поступления"]
];

function Money({ value }: { value: MonthAmount }) {
  const text = value.value ?? (value.known !== null && Number(value.known) !== 0 ? value.known : null);
  return <><span>{text === null ? "—" : number.format(Number(text))}</span>
    {value.missing > 0 && <small>Неполная сумма · {number.format(value.missing)} пропусков цены</small>}
    {value.estimated > 0 && <small>Содержит расчётную оценку</small>}</>;
}

function MetricTable({ metrics }: { metrics: MonthMetrics }) {
  return <table className="turnover-month-summary"><caption>Сеть · ₸</caption><tbody>
    {labels.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td><Money value={metrics[key]} /></td></tr>)}
    <tr><th scope="row">Оборачиваемость, дней</th><td>{metrics.turnoverDays === null ? "Не рассчитана: неполная стоимость" : number.format(Number(metrics.turnoverDays))}</td></tr>
  </tbody></table>;
}

function MoneyRows({ rows, onItem }: { rows: MonthRow[]; onItem?: (key: string) => void }) {
  return <div className="turnover-month-table"><table><thead><tr><th scope="col">{onItem ? "SKU / товар" : "Магазин"}</th>
    <th scope="col">Начало 01.11, ₸</th><th scope="col">Конец 01.12, ₸</th><th scope="col">Средний запас, ₸</th>
    <th scope="col">Выручка нетто, ₸</th><th scope="col">Себестоимость нетто, ₸</th><th scope="col">Поступления, ₸</th><th scope="col">Дни оборота</th>
  </tr></thead><tbody>{rows.map(row => <tr key={row.key}><th scope="row">{onItem
    ? <button type="button" className="turnover-group-toggle" onClick={() => onItem(row.key)}>{row.label}<small>{row.unit ?? "Единица не указана"} · {row.group ?? "Без группы"}</small></button>
    : row.label}</th>{(["opening","closing","average","netRevenue","netCost","purchases"] as const).map(key => <td key={key}><Money value={row.metrics[key]} /></td>)}
    <td>{row.metrics.turnoverDays === null ? "—" : number.format(Number(row.metrics.turnoverDays))}</td></tr>)}</tbody></table></div>;
}

function DailyRows({ days, unit }: { days: MonthDay[]; unit?: string | null }) {
  return <div className="turnover-month-table"><table><thead><tr><th scope="col">День</th><th scope="col">Снимок</th>
    {unit !== undefined && <th scope="col">Остаток, {unit ?? "единица не указана"}</th>}
    <th scope="col">Остаток, ₸</th><th scope="col">Выручка до возвратов, ₸</th><th scope="col">Возвраты, ₸</th><th scope="col">Выручка нетто, ₸</th><th scope="col">Себестоимость нетто, ₸</th><th scope="col">Поступления, ₸</th>
  </tr></thead><tbody>{days.map(day => <tr key={day.date}><th scope="row">{day.date.slice(8)}.11</th><td>{day.stockDate}</td>
    {unit !== undefined && <td>{day.quantity?.value == null ? "—" : quantity.format(Number(day.quantity.value))}</td>}
    {(["closing","grossRevenue","refundRevenue","netRevenue","netCost","purchases"] as const).map(key => <td key={key}><Money value={day[key]} /></td>)}</tr>)}</tbody></table></div>;
}

function UnitRows({ rows, heading = "Единица" }: { rows: MonthRow[]; heading?: string }) {
  return <div className="turnover-month-table"><table><thead><tr><th scope="col">{heading}</th><th scope="col">Начало 01.11</th><th scope="col">Конец 01.12</th>
    <th scope="col">Средний запас</th><th scope="col">Продажи</th><th scope="col">Возвраты</th><th scope="col">Поступления</th></tr></thead><tbody>
    {rows.map(row => <tr key={row.key}><th scope="row">{row.label}</th>{(["opening","closing","average","saleQty","returnQty","purchaseQty"] as const).map(key => {
      const value = row.metrics.quantity?.[key]; return <td key={key}>{value?.value === null || !value ? "—" : quantity.format(Number(value.value))}</td>;
    })}</tr>)}
  </tbody></table></div>;
}

function ItemDetail({ period, sku, onClose }: { period: TurnoverMonthReport; sku: string; onClose: () => void }) {
  const [state, setState] = useState<{ report?: TurnoverMonthItem; error?: string }>({});
  const [page, setPage] = useState(0);
  const detail = useRef<HTMLElement>(null);
  useEffect(() => {
    const control = new AbortController();
    detail.current?.focus();
    setState({}); setPage(0);
    api.turnoverMonthItem({ from: period.from, to: period.to, generation: period.generation }, sku, control.signal)
      .then(report => { if (!control.signal.aborted) setState({ report }); })
      .catch(error => { if (!control.signal.aborted) setState({ error: error instanceof Error ? error.message : "Не удалось получить детализацию. Закройте её и повторите запрос." }); });
    return () => control.abort();
  }, [period.from, period.to, period.generation, sku]);
  const report = state.report;
  const sourceNames: Record<string, string> = { "accounting-register": "Регистр себестоимости", "accounting-document": "Установка себестоимости", recount: "Расчётная: пересчёт", "purchase-list": "Расчётная: закупочный прайс", "purchase-month": "Расчётная: месячная закупочная цена" };
  const scopeNames = { store: "Своя точка", city: "Точка своего города", network: "Другая точка сети" };
  return <section ref={detail} tabIndex={-1} className="turnover-month-detail" aria-label="Детализация SKU">
    <button type="button" className="turnover-button" onClick={onClose}>Закрыть детализацию SKU</button>
    {state.error ? <p role="alert">{state.error}</p> : !report ? <p role="status">Загружаем подтверждённые исходные строки…</p> : <>
      <h3>{report.name}</h3><p>{report.sku} · {report.unit ?? "Единица не указана"}</p>
      <MoneyRows rows={report.stores} />
      <UnitRows rows={report.stores} heading={`Магазин · ${report.unit ?? "единица не указана"}`} />
      <DailyRows days={report.daily} unit={report.unit} />
      <details><summary>Происхождение цен и недоступная стоимость · {number.format(report.evidence.length)} строк</summary>
        <p>Цена применяется к исходному магазину, SKU и характеристике до объединения адресов. Исторические цены не позже движения; для снимка — строго до полуночи. Отдельно отмеченная месячная оценка использует последнюю закупочную цену на 02.12.2026 на весь ноябрь, включая декабрьские цены.</p>
        <div className="turnover-month-table"><table><thead><tr><th scope="col">Время / вид</th><th scope="col">Исходный магазин / характеристика</th><th scope="col">Количество</th><th scope="col">Цена, ₸</th><th scope="col">Источник / документ / строка</th><th scope="col">Дата цены</th></tr></thead>
          <tbody>{report.evidence.slice(page*100,page*100+100).map((row,index) => <tr key={index}><td>{row.at}<small>{row.kind === "stock" ? "Остаток" : "Движение"}</small></td>
            <td className="turnover-month-id">{row.rawStore}<small>{row.variant === "" ? "Без характеристики" : row.variant ?? "Характеристика не подтверждена"}</small></td>
            <td>{row.quantity === null ? "—" : quantity.format(Number(row.quantity))}</td><td>{row.price === null ? "Нет подтверждённой цены" : number.format(Number(row.price))}</td>
            <td className="turnover-month-id">{row.source ? sourceNames[row.source] ?? row.source : "Стоимость недоступна"}{row.priceKind && <small>{row.priceKind}{row.priceScope ? ` · ${scopeNames[row.priceScope]}` : ""}</small>}<small>{row.document ?? "—"}{row.line === null ? "" : ` · строка ${row.line}`}</small></td><td>{row.priceAt ?? "—"}</td></tr>)}</tbody></table></div>
        <div className="turnover-month-controls"><button type="button" className="turnover-button" disabled={!page} onClick={() => setPage(p=>p-1)}>Предыдущие цены</button>
          <span>{page+1} / {Math.max(1,Math.ceil(report.evidence.length/100))}</span>
          <button type="button" className="turnover-button" disabled={(page+1)*100>=report.evidence.length} onClick={() => setPage(p=>p+1)}>Следующие цены</button></div>
      </details>
    </>}
  </section>;
}

export function TurnoverMonthView({ report }: { report: TurnoverMonthReport }) {
  const [section, setSection] = useState<"stores" | "units" | "skus" | "days">("stores");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [sku, setSku] = useState<string | null>(null);
  const rows = useMemo(() => report.skus.filter(row => !search.trim() || `${row.key} ${row.label}`.toLocaleLowerCase("ru").includes(search.trim().toLocaleLowerCase("ru")))
    .sort((a,b)=>a.label.localeCompare(b.label,"ru") || a.key.localeCompare(b.key)), [report.skus,search]);
  return <div className="turnover-preview-scroll turnover-month" tabIndex={0} aria-label="Полный ноябрь: суммы, остатки и детализация">
    <p className="turnover-month-status"><strong>1–30 ноября 2026 · 30 дней</strong> · {report.status === "complete" ? (labels.some(([key]) => report.metrics[key].estimated > 0) ? "Полный · содержит расчётную оценку" : "Полный") : "Полный период · есть неподтверждённые данные"}</p>
    <p>Остаток на начало: 01.11 00:00 · на конец: 01.12 00:00. Розница, чеки и поставки: 30/30 дней · остатки: 31/31 снимок.</p>
    <MetricTable metrics={report.metrics} />
    <details className="turnover-month-method"><summary>Методика и ограничения · видны для всей сети</summary><p>{report.method}</p><ul>{report.warnings.map(value=><li key={value}>{value}</li>)}</ul></details>
    <div className="turnover-month-controls" aria-label="Разделы ноябрьского отчёта">
      {([["stores","Магазины"],["units","Единицы"],["skus","SKU"],["days","По дням"]] as const).map(([key,label])=><button type="button" key={key} className="turnover-button" aria-pressed={section===key} onClick={()=>setSection(key)}>{label}</button>)}
    </div>
    {sku && <ItemDetail key={sku} period={report} sku={sku} onClose={()=>setSku(null)} />}
    {section === "stores" ? <MoneyRows rows={report.stores} /> : section === "units" ? <UnitRows rows={report.units} /> : section === "days" ? <DailyRows days={report.daily} /> : <>
      <label className="turnover-month-search">Поиск SKU / товара<input type="search" value={search} onChange={event=>{setSearch(event.target.value);setPage(0);}} /></label>
      <p>Найдено: {number.format(rows.length)}. Сетевая сводка и её пропуски не меняются при поиске.</p>
      <MoneyRows rows={rows.slice(page*100,page*100+100)} onItem={setSku} />
      <div className="turnover-month-controls"><button type="button" className="turnover-button" disabled={!page} onClick={()=>setPage(p=>p-1)}>Предыдущие товары</button>
        <span>{page+1} / {Math.max(1,Math.ceil(rows.length/100))}</span><button type="button" className="turnover-button" disabled={(page+1)*100>=rows.length} onClick={()=>setPage(p=>p+1)}>Следующие товары</button></div>
    </>}
  </div>;
}
