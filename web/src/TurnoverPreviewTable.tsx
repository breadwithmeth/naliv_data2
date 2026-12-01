import { Fragment, memo, useId, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowDownToLine, ArrowUpToLine, ChevronRight } from "lucide-react";
import type { TurnoverPreview, TurnoverPreviewRow } from "./api";
import { formatNumber } from "./format";
import {
  completeTurnoverReport, hasKnownTurnoverUnit, includeTurnoverRow, turnoverCoefficientBand
} from "../../api/src/services/turnover-domain";
import {
  TURNOVER_IDLE_LABEL, turnoverStandardColumns, turnoverStandardDates, turnoverStandardValue,
  turnoverUnitDisplayName, turnoverUnitLabels
} from "../../api/src/services/turnover-presentation";
import type { TurnoverStandardColumn } from "../../api/src/services/turnover-presentation";
import { categoryPreviewTotals, previewMoneyTotals, previewUnitKey, type PreviewMoney } from "./turnover-preview-metrics";
import { useTurnoverPreviewViewport } from "./useTurnoverPreviewViewport";

const COEFFICIENT_LABELS = { red: "Плохо", orange: "Средне", green: "Хорошо" } as const;
const METRIC_FORMAT = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const STOCK_FORMAT = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 20 });
const IDLE_STOCK_NOTE = "Есть остаток на конец периода; за период не зарегистрированы продажи, возвраты покупателей и поступления от поставщиков.";
const VIRTUAL_CELL_LIMIT = 20_000;
const PRODUCT_BLOCK_SIZE = 32;
const EMPTY_EXPANSION: ReadonlySet<string> = new Set();
type StandardMetrics = Parameters<typeof turnoverStandardValue>[0] & Pick<TurnoverPreviewRow, "idleStock" | "stockCostFromEntry">
  & Pick<PreviewMoney, "partialStockCost" | "partialSalesCost">;
type DisplayTotal = StandardMetrics & { unit: string | null; daily: readonly { unitKey?: string; date: string; quantity: number | null; stockCost: number | null }[] };
const COST_COLUMNS = [
  { kind: "average", label: "Средний запас, ₸", title: "Средняя стоимость товарного запаса за период" },
  { kind: "sales", label: "Себестоимость продаж, ₸", title: "Проданное количество по учётным ценам, не розничная выручка" },
  { kind: "turnoverDays", label: "Дни оборота по себестоимости", title: "Длительность периода × средняя стоимость запаса / себестоимость продаж" }
] as const;
const FIXED_COLUMNS = turnoverStandardColumns([]).length + COST_COLUMNS.length;
type GridColumn = { column: TurnoverStandardColumn; basis: "money" | "quantity"; label: string; key: string; id: string; title?: string };
type CategoryRange = { key: string; label: string; start: number; end: number; storeStart: number | undefined; countLabel: string };
type StoreSection = { key: string | null; label: string; categories: CategoryRange[] };

type PreviewFilters = { search: string; unit: string; minimum: string; idle: boolean };
const EMPTY_FILTERS: PreviewFilters = { search: "", unit: "", minimum: "", idle: false };
type TableView = { report: TurnoverPreview; expanded: ReadonlySet<string> | null; showDays: boolean; filters: PreviewFilters };

function countFilters({ search, unit, minimum, idle }: PreviewFilters) {
  return Number(Boolean(search.trim())) + Number(Boolean(unit)) + Number(Boolean(minimum)) + Number(idle);
}

function categoryIndex(rows: readonly TurnoverPreviewRow[], splitStores: boolean) {
  const stores: StoreSection[] = [];
  const byStart = new Map<number, CategoryRange>();
  const byKey = new Map<string, CategoryRange>();
  let store: StoreSection | undefined;
  for (let start = 0; start < rows.length;) {
    const first = rows[start];
    const storeKey = splitStores ? first.storeKey : null;
    if (!store || store.key !== storeKey) {
      store = { key: storeKey, label: storeKey === null ? "Магазин не определён" : first.storeName || "Магазин не определён", categories: [] };
      stores.push(store);
    }
    const groupKey = first.rootGroupKey;
    let end = start;
    let idleCount = 0;
    do {
      if (rows[end].idleStock) idleCount++;
      end++;
    } while (end < rows.length && (!splitStores || rows[end].storeKey === storeKey) && rows[end].rootGroupKey === groupKey);
    const countLabel = formatNumber(end - start) + (idleCount ? ` · без движения: ${formatNumber(idleCount)}` : "");
    const category = { key: JSON.stringify([storeKey, groupKey]), start, end, countLabel,
      storeStart: splitStores ? store.categories[0]?.start ?? start : undefined,
      label: groupKey === null ? "Без группы" : first.rootGroupName || "Группа без названия" };
    store.categories.push(category);
    byStart.set(start, category);
    byKey.set(category.key, category);
    start = end;
  }
  return { stores, byStart, byKey };
}

