import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import type { MonthAmount, MonthDay, MonthMetrics, MonthRow, MonthStoreSkuRow, TurnoverMonthItem, TurnoverMonthReport } from "../../api/src/services/turnover-month-types";
import "./turnover-month.css";

const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const quantity = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
// Intl accepts exact decimal strings; the TypeScript lib still declares number | bigint.
const formatMoney = number.format as (value: string | number) => string;
const formatQuantity = quantity.format as (value: string | number) => string;
const PAGE_SIZE = 100;
const labels: ReadonlyArray<[keyof Pick<MonthMetrics, "opening" | "closing" | "average" | "grossRevenue" | "refundRevenue" | "netRevenue" | "netCost" | "purchases">, string]> = [
  ["opening", "Остаток на 01.11"], ["closing", "Остаток на 01.12"], ["average", "Средний запас"],
  ["grossRevenue", "Выручка до возвратов"], ["refundRevenue", "Возвраты и отрицательные корректировки"],
  ["netRevenue", "Выручка нетто"], ["netCost", "Себестоимость нетто"], ["purchases", "Поступления"]
];
const storeSkuColumns = [
  ["opening", "Начало 01.11", "opening"], ["closing", "Конец 01.12", "closing"],
  ["average", "Средний запас", "average"], ["grossRevenue", "Продажи до возвратов", "saleQty"],
  ["refundRevenue", "Возвраты и корректировки", "returnQty"], ["netRevenue", "Выручка нетто", null],
  ["netCost", "Себестоимость нетто", null], ["purchases", "Поступления", "purchaseQty"]
] as const;
const sections = [["stores", "Магазины"], ["units", "Единицы"], ["skus", "SKU"], ["days", "По дням"]] as const;
const splitSections = [["storeSkus", "Товары по магазинам"], ...sections] as const;
type MonthSection = (typeof splitSections)[number][0];

function Money({ value }: { value: MonthAmount }) {
  const text = value.value ?? (value.known !== null && Number(value.known) !== 0 ? value.known : null);
  return <><span>{text === null ? "—" : formatMoney(text)}</span>
    {value.missing > 0 && <small>Неполная сумма · {number.format(value.missing)} пропусков цены</small>}
    {value.estimated > 0 && <small>Содержит расчётную оценку</small>}</>;
}

function MetricTable({ metrics, scoped }: { metrics: MonthMetrics; scoped: boolean }) {
  return <table className="turnover-month-summary"><caption>{scoped ? "Итоги по выбранным параметрам, ₸" : "Сеть · ₸"}</caption><tbody>
    {labels.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td><Money value={metrics[key]} /></td></tr>)}
    <tr><th scope="row">Оборачиваемость, дней</th><td>{metrics.turnoverDays !== null ? formatMoney(metrics.turnoverDays)
      : metrics.average.value === null || metrics.netCost.value === null ? "Не рассчитана: неполная стоимость" : "—"}</td></tr>
  </tbody></table>;
}

function MoneyRows({ rows, onItem }: { rows: MonthRow[]; onItem?: (key: string) => void }) {
  return <div className="turnover-month-table"><table><thead><tr><th scope="col">{onItem ? "SKU / товар" : "Магазин"}</th>
    <th scope="col">Начало 01.11, ₸</th><th scope="col">Конец 01.12, ₸</th><th scope="col">Средний запас, ₸</th>
    <th scope="col">Выручка нетто, ₸</th><th scope="col">Себестоимость нетто, ₸</th><th scope="col">Поступления, ₸</th><th scope="col">Дни оборота</th>
  </tr></thead><tbody>{rows.map(row => <tr key={row.key}><th scope="row">{onItem
    ? <button type="button" className="turnover-group-toggle" onClick={() => onItem(row.key)}>{row.label}<small>{row.unit ?? "Единица не указана"} · {row.group ?? "Без группы"}</small></button>
    : row.label}</th>{(["opening","closing","average","netRevenue","netCost","purchases"] as const).map(key => <td key={key}><Money value={row.metrics[key]} /></td>)}
    <td>{row.metrics.turnoverDays === null ? "—" : formatMoney(row.metrics.turnoverDays)}</td></tr>)}</tbody></table></div>;
}

