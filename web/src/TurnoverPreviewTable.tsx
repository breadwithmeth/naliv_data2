import { Fragment, useId, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowDownToLine, ArrowUpToLine, ChevronRight } from "lucide-react";
import type { TurnoverPreview } from "./api";
import { formatNumber } from "./format";
import { completeTurnoverReport } from "../../api/src/services/turnover-domain";
import { turnoverStandardColumns, turnoverStandardDates, turnoverUnitLabels } from "../../api/src/services/turnover-presentation";
import { previewExcessStockTotal, previewIdleTotals, previewMoneyTotals, previewUnitKey } from "../../api/src/services/turnover-scope-totals";
import { useTurnoverPreviewViewport } from "./useTurnoverPreviewViewport";
import { IdleBalanceCost } from "./turnover-preview/cells";
import {
  COST_COLUMNS, EMPTY_EXPANSION, EMPTY_FILTERS, FIXED_COLUMNS, IDLE_COST_LABEL, IDLE_PRIOR_NOTE, IDLE_PRIOR_WINDOWS, PROFIT_COLUMNS,
  IDLE_SHARE_NOTE, IDLE_UNCERTIFIED_NOTE, INDICATORS_LABEL, PRODUCT_BLOCK_SIZE, TOTALS_SHOWN, VIRTUAL_CELL_LIMIT
} from "./turnover-preview/constants";
import { categoryIndex, countFilters, idleScope, percent, previewNotices, priorCount, priorShare, scopePurchase } from "./turnover-preview/helpers";
import { TurnoverIndicatorsHelp } from "./turnover-preview/IndicatorsHelp";
import { IdleTotalRow, ProductRows, CategoryTotals, TotalRows } from "./turnover-preview/rows";
import { readTotalsStyle, readTotalsView, writeTotalsStyle, writeTotalsView } from "./turnover-preview/storage";
import type {
  CategoryRange, ExcessStock, GridColumn, IdleScope, PreviewFilters, PurchaseScope, TableView, TotalsView
} from "./turnover-preview/types";