function previewDate(value: string): string {
  const number = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00.000Z`) : NaN;
  return Number.isFinite(number) && new Date(number).toISOString().slice(0, 10) === value
    ? new Date(number - 86_400_000).toISOString().slice(0, 10).split("-").reverse().join(".") : value;
}

function PreviewNumber({ value }: { value: number | null }) {
  return value !== null && Number.isFinite(value)
    ? <>{METRIC_FORMAT.format(value)}</>
    : <span aria-label="Показатель не рассчитан" title="Показатель не рассчитан"><span aria-hidden="true">—</span><span className="turnover-visually-hidden">Показатель не рассчитан</span></span>;
}

function CoefficientCell({ value, headers }: { value: number | null; headers?: string }) {
  const band = turnoverCoefficientBand(value);
  return <td headers={headers} className={`turnover-numeric${band ? ` turnover-coefficient-${band}` : ""}`}>
    <PreviewNumber value={value} />{band ? <span className="turnover-visually-hidden"> — {COEFFICIENT_LABELS[band]}</span> : null}
  </td>;
}

function StandardMetricCells({ metrics, columns, periodDays, rowHeaders, only }: {
  metrics: StandardMetrics; columns: readonly GridColumn[]; periodDays: number; rowHeaders: string; only?: GridColumn["basis"];
}) {
  const moneyStart = columns.length - COST_COLUMNS.length;
  const start = only === "money" ? moneyStart : 0;
  const end = only === "quantity" ? moneyStart : columns.length;
  const cells = [];
  for (let index = start; index < end; index++) {
    const { column, basis, key, id } = columns[index];
    const headers = `${rowHeaders} ${id}`;
    const isMoney = basis === "money";
    const value = turnoverStandardValue(metrics, column, basis, periodDays);
    if (!isMoney && column.kind === "turnoverDays" && value === null && metrics.idleStock) {
      cells.push(<td key={key} headers={headers} className="turnover-idle-label" title={IDLE_STOCK_NOTE}>{TURNOVER_IDLE_LABEL}</td>);
    } else {
      cells.push(column.kind === "coefficient"
        ? <CoefficientCell key={key} value={value} headers={headers} />
        : <td key={key} headers={headers} className={`turnover-numeric${isMoney ? " turnover-money" : column.kind === "day" ? " turnover-preview-day" : ""}`}>
          <PreviewNumber value={value} />
          {isMoney && (column.kind === "average" ? metrics.partialStockCost : column.kind === "sales" && metrics.partialSalesCost) &&
            <span className="turnover-stock-note" title="Только по известным стоимостям. Пропуски не считаются нулями; дни оборота не рассчитаны."> Неполная сумма</span>}
          {isMoney && column.kind === "average" && value !== null && metrics.stockCostFromEntry &&
            <span className="turnover-stock-note" title="В стоимости запаса учтена цена проведённого оприходования. Она не используется для оценки продаж.">по оприходованию</span>}
        </td>);
    }
  }
  return <>
    {only === "money" && <td colSpan={start} />}
    {cells}
    {only === "quantity" && <td colSpan={COST_COLUMNS.length} className="turnover-money" />}
  </>;
}

const ProductRows = memo(function ProductRows({ rows, start, end, columns, periodDays, tableId, sectionHeaders }: {
  rows: readonly TurnoverPreviewRow[]; start: number; end: number; columns: readonly GridColumn[]; periodDays: number;
  tableId: string; sectionHeaders: string;
}) {
  const products = [];
  for (let index = start; index < end; index++) {
    const row = rows[index];
    const rowId = `${tableId}-r${index}`;
    const unit = hasKnownTurnoverUnit(row.unit) ? turnoverUnitDisplayName(row.unit) : "";
    products.push(<tr key={row.key}>
      <th id={rowId} headers={sectionHeaders} scope="row" className="turnover-preview-product">{row.name}
        {unit && <span className="turnover-preview-unit">{unit}</span>}
        {row.idleStock && <span className="turnover-stock-note" title={IDLE_STOCK_NOTE}>
          {TURNOVER_IDLE_LABEL}{row.closingQty !== null && ` · остаток ${STOCK_FORMAT.format(row.closingQty)}${unit ? ` ${unit}` : ""}`}
        </span>}
      </th>
      <StandardMetricCells metrics={row} columns={columns} periodDays={periodDays} rowHeaders={`${sectionHeaders} ${rowId}`} />
    </tr>);
  }
  return <>{products}</>;
});

const TotalRows = memo(function TotalRows({ id, label, total, byUnit, columns, periodDays, unitLabels, parentHeaders, storeSubtotal }: {
  id: string; label: string; total: DisplayTotal; byUnit: readonly (DisplayTotal & { unitKey: string })[];
  columns: readonly GridColumn[]; periodDays: number; unitLabels: ReadonlyMap<string, string>;
  parentHeaders?: string; storeSubtotal?: boolean;
}) {
  // A homogeneous scope sends its sole quantity total in total, not in byUnit.
  const singleUnit = byUnit.length ? null : total.unit;
  const singleUnitKey = total.daily[0]?.unitKey;

  function renderRow(basis: GridColumn["basis"], key: string, unit: string, metrics: StandardMetrics, index: number) {
    const rowId = `${id}-${index}`;
    const rowHeaders = parentHeaders ? `${parentHeaders} ${rowId}` : rowId;
    return <tr key={key} className={`turnover-overall-total turnover-${basis}-total`}
      data-turnover-boundary={storeSubtotal && index === 0 ? "subtotal" : undefined}>
      <th id={rowId} headers={parentHeaders} scope="row">{label}, {unit}</th>
      <StandardMetricCells metrics={metrics} columns={columns} periodDays={periodDays} rowHeaders={rowHeaders} only={basis} />
    </tr>;
  }

  return <>
    {byUnit.length ? byUnit.map((unit, index) => renderRow("quantity", `unit:${unit.unitKey}`,
      unitLabels.get(unit.unitKey) ?? turnoverUnitDisplayName(unit.unit, unit.unitKey), unit, index))
      : singleUnit !== null && renderRow("quantity", `unit:${singleUnitKey ?? singleUnit}`,
        (singleUnitKey ? unitLabels.get(singleUnitKey) : undefined) ?? turnoverUnitDisplayName(singleUnit, singleUnitKey), total, 0)}
    {renderRow("money", "money", "₸", total, byUnit.length || Number(singleUnit !== null))}
  </>;
});

function CategoryTotals({ rows, start, end, days, ...props }: {
  rows: readonly TurnoverPreviewRow[]; start: number; end: number; days: readonly string[];
} & Pick<Parameters<typeof TotalRows>[0], "id" | "columns" | "unitLabels" | "parentHeaders">) {
  const totals = useMemo(() => categoryPreviewTotals(rows, start, end, days), [rows, start, end, days]);
  return <TotalRows {...props} {...totals} label="ИТОГО по категории" periodDays={days.length} />;
}

function previewNotices(report: TurnoverPreview) {
  const includeIncomplete = Boolean(report.params.includeIncomplete);
  const excludedIncompleteRows = report.excludedIncompleteRows ?? 0;
  const hasUnlabelledQuantityTotal = report.rows.length > 0 && (
    (report.totals.overall.unit === null && !report.totals.byUnit.length) ||
    report.totals.byStore.some(({ total, byUnit }) => total.unit === null && !byUnit.length)
  );
  const notices = [
    ...(report.coverage.requestedTo
      ? [`Период сокращён: по ${previewDate(report.params.to)} вместо ${previewDate(report.coverage.requestedTo)}.`] : []),
    ...(!includeIncomplete && excludedIncompleteRows > 0
      ? [`Исключено строк без полного расчёта: ${formatNumber(excludedIncompleteRows)}.`] : []),
    ...(includeIncomplete && report.rows.some((row) => !includeTurnoverRow(row, report.params))
      ? ["Включены строки без полного расчёта."] : []),
    ...(report.coverage.missingStockDates.length ? [
      `Нет дневных снимков остатков: ${formatNumber(report.coverage.missingStockDates.length)} из ${formatNumber(report.coverage.expectedDays)}.`
    ] : []),
    ...(hasUnlabelledQuantityTotal ? ["Количественный итог недоступен: разные или неизвестные единицы."] : [])
  ];
  // Keep warnings about visible figures; the analytical endpoint also describes orders and comparisons.
  const warnings = report.warnings.filter((warning) => /^(Нельзя подтвердить отсутствие|Фильтрам не соответствуют|Нет снимка точно|Не во все дни выбранного периода|В части дней есть проведённые чеки|У части SKU нет подтверждённой|Часть денежных показателей недоступна|Итоги исходной выборки не показаны)/.test(warning));
  const empty = excludedIncompleteRows > 0 && !includeIncomplete
    ? "Все строки по выбранным условиям исключены: нет полного расчёта. Закройте отчёт и измените параметры, чтобы включить такие строки."
    : "По выбранным условиям товаров нет. Закройте отчёт и измените параметры.";
  return { notices, warnings, empty };
}

export function TurnoverPreviewTable({ report: source, open = true }: { report: TurnoverPreview; open?: boolean }) {
  const report = useMemo(() => completeTurnoverReport(source), [source]);
  const [view, setView] = useState<TableView>({ report, expanded: EMPTY_EXPANSION, showDays: false, filters: EMPTY_FILTERS });
  const [filtersOpen, setFiltersOpen] = useState(false);
  if (view.report !== report) setView({ report, expanded: EMPTY_EXPANSION, showDays: false, filters: EMPTY_FILTERS });
  const { showDays, filters } = view;
  const filterCount = countFilters(filters);
  const tableId = useId();
  const filterId = `${tableId}-filters`;
  const days = useMemo(() => turnoverStandardDates(report.params.from, report.params.to), [report.params.from, report.params.to]);
  const columns = useMemo<GridColumn[]>(() => [
    ...turnoverStandardColumns(showDays ? days : []).map((column, i) => ({
      column, basis: "quantity" as const, id: `${tableId}-c${i}`,
      label: column.kind === "day" && column.half ? `${column.label} ½` : column.label,
      key: column.kind === "day" ? `${column.date}:${column.half}` : column.kind
    })),
    ...COST_COLUMNS.map(column => ({
      column, basis: "money" as const, id: `${tableId}-cost-${column.kind}`, key: `cost-${column.kind}`,
      label: column.label, title: column.title
    }))
  ], [showDays, days, tableId]);
  const columnCount = columns.length + 1;
  const splitStores = report.params.profile !== "sample";
  const original = useMemo(() => categoryIndex(report.rows, splitStores), [report.rows, splitStores]);
  const rows = useMemo(() => {
    if (!filterCount) return report.rows;
    const search = filters.search.trim().toLocaleLowerCase("ru");
    const minimum = filters.minimum ? Number(filters.minimum) : null;
    return report.rows.filter(row => (!filters.idle || row.idleStock)
      && (!filters.unit || previewUnitKey(row) === filters.unit)
      && (minimum === null || (row.averageQty !== null && row.averageQty >= minimum))
      && (!search || row.name.toLocaleLowerCase("ru").includes(search) || row.article?.toLocaleLowerCase("ru").includes(search)
        || row.sku?.toLocaleLowerCase("ru").includes(search)));
  }, [filterCount, filters, report.rows]);
  const index = useMemo(() => rows === report.rows ? original : categoryIndex(rows, splitStores), [rows, report.rows, original, splitStores]);
  const expanded = useMemo(() => view.expanded ?? new Set(index.byKey.keys()), [view.expanded, index]);
  const storeTotals = useMemo(() => {
    const totals = new Map(report.totals.byStore.map(total => [total.storeKey, total]));
    if (report === source) for (const { key, categories } of original.stores) {
      const entry = totals.get(key);
      if (!entry) continue;
      const { total } = entry;
      const money = previewMoneyTotals(report.rows, categories[0].start, categories.at(-1)!.end, days, total);
      if (money !== total) totals.set(key, { ...entry, total: { ...total, ...money,
        periodSales: { ...total.periodSales, ...money.periodSales } } });
    }
    return totals;
  }, [report, source, original, days]);
  const overallTotal = useMemo(() => {
    const total = report.totals.overall;
    if (report !== source || !report.rows.length) return total;
    const money = previewMoneyTotals(report.rows, 0, report.rows.length, days, total);
    return money === total ? total : { ...total, ...money, periodSales: { ...total.periodSales, ...money.periodSales } };
  }, [report, source, days]);
  const unitLabels = useMemo(() => turnoverUnitLabels(report.totals.byUnit), [report.totals.byUnit]);
  const filterUnits = useMemo(() => {
    if (!filtersOpen) return [];
    const units = new Map<string, string>();
    for (const row of report.rows) {
      const key = previewUnitKey(row);
      if (key !== null && !units.has(key)) units.set(key, row.unit);
    }
    return [...turnoverUnitLabels([...units].map(([unitKey, unit]) => ({ unitKey, unit })))].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  }, [filtersOpen, report.rows]);
  const { notices, warnings, empty } = useMemo(() => previewNotices(report), [report]);
  const openedRows = useMemo(() => {
    let count = 0;
    for (const { categories } of index.stores) {
      for (const { key, start, end } of categories) if (expanded.has(key)) count += end - start;
    }
    return count;
  }, [index, expanded]);
  const virtualized = openedRows * columnCount > VIRTUAL_CELL_LIMIT;
  const { viewport, table, context, visibleBlocks, blockHeights, jumpToStore, jumpToCategory, anchorCategory, releaseAnchor, scrollToStart } = useTurnoverPreviewViewport({
    open, rows, expanded, showDays, virtualized
  });

  const pinned = context.groupStart === undefined ? undefined : index.byStart.get(context.groupStart);

  function categoryToggle(category: CategoryRange, sticky = false) {
    const isExpanded = expanded.has(category.key);
    const sourceId = `${tableId}-toggle${category.start}`;
    return <div className="turnover-category-heading"><button type="button" className="turnover-group-toggle" id={sticky ? undefined : sourceId}
      aria-expanded={isExpanded} onClick={event => {
        const trigger = event.currentTarget;
        const source = sticky ? document.getElementById(sourceId) : trigger;
        if (!(source instanceof HTMLButtonElement)) return;
        anchorCategory(source, trigger);
        const next = new Set(expanded);
        if (isExpanded) next.delete(category.key); else next.add(category.key);
        setView({ ...view, expanded: next });
      }}>
      <span className="turnover-toggle-content"><ChevronRight size={16} aria-hidden="true" />
        <span className="turnover-section-label">{category.label}</span>
        <span className="turnover-group-count">{category.countLabel}</span>
      </span>
    </button>
    <button type="button" className="turnover-category-jump" id={sticky ? undefined : `${tableId}-down${category.start}`}
      data-store-heading={category.storeStart === undefined ? undefined : `${tableId}-s${category.storeStart}`}
      aria-label="К концу категории" title="К концу категории" onClick={() => {
        if (!isExpanded) setView({ ...view, expanded: new Set(expanded).add(category.key) });
        jumpToCategory(`${tableId}-up${category.start}`);
      }}><ArrowDownToLine size={16} aria-hidden="true" /></button></div>;
  }

  function setFilters(next: PreviewFilters) {
    setView({ ...view, filters: next, expanded: countFilters(next) ? null : EMPTY_EXPANSION });
  }

  function expandAll() {
    releaseAnchor();
    const next = new Set<string>();
    for (const { categories } of index.stores) for (const { key } of categories) next.add(key);
    setView({ ...view, expanded: next });
  }

  function collapseAll() {
    scrollToStart();
    setView({ ...view, expanded: EMPTY_EXPANSION });
  }

  function renderProducts({ start, end }: CategoryRange, sectionHeaders: string) {
    const props = { rows, columns, periodDays: days.length, tableId, sectionHeaders };
    if (!virtualized) return <tbody><ProductRows {...props} start={start} end={end} /></tbody>;
    const blocks = [];
    for (let blockStart = start; blockStart < end; blockStart += PRODUCT_BLOCK_SIZE) {
      const blockEnd = Math.min(end, blockStart + PRODUCT_BLOCK_SIZE);
      const visible = visibleBlocks.has(blockStart);
      blocks.push(<tbody key={blockStart} data-turnover-block={blockStart} data-turnover-live={visible ? "" : undefined}
        aria-hidden={visible ? undefined : true}>
        {visible ? <ProductRows {...props} start={blockStart} end={blockEnd} />
          : <tr className="turnover-preview-placeholder"><td colSpan={columnCount}
            style={{ height: blockHeights?.get(blockStart) ?? `calc(${blockEnd - blockStart} * var(--turnover-row-height))` }} /></tr>}
      </tbody>);
    }
    return blocks;
  }

  return <section className="turnover-preview-results" aria-label="Результаты отчёта">
    <header className="turnover-preview-toolbar">
      <p className="turnover-note">{splitStores ? "По магазинам" : "Вся сеть"}
        {filterCount ? ` · Показано ${formatNumber(rows.length)} из ${formatNumber(report.rows.length)} · итоги по исходному отчёту`
          : ` · строк: ${formatNumber(report.rows.length)}`}
        {report.totals.byUnit.length > 0 && " · Суммы в ₸ — по всем единицам"}</p>
      {splitStores && index.stores.length > 1 && <select className="turnover-store-jump" aria-label="Перейти к магазину"
        aria-controls={tableId} defaultValue="" onChange={event => jumpToStore(event.target.value)}
        onBlur={event => { event.currentTarget.value = ""; }}>
        <option disabled value="">Перейти к магазину</option>
        {index.stores.map(({ label, categories }, i) => {
          const id = `${tableId}-s${categories[0].start}`;
          return <option key={id} value={id}>{i + 1}. {label}</option>;
        })}
      </select>}
      <div className="turnover-preview-controls">
        <button type="button" className="turnover-button" disabled={expanded.size === index.byKey.size} onClick={expandAll}>Раскрыть всё</button>
        <button type="button" className="turnover-button" disabled={expanded.size === 0} onClick={collapseAll}>Свернуть всё</button>
        {report.rows.length ? <button type="button" className="turnover-button" aria-expanded={showDays} aria-controls={tableId}
          onClick={() => setView({ ...view, showDays: !showDays })}>
          {showDays ? "Скрыть дни" : `Показать дни (${formatNumber(days.length)})`}
        </button> : null}
        {report.rows.length ? <button type="button" className="turnover-button" aria-expanded={filtersOpen}
          aria-controls={filterId} onClick={() => setFiltersOpen(!filtersOpen)}>
          Фильтры{filterCount ? ` · ${filterCount}` : ""}
        </button> : null}
      </div>
    </header>
    {filtersOpen ? <div className="turnover-preview-filters" id={filterId}>
      <label className="turnover-field"><span>Товар или артикул</span>
        <input type="search" value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} />
      </label>
      <label className="turnover-field"><span>Единица измерения</span>
        <select value={filters.unit} onChange={event => setFilters({ ...filters, unit: event.target.value })}>
          <option value="">Все единицы</option>
          {filterUnits.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="turnover-field"><span>Средний запас от</span>
        <input type="number" min="0" step="any" value={filters.minimum}
          onChange={event => setFilters({ ...filters, minimum: event.target.value })} />
      </label>
      <label className="turnover-check"><input type="checkbox" checked={filters.idle}
        onChange={event => setFilters({ ...filters, idle: event.target.checked })} /><span>Без движения</span></label>
      {filterCount ? <button type="button" className="turnover-button turnover-subtle" onClick={() => setFilters(EMPTY_FILTERS)}>
        Сбросить фильтры
      </button> : null}
    </div> : null}
    {notices.length || warnings.length ? <div className="turnover-preview-notices">
      {notices.length ? <p className="turnover-note" role="status">{notices.join(" ")}</p> : null}
      {warnings.length ? <details className="turnover-preview-warnings">
        <summary>Предупреждения ({formatNumber(warnings.length)})</summary>
        <ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </details> : null}
    </div> : null}
    <div ref={viewport} className="turnover-preview-scroll" role="region" aria-label="Таблица оборачиваемости" tabIndex={0}
      onWheelCapture={releaseAnchor} onPointerDownCapture={releaseAnchor} onKeyDownCapture={releaseAnchor}>
      <div className="turnover-preview-sticky">
        {context.store ? <div className="turnover-preview-store" aria-hidden="true"><span className="turnover-section-label">{context.store}</span></div> : null}
        {pinned ? <div className="turnover-preview-group">{categoryToggle(pinned, true)}</div> : null}
      </div>
      <table ref={table} id={tableId} className={`turnover-preview-table${splitStores ? " turnover-by-store" : ""}`}
        style={{ "--turnover-metric-count": FIXED_COLUMNS, "--turnover-day-column-count": columns.length - FIXED_COLUMNS } as CSSProperties}>
        <caption className="turnover-visually-hidden">Оборачиваемость: количество в единицах товара и стоимость в тенге</caption>
        <colgroup>
          <col className="turnover-preview-product-column" />
          {columns.map(({ key, column }) => <col key={key} className={column.kind === "day" ? "turnover-preview-day-column" : "turnover-preview-metric-column"} />)}
        </colgroup>
        <thead><tr>
          <th scope="col">Номенклатура</th>
          {columns.map(({ key, label, column, id, basis, title }) => <th key={key} id={id} scope="col" title={title}
            className={basis === "money" ? "turnover-money" : column.kind === "day" ? "turnover-preview-date" : undefined}>{label}</th>)}
        </tr></thead>
        {index.stores.map(({ key, label, categories }) => {
          const subtotal = splitStores ? storeTotals.get(key) : undefined;
          const storeId = `${tableId}-s${categories[0].start}`;
          return <Fragment key={key === null ? "null" : `store:${key}`}>
            {splitStores ? <tbody><tr className="turnover-preview-store" data-turnover-boundary="store"><th id={storeId} scope="rowgroup" colSpan={columnCount}>
              <span className="turnover-section-label">{label}</span>
            </th></tr></tbody> : null}
            {categories.map((category) => {
              const isExpanded = expanded.has(category.key);
              const groupId = `${tableId}-g${category.start}`;
              const sectionHeaders = splitStores ? `${storeId} ${groupId}` : groupId;
              const allRows = original.byKey.get(category.key)!;
              return <Fragment key={category.key}>
                <tbody><tr className="turnover-preview-group" data-turnover-boundary="group" data-group-start={category.start}><th id={groupId} abbr={category.label} scope="rowgroup" colSpan={columnCount}>
                  {categoryToggle(category)}
                </th></tr></tbody>
                {isExpanded ? <>
                  {renderProducts(category, sectionHeaders)}
                  <tbody>
                    <tr className="turnover-category-return" data-turnover-boundary="category-total"><td colSpan={columnCount}>
                      <div className="turnover-category-heading"><button type="button" className="turnover-category-jump"
                        id={`${tableId}-up${category.start}`} data-store-heading={splitStores ? storeId : undefined}
                        aria-label="К началу категории" title="К началу категории"
                        onClick={() => jumpToCategory(`${tableId}-down${category.start}`)}>
                        <ArrowUpToLine size={16} aria-hidden="true" />
                      </button></div>
                    </td></tr>
                    <CategoryTotals id={`${groupId}-total`} rows={report.rows} start={allRows.start} end={allRows.end} days={days}
                      columns={columns} unitLabels={unitLabels} parentHeaders={sectionHeaders} />
                  </tbody>
                </> : null}
              </Fragment>;
            })}
            {subtotal ? <tbody><TotalRows id={`${storeId}-total`} label="ИТОГО по магазину" total={subtotal.total} byUnit={subtotal.byUnit}
              columns={columns} periodDays={days.length} unitLabels={unitLabels} parentHeaders={storeId} storeSubtotal /></tbody> : null}
          </Fragment>;
        })}
        {!rows.length ? <tbody><tr><td colSpan={columnCount} className="turnover-preview-empty">
          <span>{filterCount ? "Нет товаров по фильтрам просмотра." : empty}</span>
        </td></tr></tbody> : null}
        {report.rows.length ? <tfoot aria-label="Итог по всему отбору" data-turnover-boundary="overall">
          <TotalRows id={`${tableId}-total`} label="ИТОГО по всему отбору" total={overallTotal} byUnit={report.totals.byUnit}
            columns={columns} periodDays={days.length} unitLabels={unitLabels} />
        </tfoot> : null}
      </table>
    </div>
  </section>;
}