function StoreSkuRows({ rows, onItem }: { rows: MonthStoreSkuRow[]; onItem: (sku: string) => void }) {
  return <div className="turnover-month-table" tabIndex={0} role="region" aria-label="Таблица товаров по магазинам"><table><thead><tr>
    <th scope="col">SKU / товар</th><th scope="col">Магазин</th><th scope="col">Единица</th>
    {storeSkuColumns.map(([key, label, qtyKey]) => <th key={key} scope="col">{label}<small>{qtyKey ? "₸ / количество" : "₸"}</small></th>)}
    <th scope="col">Дни оборота</th>
  </tr></thead><tbody>{rows.map(row => <tr key={row.key}>
    <th scope="row"><button type="button" className="turnover-group-toggle" onClick={() => onItem(row.sku)}>
      {row.label}<small className="turnover-month-id">{row.sku}</small>
    </button></th>
    <td>{row.storeLabel}</td><td>{row.unit ?? "Единица не указана"}</td>
    {storeSkuColumns.map(([key, , qtyKey]) => {
      const qty = qtyKey ? row.metrics.quantity?.[qtyKey] : null;
      const count = qty?.value ?? (qty?.known != null && Number(qty.known) !== 0 ? qty.known : null);
      return <td key={key}><Money value={row.metrics[key]} />
        {qtyKey && <small>{count === null ? "—" : formatQuantity(count)}
          {qty?.missing ? " · Неполное количество" : ""}</small>}
      </td>;
    })}
    <td>{row.metrics.turnoverDays === null ? "—" : formatMoney(row.metrics.turnoverDays)}</td>
  </tr>)}</tbody></table></div>;
}

function RowPager({ page, total, onPage, rows }: { page: number; total: number; onPage: (page: number) => void; rows?: boolean }) {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) return null;
  return <div className="turnover-month-controls">
    <button type="button" className="turnover-button" disabled={page === 0} onClick={() => onPage(page - 1)}>{rows ? "Предыдущие строки" : "Предыдущие товары"}</button>
    <span aria-live="polite">Страница {page + 1} из {pages}</span>
    <button type="button" className="turnover-button" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>{rows ? "Следующие строки" : "Следующие товары"}</button>
  </div>;
}

function DailyRows({ days, unit }: { days: MonthDay[]; unit?: string | null }) {
  return <div className="turnover-month-table"><table><thead><tr><th scope="col">День</th><th scope="col">Снимок</th>
    {unit !== undefined && <th scope="col">Остаток, {unit ?? "единица не указана"}</th>}
    <th scope="col">Остаток, ₸</th><th scope="col">Выручка до возвратов, ₸</th><th scope="col">Возвраты, ₸</th><th scope="col">Выручка нетто, ₸</th><th scope="col">Себестоимость нетто, ₸</th><th scope="col">Поступления, ₸</th>
  </tr></thead><tbody>{days.map(day => <tr key={day.date}><th scope="row">{day.date.slice(8)}.11</th><td>{day.stockDate}</td>
    {unit !== undefined && <td>{day.quantity?.value == null ? "—" : formatQuantity(day.quantity.value)}</td>}
    {(["closing","grossRevenue","refundRevenue","netRevenue","netCost","purchases"] as const).map(key => <td key={key}><Money value={day[key]} /></td>)}</tr>)}</tbody></table></div>;
}

function UnitRows({ rows, heading = "Единица" }: { rows: MonthRow[]; heading?: string }) {
  return <div className="turnover-month-table"><table><thead><tr><th scope="col">{heading}</th><th scope="col">Начало 01.11</th><th scope="col">Конец 01.12</th>
    <th scope="col">Средний запас</th><th scope="col">Продажи</th><th scope="col">Возвраты</th><th scope="col">Поступления</th></tr></thead><tbody>
    {rows.map(row => <tr key={row.key}><th scope="row">{row.label}</th>{(["opening","closing","average","saleQty","returnQty","purchaseQty"] as const).map(key => {
      const value = row.metrics.quantity?.[key]; return <td key={key}>{value?.value === null || !value ? "—" : formatQuantity(value.value)}</td>;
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
    api.turnoverMonthItem(period, sku, control.signal)
      .then(report => { if (!control.signal.aborted) setState({ report }); })
      .catch(error => { if (!control.signal.aborted) setState({ error: error instanceof Error ? error.message : "Не удалось получить детализацию. Закройте её и повторите запрос." }); });
    return () => control.abort();
  }, [period, sku]);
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
            <td>{row.quantity === null ? "—" : formatQuantity(row.quantity)}</td><td>{row.price === null ? "Нет подтверждённой цены" : formatMoney(row.price)}</td>
            <td className="turnover-month-id">{row.source ? sourceNames[row.source] ?? row.source : "Стоимость недоступна"}{row.priceKind && <small>{row.priceKind}{row.priceScope ? ` · ${scopeNames[row.priceScope]}` : ""}</small>}<small>{row.document ?? "—"}{row.line === null ? "" : ` · строка ${row.line}`}</small></td><td>{row.priceAt ?? "—"}</td></tr>)}</tbody></table></div>
        <div className="turnover-month-controls"><button type="button" className="turnover-button" disabled={!page} onClick={() => setPage(p=>p-1)}>Предыдущие цены</button>
          <span>{page+1} / {Math.max(1,Math.ceil(report.evidence.length/100))}</span>
          <button type="button" className="turnover-button" disabled={(page+1)*100>=report.evidence.length} onClick={() => setPage(p=>p+1)}>Следующие цены</button></div>
      </details>
    </>}
  </section>;
}

