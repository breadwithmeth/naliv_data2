import { BarChart3, Boxes, Package, RotateCcw, ShoppingCart, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ExitProductReason, InventoryReport, SalesPeriod } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDate, formatDecimal, formatMoney, formatNumber } from "../format";
import type { LoadState, DateRangeValue } from "./types";
import type { ColumnDef } from "./ExpandableTable";
import { MetricCard } from "./MetricCard";

export function InventoryReports({ dateRange }: { dateRange: DateRangeValue }) {
  const period: SalesPeriod = "day";
  const [state, setState] = useState<LoadState<InventoryReport>>({ status: "loading" });
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [view, setView] = useState("stock");

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    api
      .inventoryReport({ period, ...dateRange }, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          setState({ status: "success", data: report });
          setExpandedSections({});
        }
      })
      .catch((caught) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({
          status: "error",
          error: caught instanceof Error ? caught.message : "Не удалось загрузить отчет по запасам"
        });
      });

    return () => controller.abort();
  }, [dateRange.from, dateRange.to, period]);

  const report = state.data;

  const toggleSection = (section: string) => {
    setExpandedSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  const renderSection = (title: string, sectionKey: string, items: InventoryReport["items"], cols: ColumnDef<InventoryReport["items"][0]>[]) => {
    if (items.length === 0) return <div className="empty-state">В выбранной группе товаров нет</div>;
    const expanded = expandedSections[sectionKey] ?? false;
    const visible = expanded ? items : items.slice(0, 10);

    return (
      <section className="panel" key={sectionKey}>
        <div className="panel-title">
          <div>
            <h3>{title}</h3>
            <span>{formatNumber(items.length)} позиций</span>
          </div>
          {items.length > 10 ? (
            <button
              onClick={() => toggleSection(sectionKey)}
              type="button"
              style={{ border: "1px solid #e4e7ec", borderRadius: "6px", padding: "4px 12px", cursor: "pointer", background: "#fff", fontSize: "13px" }}
            >
              {expanded ? "Свернуть" : `Показать все (${formatNumber(items.length)})`}
            </button>
          ) : null}
        </div>
        <div className="heatmap-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {cols.map((col) => (
                  <th key={col.key} scope="col" className={col.num ? "num" : ""}>
                    {col.metricId ? <MetricLabel metricId={col.metricId}>{col.label}</MetricLabel> : col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => (
                <tr key={item.key}>
                  {cols.map((col) => (
                    <td key={col.key} className={col.num ? "num" : ""}>{col.render(item)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  const stockColumns: ColumnDef<InventoryReport["items"][0]>[] = [
    { key: "name", label: "Товар", render: (r) => r.name },
    { key: "stockQty", label: "Остаток", metricId: "inventory.stock-qty", num: true, render: (r) => formatDecimal(r.stockQty, 1) },
    { key: "reservedQty", label: "Резерв", metricId: "inventory.reserved", num: true, render: (r) => formatDecimal(r.reservedQty, 1) },
    { key: "availableQty", label: "Доступно", metricId: "inventory.available", num: true, render: (r) => formatDecimal(r.availableQty, 1) },
    { key: "negativeStockQty", label: "Отриц. остаток", metricId: "inventory.negative", num: true, render: (r) => formatDecimal(r.negativeStockQty, 1) },
    { key: "warehouseCount", label: "Локаций", metricId: "inventory.locations", num: true, render: (r) => formatNumber(r.warehouseCount) },
    { key: "dailySalesRate", label: "Ед./день · 28 дней", metricId: "inventory.quantity-rate", num: true, render: (r) => formatDecimal(r.dailySalesRate, 2) },
    { key: "daysOfStock", label: "Дней запаса", metricId: "inventory.quantity-days", num: true, render: (r) => r.daysOfStock !== null ? formatDecimal(r.daysOfStock, 0) : "—" },
    { key: "depletionDays", label: "Дней до исчерпания", metricId: "inventory.depletion-days", num: true, render: (r) => r.depletionDays !== null ? formatDecimal(r.depletionDays, 0) : "—" },
    { key: "stockCost", label: "Оценённая себест-ть", metricId: "inventory.cost", num: true, render: (r) => r.costAvailable ? formatMoney(r.stockCost) : "Нет стоимости" },
    { key: "daysSinceLastSale", label: "Дней с посл. продажи · 28 дней", metricId: "inventory.days-last-sale", num: true, render: (r) => r.daysSinceLastSale !== null ? formatNumber(r.daysSinceLastSale) : "—" }
  ];

  const shortColumns: ColumnDef<InventoryReport["items"][0]>[] = [
    { key: "name", label: "Товар", render: (r) => r.name },
    { key: "stockQty", label: "Остаток", metricId: "inventory.stock-qty", num: true, render: (r) => formatDecimal(r.stockQty, 1) },
    { key: "reservedQty", label: "Резерв", metricId: "inventory.reserved", num: true, render: (r) => formatDecimal(r.reservedQty, 1) },
    { key: "availableQty", label: "Доступно", metricId: "inventory.available", num: true, render: (r) => formatDecimal(r.availableQty, 1) },
    { key: "stockCost", label: "Оценённая себест-ть", metricId: "inventory.cost", num: true, render: (r) => r.costAvailable ? formatMoney(r.stockCost) : "Нет стоимости" },
    { key: "daysOfStock", label: "Дней запаса", metricId: "inventory.quantity-days", num: true, render: (r) => r.daysOfStock !== null ? formatDecimal(r.daysOfStock, 0) : "—" },
    { key: "daysSinceLastSale", label: "Дней с посл. продажи · 28 дней", metricId: "inventory.days-last-sale", num: true, render: (r) => r.daysSinceLastSale !== null ? formatNumber(r.daysSinceLastSale) : "—" }
  ];

  return (
    <section className="reports-section">
      <p className="context-note">Остатки на конец выбранного периода. Скорость продаж учитывает календарные дни и возвраты.</p>

      {state.status === "loading" ? <div className="empty-state">Загружаем отчет по запасам</div> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.status !== "loading" && state.status !== "error" && !report ? (
        <div className="empty-state">Нет данных по запасам</div>
      ) : null}

      {report ? (
        <>
          <div className="report-toolbar">
            <label>Показать товары
              <select value={view} onChange={(event) => setView(event.target.value)}>
                <option value="stock">Все остатки ({formatNumber(report.items.length)})</option>
                <option value="outOfStock">Нет в наличии при спросе ({formatNumber(report.outOfStock.length)})</option>
                <option value="overstock">Запас более 45 дней ({formatNumber(report.overstock.length)})</option>
                <option value="slowMoving">Запас 30–45 дней ({formatNumber(report.slowMoving.length)})</option>
                <option value="dead">Неликвид · окно 28 дней ({formatNumber(report.dead.length)})</option>
              </select>
            </label>
          </div>
          <section className="metric-grid report-metric-grid six-metrics" aria-label="Метрики запасов">
            <MetricCard icon={<Boxes size={18} />} metricId="inventory.items" label="Товаров с остатком" value={formatNumber(report.summary.itemsWithStock)} />
            <MetricCard icon={<ShoppingCart size={18} />} metricId="inventory.cost" label="Оценённый запас, минимум" value={formatMoney(report.summary.totalStockCost)} status={report.summary.unvaluedQty > 0 ? "partial" : "ready"} coveragePct={report.summary.costCoveragePct} asOf={report.summary.stockPeriod} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="inventory.out-of-stock" label="Нет в наличии при спросе" value={formatNumber(report.summary.outOfStockCount)} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="inventory.overstock" label="Запас > 45 дней" value={formatNumber(report.summary.overstockCount)} />
            <MetricCard icon={<RotateCcw size={18} />} metricId="inventory.negative" label="Отрицательный остаток" value={formatDecimal(report.summary.negativeStockQty, 1)} />
            <MetricCard icon={<Package size={18} />} metricId="inventory.unvalued" label="Без стоимости" value={formatDecimal(report.summary.unvaluedQty, 1)} status={report.summary.unvaluedQty > 0 ? "partial" : "ready"} />
          </section>
          <details className="report-disclosure">
            <summary>Как рассчитаны остатки, скорость и категории</summary>
            <div className="stack-list">
              <p>Количество берётся из последнего снимка 1С не позже момента конца отчёта. Суммы по локациям сначала складываются для товара; положительный остаток и резерв ограничиваются нулём после такого сложения. <MetricLabel metricId="inventory.locations">«Локаций»</MetricLabel> = число различных исходных ключей sklad_key в строках этого товара, не количество физических складов или точек. Для позиции, которой нет в снимке, код подставляет поступления минус продажи за всю загруженную историю; у такого расчётного остатка нет отдельной строки снимка и счётчик локаций равен 0. Историчность этого fallback не гарантирована.</p>
              <p>Скорость = чистое количество продажных товарных строк минус возвраты за фиксированные 28 календарных дней перед концом отчёта ÷ 28. Чистые возвраты могут дать отрицательную скорость; дата «с» не меняет это окно. Запас в днях = положительный остаток ÷ положительная дневная скорость; иначе «—». Это количественные дни, не денежные дни сводки точки. Дней до исчерпания использует тот же темп и полный остаток без вычета резерва; это оценка, не подтверждённая дата дефицита.</p>
              <p>Категории применяются в порядке: «нет в наличии при спросе» — остаток ≤ 0 и чистые продажи положительны; «неликвид» — остаток положительный, чистые продажи неположительны и последняя продажа старше 30 дней либо не найдена; иначе «избыточный» — запас строго больше 45 дней, «медленно оборачиваемый» — строго больше 30 и до 45 дней. Это правила приложения; дата последней продажи ищется только в том же 28-дневном окне, поэтому «не найдена» означает «не найдена в окне», а не доказанное отсутствие продаж за всю историю.</p>
              <p>Стоимость = положительный остаток × общесетевая установка себестоимости либо средневзвешенная цена поступлений за 90 дней до конца отчёта; магазинные источники цены Inventory не применяет. Без цены позиция не включается в денежную сумму и показана количеством отдельно. <MetricLabel metricId="inventory.coverage">Покрытие стоимости</MetricLabel> — доля оценённых товарных ключей среди всех ключей с положительным остатком, не доля ₸ или штук. <MetricLabel metricId="inventory.retail-value">Розничная оценка</MetricLabel> использует последнюю ненулевую записанную цену продажной табличной части за всю загруженную историю, не только 28 дней; отдельного отбора цены &gt; 0 нет. Без цены подставляется технический 0. Это не себестоимость и не обязательно исторический прайс выбранного окна.</p>
              <p>Таблица с порогами 30/45 дней и карта «Замороженный запас» — разные показатели. §6.8 требует скорость товара только в дни наличия и указывает процентные границы замороженного запаса, но не конкретное число нормативных дней. В сводке точки используются наблюдения положительного остатка, сгруппированные по моментам снимка; при нескольких снимках за день это не число уникальных дней наличия. Норматив фиксирован на 30 дней для всех товаров. Установка отсутствующей себестоимости улучшит денежную оценку после синхронизации, не меняя количества, скорости или категории товара.</p>
            </div>
          </details>

          {view === "stock" ? renderSection("Остатки", "stock", report.items, stockColumns) : null}
          {view === "outOfStock" ? renderSection("Нет в наличии при подтверждённом спросе", "outOfStock", report.outOfStock, shortColumns) : null}
          {view === "overstock" ? renderSection("Запас более 45 дней", "overstock", report.overstock, shortColumns) : null}
          {view === "slowMoving" ? renderSection("Запас 30–45 дней", "slowMoving", report.slowMoving, shortColumns) : null}
          {view === "dead" ? renderSection("Неликвид по 28-дневной проверке", "dead", report.dead, shortColumns) : null}

          <details className="report-disclosure">
            <summary>Другие показатели запасов</summary>
            <div className="stack-list">
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.total-items">Всего товаров в анализе</MetricLabel></strong>
                <span>{formatNumber(report.summary.totalItems)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.items">Товаров с остатком</MetricLabel></strong>
                <span>{formatNumber(report.summary.itemsWithStock)}</span>
              </div>
              <div className="summary-row">
                <strong>Дата среза остатков</strong>
                <span>{formatDate(report.summary.stockPeriod)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.reserved">Зарезервировано</MetricLabel></strong>
                <span>{formatDecimal(report.summary.reservedQty, 1)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.cost">Оценённый запас, минимум</MetricLabel></strong>
                <span>{formatMoney(report.summary.totalStockCost)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.retail-value">Розничная оценка запаса</MetricLabel></strong>
                <span>{formatMoney(report.summary.totalStockRetail)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.out-of-stock">Нет в наличии при спросе</MetricLabel></strong>
                <span>{formatNumber(report.summary.outOfStockCount)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.overstock">Избыточный запас (&gt; 45 дней)</MetricLabel></strong>
                <span>{formatNumber(report.summary.overstockCount)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.slow">Медленно оборачиваемые</MetricLabel></strong>
                <span>{formatNumber(report.summary.slowMovingCount)}</span>
              </div>
              <div className="summary-row">
                <strong><MetricLabel metricId="inventory.dead">Неликвид</MetricLabel></strong>
                <span>{formatNumber(report.summary.deadCount)}</span>
              </div>
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}

export const abcColors: Record<string, string> = {
  A: "#22815f",
  B: "#e6a817",
  C: "#e07b5a"
};

export const xyzLabels: Record<string, string> = {
  X: "X — стабильный спрос",
  Y: "Y — умеренные колебания",
  Z: "Z — нерегулярный спрос"
};

export const ageLabels: Record<string, string> = {
  new: "Новинки (< 30 дн)",
  regular: "Регулярные",
  old: "Старые (> 180 дн)"
};

export const exitReasonLabels: Record<ExitProductReason, string> = {
  no_sales: "Нет чистых продаж",
  dead_stock: "Неликвид по данным продаж",
  slow_moving: "Запас 30–45 дней",
  overstock: "Запас более 45 дней"
};