export function TurnoverPreviewTable({ report: source, open = true }: { report: TurnoverPreview; open?: boolean }) {
  const report = useMemo(() => completeTurnoverReport(source), [source]);
  const [view, setView] = useState<TableView>({ report, expanded: null, showDays: false, filters: EMPTY_FILTERS });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [totalsView, setTotalsView] = useState(readTotalsView);
  const [totalsOpen, setTotalsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [totalsStyle, setTotalsStyle] = useState(readTotalsStyle);
  if (view.report !== report) setView({ report, expanded: null, showDays: false, filters: EMPTY_FILTERS });
  const { showDays, filters } = view;
  const filterCount = countFilters(filters);
  const tableId = useId();
  const filterId = `${tableId}-filters`;
  const totalsId = `${tableId}-totals`;
  const days = useMemo(() => turnoverStandardDates(report.params.from, report.params.to), [report.params.from, report.params.to]);
  const columns = useMemo<GridColumn[]>(() => {
    const standard = turnoverStandardColumns(showDays ? days : []).map((column, i): GridColumn => ({
      column, basis: "quantity", id: `${tableId}-c${i}`,
      label: column.kind === "day" && column.half ? `${column.label} ½` : column.label,
      key: column.kind === "day" ? `${column.date}:${column.half}` : column.kind
    }));
    const cost = (columns: typeof PROFIT_COLUMNS | typeof COST_COLUMNS) => columns.map((column): GridColumn => ({
      column, basis: "money", id: `${tableId}-cost-${column.kind}`, key: `cost-${column.kind}`, label: column.label, title: column.title
    }));
    const sold = standard.find(({ column }) => column.kind === "sales")!;
    return [sold, ...cost(PROFIT_COLUMNS), ...standard.filter(column => column !== sold), ...cost(COST_COLUMNS)];
  }, [showDays, days, tableId]);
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
  const excessTotals = useMemo(() => {
    const stores = new Map<string | null, ExcessStock>();
    if (splitStores) for (const { key, categories } of original.stores) {
      stores.set(key, previewExcessStockTotal(report.rows, categories[0].start, categories.at(-1)!.end, days));
    }
    return { stores, overall: previewExcessStockTotal(report.rows, 0, report.rows.length, days) };
  }, [splitStores, original, report.rows, days]);
  const idleCertified = report.idleStockCertified === true;
  const idleOn = idleCertified && totalsView.idle;
  const windows = report.idleWindows;
  const idleStores = useMemo(() => {
    const totals = new Map<string | null, IdleScope>();
    if (idleCertified) for (const { key, categories } of original.stores) {
      totals.set(key, idleScope(report.rows, categories[0].start, categories.at(-1)!.end, windows));
    }
    return totals;
  }, [idleCertified, original, report.rows, windows]);
  const idleOverall = useMemo(
    () => idleCertified && report.rows.length ? idleScope(report.rows, 0, report.rows.length, windows) : null,
    [idleCertified, report.rows, windows]);
  const purchaseTotalsByScope = useMemo(() => {
    const stores = new Map<string | null, PurchaseScope>();
    if (splitStores) for (const { key, categories } of original.stores) {
      stores.set(key, scopePurchase(report.rows, categories[0].start, categories.at(-1)!.end));
    }
    return { stores, overall: scopePurchase(report.rows, 0, report.rows.length) };
  }, [splitStores, original, report.rows]);
  // The header percentage always comes from the original category rows, never from the preview filter.
  const categoryShares = useMemo(() => {
    const shares = new Map<string, string>();
    // Every category shows ТБД; without a certified load it is labelled unconfirmed rather than hidden.
    for (const [key, { start, end }] of original.byKey) {
      const { share } = previewIdleTotals(report.rows, start, end);
      shares.set(key, ` · ТБД ${percent(share)}${idleCertified ? "" : " (не подтверждён)"}`);
    }
    return shares;
  }, [idleCertified, original, report.rows]);
  // Only options shown in the panel count, so «скрыто» can always be cleared there.
  const hiddenTotals = (Object.entries(totalsView) as [keyof TotalsView, boolean][])
    .filter(([key, shown]) => !shown && (key !== "store" || splitStores)).length;
  const totalsLayout = `${Object.values(totalsView).join()}:${idleCertified}:${totalsStyle}`;
  const multiStore = splitStores && original.stores.length > 1;
  const idleNoun = multiStore ? "позиций (магазин × SKU)" : "SKU";
  function changeTotals(next: TotalsView) {
    setTotalsView(next);
    writeTotalsView(next);
  }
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
    open, rows, expanded, showDays, virtualized, totalsLayout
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
        <span className="turnover-group-count">{category.countLabel}{categoryShares.get(category.key)}</span>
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
    setView({ ...view, filters: next, expanded: null });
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
    const props = { rows, columns, days, tableId, sectionHeaders };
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
        {report.rows.length ? <button type="button" className="turnover-button" aria-expanded={totalsOpen}
          aria-controls={totalsId} onClick={() => setTotalsOpen(!totalsOpen)}>
          Итоги{hiddenTotals ? ` · скрыто ${hiddenTotals}` : ""}
        </button> : null}
        <button type="button" className="turnover-button" aria-haspopup="dialog"
          onClick={event => { event.currentTarget.focus({ preventScroll: true }); setHelpOpen(true); }}>
          {INDICATORS_LABEL}
        </button>
      </div>
    </header>
    {open && helpOpen && <TurnoverIndicatorsHelp onClose={() => setHelpOpen(false)} />}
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
    {totalsOpen ? <div className="turnover-preview-filters turnover-totals-panel" id={totalsId} role="group" aria-label="Настройка итогов">
      <fieldset className="turnover-totals-group"><legend>Вид итогов</legend>
        {([["list", "Список"], ["blocks", "Блоки по уровням"]] as const).map(([key, label]) =>
          <label className="turnover-check" key={key}><input type="radio" name={`${totalsId}-style`} checked={totalsStyle === key}
            onChange={() => { setTotalsStyle(key); writeTotalsStyle(key); }} /><span>{label}</span></label>)}
      </fieldset>
      <fieldset className="turnover-totals-group"><legend>Где показывать итоги</legend>
        {([["category", "По категориям"], ...(splitStores ? [["store", "По магазинам"]] as const : []), ["overall", "По всему отбору"]] as const).map(([key, label]) =>
          <label className="turnover-check" key={key}><input type="checkbox" checked={totalsView[key]}
            onChange={event => changeTotals({ ...totalsView, [key]: event.target.checked })} /><span>{label}</span></label>)}
      </fieldset>
      <fieldset className="turnover-totals-group"><legend>Что показывать</legend>
        <label className="turnover-check"><input type="checkbox" checked={totalsView.units}
          onChange={event => changeTotals({ ...totalsView, units: event.target.checked })} /><span>Единицы измерения</span></label>
        <label className="turnover-check"><input type="checkbox" checked={totalsView.money}
          onChange={event => changeTotals({ ...totalsView, money: event.target.checked })} /><span>Деньги, ₸</span></label>
        <label className="turnover-check" title={idleCertified ? IDLE_SHARE_NOTE : IDLE_UNCERTIFIED_NOTE}>
          <input type="checkbox" checked={totalsView.idle} disabled={!idleCertified}
            onChange={event => changeTotals({ ...totalsView, idle: event.target.checked })} /><span>Товары без движения (ТБД)</span></label>
      </fieldset>
      {hiddenTotals ? <button type="button" className="turnover-button turnover-subtle" onClick={() => changeTotals(TOTALS_SHOWN)}>
        Показать все итоги
      </button> : null}
    </div> : null}
    {report.rows.length && totalsView.idle ? idleOverall ? <details className="turnover-idle-summary">
      <summary title={IDLE_SHARE_NOTE}>
        <strong>ТБД {percent(idleOverall.share)}</strong> · без движения {formatNumber(idleOverall.idle)} из {formatNumber(idleOverall.skus)} {idleNoun}
        {" · "}<span title={IDLE_PRIOR_NOTE}>{IDLE_PRIOR_WINDOWS.map(([key, label]) => `${label} ${priorShare(idleOverall.prior[key])}`).join(" · ")}</span>
        {" · сумма остатков "}<IdleBalanceCost totals={idleOverall} currency=" ₸" />
        {!report.params.includeIncomplete && (report.excludedIncompleteRows ?? 0) > 0
          ? <small> · без учёта {formatNumber(report.excludedIncompleteRows!)} строк без полного расчёта (включаются в параметрах отчёта)</small> : null}
        {multiStore ? <small> · по магазинам ▾</small> : null}
      </summary>
      {multiStore ? <div className="turnover-idle-scroll" role="region" aria-label="ТБД по магазинам, таблица" tabIndex={0}><table className="turnover-idle-table">
        <caption className="turnover-visually-hidden">ТБД по магазинам</caption>
        <thead><tr><th scope="col">Магазин</th><th scope="col">Без движения</th><th scope="col">Всего SKU</th><th scope="col">ТБД</th>
          <th scope="col">ТБД, прошлый месяц</th><th scope="col">ТБД, прошлый квартал</th>
          <th scope="col">{IDLE_COST_LABEL}</th></tr></thead>
        <tbody>{original.stores.map(({ key, label }) => {
          const totals = idleStores.get(key);
          const shownStart = index.stores.find(store => store.key === key)?.categories[0].start;
          return totals ? <tr key={key === null ? "null" : `store:${key}`}>
            <th scope="row">{shownStart === undefined ? label
              : <button type="button" className="turnover-idle-jump" onClick={() => jumpToStore(`${tableId}-s${shownStart}`)}>{label}</button>}</th>
            <td>{formatNumber(totals.idle)}</td><td>{formatNumber(totals.skus)}</td><td><strong>{percent(totals.share)}</strong></td>
            <td>{priorCount(totals.prior.month)}</td><td>{priorCount(totals.prior.quarter)}</td>
            <td><IdleBalanceCost totals={totals} /></td>
          </tr> : null;
        })}</tbody>
      </table></div> : null}
    </details> : report.idleStockCertified === false ? <p className="turnover-note" role="status">{IDLE_UNCERTIFIED_NOTE}</p> : null : null}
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
      <table ref={table} id={tableId} className={`turnover-preview-table${splitStores ? " turnover-by-store" : ""}${totalsStyle === "blocks" ? " turnover-totals-blocks" : ""}`}
        style={{ "--turnover-metric-count": FIXED_COLUMNS, "--turnover-day-column-count": columns.length - FIXED_COLUMNS } as CSSProperties}>
        <caption className="turnover-visually-hidden">Оборачиваемость: количество в единицах товара и стоимость в тенге</caption>
        <colgroup>
          <col className="turnover-preview-product-column" />
          {columns.map(({ key, column, basis }) => <col key={key} className={column.kind === "day" ? "turnover-preview-day-column"
            : basis === "money" && column.kind !== "purchaseQty" && column.kind !== "profit" ? "turnover-preview-money-column" : "turnover-preview-metric-column"} />)}
        </colgroup>
        <thead><tr>
          <th scope="col">Номенклатура</th>
          {columns.map(({ key, label, column, id, basis, title }) => <th key={key} id={id} scope="col" title={title}
            className={basis === "money" || column.kind === "sales" ? "turnover-money" : column.kind === "day" ? "turnover-preview-date" : undefined}>{label}</th>)}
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
                    {totalsView.category && (totalsView.units || totalsView.money || idleOn)
                      ? <CategoryTotals id={`${groupId}-total`} rows={report.rows} start={allRows.start} end={allRows.end} days={days}
                        columns={columns} unitLabels={unitLabels} parentHeaders={sectionHeaders} windows={windows}
                        showUnits={totalsView.units} showMoney={totalsView.money} idle={idleOn} /> : null}
                  </tbody>
                </> : null}
              </Fragment>;
            })}
            {splitStores && totalsView.store && (subtotal ? totalsView.units || totalsView.money || idleOn : idleOn && idleStores.has(key))
              ? <tbody>{subtotal
                ? <TotalRows id={`${storeId}-total`} label="ИТОГО по магазину" idleLabel="ТБД по магазину" level="store"
                  total={subtotal.total} byUnit={subtotal.byUnit} columns={columns} periodDays={days.length}
                  unitLabels={unitLabels} parentHeaders={storeId} storeSubtotal
                  excess={excessTotals.stores.get(key)} purchase={purchaseTotalsByScope.stores.get(key)!}
                  showUnits={totalsView.units} showMoney={totalsView.money} idle={idleOn ? idleStores.get(key) ?? null : null} idleNoun="SKU" />
                : <IdleTotalRow id={`${storeId}-total-0`} label="ТБД по магазину" noun="SKU" totals={idleStores.get(key)!}
                  columnCount={columnCount} unitLabels={unitLabels} parentHeaders={storeId} boundary />}</tbody> : null}
          </Fragment>;
        })}
        {!rows.length ? <tbody><tr><td colSpan={columnCount} className="turnover-preview-empty">
          <span>{filterCount ? "Нет товаров по фильтрам просмотра." : empty}</span>
        </td></tr></tbody> : null}
        {report.rows.length && totalsView.overall && (totalsView.units || totalsView.money || idleOn) ? <tfoot aria-label="Итог по всему отбору" data-turnover-boundary="overall">
          <TotalRows id={`${tableId}-total`} label="ИТОГО по всему отбору" idleLabel="ТБД по всему отбору" level="overall"
            total={overallTotal} byUnit={report.totals.byUnit} columns={columns} periodDays={days.length} unitLabels={unitLabels}
            excess={excessTotals.overall} purchase={purchaseTotalsByScope.overall}
            showUnits={totalsView.units} showMoney={totalsView.money} idle={idleOn ? idleOverall : null} idleNoun={idleNoun} />
        </tfoot> : null}
      </table>
    </div>
  </section>;
}