export function TurnoverMonthView({ report }: { report: TurnoverMonthReport }) {
  const [section, setSection] = useState<MonthSection>("stores");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [sku, setSku] = useState<string | null>(null);
  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("ru");
    return section === "skus" && term
      ? report.skus.filter(row => `${row.key} ${row.label}`.toLocaleLowerCase("ru").includes(term))
      : report.skus;
  }, [report.skus, search, section]);
  const firstRow = page * PAGE_SIZE;
  const visibleSections = report.filters.splitByStore ? splitSections : sections;
  const hasSelection = report.stores.length > 0 || report.skus.length > 0;
  // Without a narrowed selection the report keeps its original network wording.
  const { store, category, storeScope, excludeZero, warehouse, brand, sku: onlySku, search: onlySearch } = report.filters;
  const scoped = store.length > 0 || category.length > 0 || storeScope !== "retail" || excludeZero
    || Boolean(warehouse || brand || onlySku || onlySearch);
  return <div className="turnover-preview-scroll turnover-month" tabIndex={0} aria-label="Полный ноябрь: суммы, остатки и детализация">
    <p className="turnover-month-status"><strong>1–30 ноября 2026 · 30 дней</strong> · {report.status === "complete" ? (labels.some(([key]) => report.metrics[key].estimated > 0) ? "Полный · содержит расчётную оценку" : "Полный") : "Полный период · есть неподтверждённые данные"}</p>
    <p>Остаток на начало: 01.11 00:00 · на конец: 01.12 00:00. Розница, чеки и поставки: 30/30 дней · остатки: 31/31 снимок.</p>
    <MetricTable metrics={report.metrics} scoped={scoped} />
    <details className="turnover-month-method"><summary>{scoped ? "Методика и ограничения" : "Методика и ограничения · видны для всей сети"}</summary><p>{report.method}</p><ul>{report.warnings.map(value => <li key={value}>{value}</li>)}</ul></details>
    {!hasSelection ? <p role="status">Нет товаров по выбранным параметрам.</p> : <>
      <div className="turnover-month-controls" role="group" aria-label="Разделы ноябрьского отчёта">
        {visibleSections.map(([key, label]) => <button type="button" key={key} className="turnover-button" aria-pressed={section === key}
          onClick={() => { if (section !== key) { setSection(key); setPage(0); } }}>{label}</button>)}
      </div>
      {sku && <ItemDetail key={`${report.generation}:${sku}`} period={report} sku={sku} onClose={() => setSku(null)} />}
      {section === "storeSkus" ? (report.storeSkus.length > 0 ? <>
        <p>Строк «магазин × товар»: {number.format(report.storeSkus.length)}.</p>
        <RowPager page={page} total={report.storeSkus.length} onPage={setPage} rows />
        <StoreSkuRows rows={report.storeSkus.slice(firstRow, firstRow + PAGE_SIZE)} onItem={setSku} />
      </> : <p role="status">Нет видимых строк «магазин × товар».</p>)
      : section === "stores" ? <MoneyRows rows={report.stores} /> : section === "units" ? <UnitRows rows={report.units} /> : section === "days" ? <DailyRows days={report.daily} />
      : report.skus.length === 0 ? <p role="status">Нет видимых строк по товарам.</p> : <>
        <label className="turnover-month-search">Поиск SKU / товара<input type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} /></label>
        <p>Найдено: {number.format(rows.length)}. Сетевая сводка и её пропуски не меняются при поиске.</p>
        {rows.length > 0 ? <MoneyRows rows={rows.slice(firstRow, firstRow + PAGE_SIZE)} onItem={setSku} />
          : <p role="status">Нет товаров по поиску в списке. Измените запрос.</p>}
        <div className="turnover-month-controls"><button type="button" className="turnover-button" disabled={!page} onClick={() => setPage(p => p - 1)}>Предыдущие товары</button>
          <span>{page + 1} / {Math.max(1, Math.ceil(rows.length / PAGE_SIZE))}</span><button type="button" className="turnover-button" disabled={(page + 1) * PAGE_SIZE >= rows.length} onClick={() => setPage(p => p + 1)}>Следующие товары</button></div>
      </>}
    </>}
  </div>;
}
