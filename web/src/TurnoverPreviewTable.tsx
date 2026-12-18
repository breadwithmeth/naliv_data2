import { Fragment, memo, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowDownToLine, ArrowUpToLine, ChevronRight } from "lucide-react";
import type { TurnoverPreview, TurnoverPreviewRow } from "./api";
import { formatNumber } from "./format";
import { getTurnoverAmount } from "../../api/src/services/turnover-decimal";
import {
  completeTurnoverReport, hasKnownTurnoverUnit, includeTurnoverRow, turnoverCoefficientBand
} from "../../api/src/services/turnover-domain";
import {
  TURNOVER_IDLE_LABEL, turnoverStandardColumns, turnoverStandardDates, turnoverStandardDisplayValue,
  turnoverUnitDisplayName, turnoverUnitLabels
} from "../../api/src/services/turnover-presentation";
import type { TurnoverStandardColumn, TurnoverStandardMetrics } from "../../api/src/services/turnover-presentation";
import {
  categoryPreviewTotals, excessStockCost, idleWindowTotals, previewExcessStockTotal, previewIdleTotals, previewMoneyTotals,
  previewUnitKey, profitabilityTotal, purchaseTotals, rowProfitabilityPercent,
  type ExcessStockAmount, type IdleTotals, type IdleWindowKey, type IdleWindowTotals, type PreviewMoney, type ProfitabilityTotal,
  type PurchaseTotals
} from "../../api/src/services/turnover-scope-totals";
import type { TurnoverIdleWindows } from "../../api/src/services/turnover-types";
import { useTurnoverPreviewViewport } from "./useTurnoverPreviewViewport";

const COEFFICIENT_LABELS = { red: "Плохо", orange: "Средне", green: "Хорошо" } as const;
const METRIC_FORMAT = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const PROFIT_FORMAT = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const IDLE_NOT_CALCULATED = "не рассчитан";
const IDLE_PRIOR_NOTE = "ТБД за прошлый календарный месяц или квартал перед выбранным периодом. «не рассчитан» — данные того периода загружены не полностью или состояние части товаров не подтверждено.";
const PROFIT_NOTE = "(Себестоимость продаж − Закуп) / Закуп × 100. Если закупа за период не было — пусто";
const IDLE_PRIOR_WINDOWS = [["month", "за прошлый месяц"], ["quarter", "за прошлый квартал"]] as const;
const STOCK_FORMAT = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 20 });
const INDICATORS_LABEL = "Как считаются показатели";
const IDLE_COST_LABEL = "Сумма остатков товаров без движения, ₸";
const PARTIAL_COST_NOTE = "Только по известным стоимостям. Пропуски не считаются нулями.";
const IDLE_STOCK_NOTE = "Есть остаток на конец периода; за период не зарегистрированы продажи, возвраты покупателей и поступления от поставщиков.";
const IDLE_SHARE_NOTE = "ТБД — товары без движения: количество товаров без движения / (всего SKU / 100). Без движения: остаток на конец периода есть, а продаж, возвратов покупателей и поступлений за период нет.";
const IDLE_UNCERTIFIED_NOTE = "ТБД не подтверждён: за выбранный период не подтверждена полная загрузка розничных отчётов, чеков или поступлений, поэтому отсутствие движения доказать нельзя. Значение в заголовке категории ориентировочное.";
// Intl formats decimal strings without first casting them to binary floats.
const formatMetric = METRIC_FORMAT.format as (value: number | string) => string;
const formatQuantity = STOCK_FORMAT.format as (value: number | string) => string;
const VIRTUAL_CELL_LIMIT = 20_000;
const PRODUCT_BLOCK_SIZE = 32;
const EMPTY_EXPANSION: ReadonlySet<string> = new Set();
type StandardMetrics = TurnoverStandardMetrics & Pick<TurnoverPreviewRow, "idleStock" | "stockCostEstimated">
  & Pick<PreviewMoney, "partialStockCost" | "partialSalesCost">;
type DisplayTotal = StandardMetrics & { unit: string | null; daily: readonly { unitKey?: string; date: string; quantity: number | null; stockCost: number | null }[] };
const COST_COLUMNS = [
  { kind: "average", label: "Средний запас, ₸", title: "Средняя стоимость товарного запаса за период" },
  { kind: "sales", label: "Себестоимость продаж, ₸", title: "Стоимость продаж и возвратов, не розничная выручка" },
  { kind: "excess", label: "Излишек запаса, ₸", title: "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0" },
  { kind: "purchaseQty", label: "Закуп, шт", title: "Количество по проведённым поступлениям от поставщиков за период" },
  { kind: "purchaseCost", label: "Закуп, ₸", title: "Сумма по проведённым поступлениям от поставщиков за период, цена из строки поступления" },
  { kind: "profit", label: "Рентабельность, %", title: PROFIT_NOTE }
] as const;
const FIXED_COLUMNS = turnoverStandardColumns([]).length + COST_COLUMNS.length;
type GridColumn = { column: TurnoverStandardColumn | typeof COST_COLUMNS[number]; basis: "money" | "quantity"; label: string; key: string; id: string; title?: string };
/** What the three purchase cells of one table row show. `total` rows print an unknown value as «—»; product rows leave it blank. */
type PurchaseCells = {
  quantity: string | null; quantityPartial?: boolean; cost: string | null; costPartial?: boolean;
  profit: number | null; profitUnknown?: boolean; total: boolean;
};
type PurchaseScope = { totals: PurchaseTotals; profit: ProfitabilityTotal };
type PriorIdle = Record<IdleWindowKey, IdleWindowTotals & { shown: boolean }>;
type IdleScope = IdleTotals & { prior: PriorIdle };
type ExcessStock = ExcessStockAmount & { partial?: boolean };
type CategoryRange = { key: string; label: string; start: number; end: number; storeStart: number | undefined; countLabel: string };
type StoreSection = { key: string | null; label: string; categories: CategoryRange[] };

type PreviewFilters = { search: string; unit: string; minimum: string; idle: boolean };
const EMPTY_FILTERS: PreviewFilters = { search: "", unit: "", minimum: "", idle: false };
type TableView = { report: TurnoverPreview; expanded: ReadonlySet<string> | null; showDays: boolean; filters: PreviewFilters };

function countFilters({ search, unit, minimum, idle }: PreviewFilters) {
  return Number(Boolean(search.trim())) + Number(Boolean(unit)) + Number(Boolean(minimum)) + Number(idle);
}

type TotalsView = { category: boolean; store: boolean; overall: boolean; units: boolean; money: boolean; idle: boolean };
const TOTALS_SHOWN: TotalsView = { category: true, store: true, overall: true, units: true, money: true, idle: true };
const TOTALS_STORAGE_KEY = "turnover.preview.totals.v1";

function readTotalsView(): TotalsView {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(TOTALS_STORAGE_KEY) ?? "null");
    if (saved && typeof saved === "object") {
      const view = { ...TOTALS_SHOWN };
      for (const key of Object.keys(view) as (keyof TotalsView)[]) {
        const value = (saved as Record<string, unknown>)[key];
        if (typeof value === "boolean") view[key] = value;
      }
      return view;
    }
  } catch {
    // Unavailable or corrupt storage keeps every total visible.
  }
  return TOTALS_SHOWN;
}

function writeTotalsView(view: TotalsView) {
  try {
    globalThis.localStorage?.setItem(TOTALS_STORAGE_KEY, JSON.stringify(view));
  } catch {
    // The choice then lasts only for this page.
  }
}

type TotalsStyle = "list" | "blocks";
const TOTALS_STYLE_KEY = "turnover.preview.totals.style.v1";

function readTotalsStyle(): TotalsStyle {
  try {
    return globalThis.localStorage?.getItem(TOTALS_STYLE_KEY) === "blocks" ? "blocks" : "list";
  } catch {
    return "list";
  }
}

function writeTotalsStyle(style: TotalsStyle) {
  try {
    globalThis.localStorage?.setItem(TOTALS_STYLE_KEY, style);
  } catch {
    // The choice then lasts only for this page.
  }
}

function percent(value: number | null) {
  return value === null ? "—" : `${METRIC_FORMAT.format(value)} %`;
}

function rowPurchase(row: TurnoverPreviewRow, days: readonly string[]): PurchaseCells {
  const quantity = getTurnoverAmount(row, "purchaseQty");
  const cost = getTurnoverAmount(row, "purchaseCost");
  return { quantity: quantity?.toFixed() ?? null, cost: cost?.toFixed() ?? null,
    profit: rowProfitabilityPercent(row, days)?.toNumber() ?? null, total: false };
}

function scopePurchase(rows: readonly TurnoverPreviewRow[], start: number, end: number, days: readonly string[]): PurchaseScope {
  return { totals: purchaseTotals(rows, start, end), profit: profitabilityTotal(rows, start, end, days) };
}

/** Quantity total for one unit row; `unit` null means the scope has a single unit (its key may differ from the sales key). */
function totalPurchase({ totals, profit }: PurchaseScope, basis: GridColumn["basis"], unit: { key?: string; label: string } | null): PurchaseCells {
  if (basis === "quantity") {
    const entries = [...totals.byUnit];
    const entry = unit === null ? entries.length === 1 ? entries[0][1] : undefined
      : (unit.key === undefined ? undefined : totals.byUnit.get(unit.key))
        ?? entries.find(([, value]) => turnoverUnitDisplayName(value.unit) === unit.label)?.[1];
    return { quantity: entry?.quantity?.toFixed() ?? null, quantityPartial: entry?.partial, cost: null, profit: null, total: true };
  }
  return { quantity: null, cost: totals.cost?.toFixed() ?? null, costPartial: totals.partial,
    profit: profit.status === "ok" ? profit.value?.toNumber() ?? null : null, profitUnknown: profit.status === "partial", total: true };
}

function idleScope(rows: readonly TurnoverPreviewRow[], start: number, end: number, windows: TurnoverIdleWindows | undefined): IdleScope {
  const prior = (key: IdleWindowKey) => ({ ...idleWindowTotals(rows, start, end, key), shown: windows?.[key].certified === true });
  return { ...previewIdleTotals(rows, start, end), prior: { month: prior("month"), quarter: prior("quarter") } };
}

function priorShare(window: PriorIdle[IdleWindowKey]) {
  return window.shown && window.certified ? percent(window.share) : IDLE_NOT_CALCULATED;
}

function priorCount(window: PriorIdle[IdleWindowKey]) {
  return window.shown && window.certified
    ? `${formatNumber(window.idle)} из ${formatNumber(window.skus)} (${percent(window.share)})` : IDLE_NOT_CALCULATED;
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

function PreviewNumber<Value extends number | string>({ value, format = formatMetric }: {
  value: Value | null; format?: (value: Value) => string;
}) {
  return value !== null && (typeof value === "string" || Number.isFinite(value))
    ? <>{format(value)}</>
    : <span aria-label="Показатель не рассчитан" title="Показатель не рассчитан"><span aria-hidden="true">—</span><span className="turnover-visually-hidden">Показатель не рассчитан</span></span>;
}

function CoefficientCell({ value, headers }: { value: number | null; headers: string }) {
  const band = turnoverCoefficientBand(value);
  return <td headers={headers} className={`turnover-numeric${band ? ` turnover-coefficient-${band}` : ""}`}>
    <PreviewNumber value={value} />
    {band ? <span className="turnover-visually-hidden"> — {COEFFICIENT_LABELS[band]}</span> : null}
  </td>;
}

function PartialCostNote() {
  return <span className="turnover-stock-note" title={PARTIAL_COST_NOTE}> Неполная сумма</span>;
}

function IdlePrior({ prior }: { prior: PriorIdle }) {
  return <>{IDLE_PRIOR_WINDOWS.map(([key, label], index) =>
    <span key={key} title={IDLE_PRIOR_NOTE}>{index ? " · " : ""}{label} {priorShare(prior[key])}</span>)}</>;
}

function IdleBalanceCost({ totals, currency = "" }: { totals: IdleTotals; currency?: string }) {
  const value = totals.exact?.stockCost ?? totals.stockCost;
  return value === null ? <PreviewNumber value={null} /> : <>{formatMetric(value)}{currency}{totals.partialStockCost && <PartialCostNote />}</>;
}

function PurchaseCell({ kind, purchase, headers }: { kind: "purchaseQty" | "purchaseCost" | "profit"; purchase: PurchaseCells; headers: string }) {
  let content = null;
  if (kind === "purchaseQty") {
    content = purchase.quantity !== null ? <>{formatQuantity(purchase.quantity)}{purchase.quantityPartial && <PartialCostNote />}</>
      : purchase.total ? <PreviewNumber value={null} /> : null;
  } else if (kind === "purchaseCost") {
    content = purchase.cost !== null ? <>{formatMetric(purchase.cost)}{purchase.costPartial && <PartialCostNote />}</>
      : <PreviewNumber value={null} />;
  } else {
    content = purchase.profit !== null ? `${PROFIT_FORMAT.format(purchase.profit)} %` : purchase.profitUnknown ? <PreviewNumber value={null} /> : null;
  }
  return <td headers={headers} className="turnover-numeric turnover-money">{content}</td>;
}

function StandardMetricCells({ metrics, columns, periodDays, rowHeaders, only, excess, purchase }: {
  metrics: StandardMetrics; columns: readonly GridColumn[]; periodDays: number; rowHeaders: string; only?: GridColumn["basis"];
  excess?: ExcessStock; purchase?: PurchaseCells;
}) {
  const moneyStart = columns.length - COST_COLUMNS.length;
  const cells = [];
  let gap = 0;
  const flush = (end: number) => {
    if (!gap) return;
    const from = end - gap;
    cells.push(<td key={`gap${from}`} colSpan={gap} className={`${from >= moneyStart ? "turnover-money " : ""}turnover-total-gap`} />);
    gap = 0;
  };
  for (let index = 0; index < columns.length; index++) {
    const { column, basis, key, id } = columns[index];
    // Quantity rows show the standard columns and the purchase quantity; the money row shows the other cost columns.
    const applicable = only === undefined || (index < moneyStart ? only === "quantity"
      : column.kind === "purchaseQty" ? only === "quantity" : only === "money");
    if (!applicable) {
      gap++;
      continue;
    }
    flush(index);
    const headers = `${rowHeaders} ${id}`;
    const isMoney = basis === "money";
    if (column.kind === "purchaseQty" || column.kind === "purchaseCost" || column.kind === "profit") {
      cells.push(purchase ? <PurchaseCell key={key} kind={column.kind} purchase={purchase} headers={headers} />
        : <td key={key} headers={headers} className="turnover-numeric turnover-money" />);
      continue;
    }
    if (column.kind === "excess") {
      const value = excess?.value?.toFixed() ?? null;
      cells.push(<td key={key} headers={headers} className="turnover-numeric turnover-money">
        {value !== null || only === "money" ? <PreviewNumber value={value} /> : null}
        {excess?.partial && <PartialCostNote />}
      </td>);
      continue;
    }
    const value = turnoverStandardDisplayValue(metrics, column, basis, periodDays);
    if (!isMoney && column.kind === "turnoverDays" && value === null && metrics.idleStock) {
      cells.push(<td key={key} headers={headers} className="turnover-idle-label" title={IDLE_STOCK_NOTE}>{TURNOVER_IDLE_LABEL}</td>);
    } else {
      cells.push(column.kind === "coefficient"
        ? <CoefficientCell key={key} value={typeof value === "number" ? value : null} headers={headers} />
        : <td key={key} headers={headers} className={`turnover-numeric${isMoney ? " turnover-money" : column.kind === "day" ? " turnover-preview-day" : ""}`}>
          <PreviewNumber value={value} format={!isMoney && (column.kind === "day" || column.kind === "sales" || column.kind === "weighted")
            ? formatQuantity : formatMetric} />
          {isMoney && (column.kind === "average" ? metrics.partialStockCost : column.kind === "sales" && metrics.partialSalesCost) &&
            <PartialCostNote />}
          {isMoney && value !== null && (column.kind === "average" ? metrics.stockCostEstimated : column.kind === "sales" && metrics.periodSales.estimated) &&
            <span className="turnover-stock-note" title="Учётная цена недоступна. Для расчёта использованы закупочные цены или данные пересчёта; это не бухгалтерская себестоимость."> расчётная оценка</span>}
        </td>);
    }
  }
  flush(columns.length);
  return <>{cells}</>;
}

const ProductRows = memo(function ProductRows({ rows, start, end, columns, days, tableId, sectionHeaders }: {
  rows: readonly TurnoverPreviewRow[]; start: number; end: number; columns: readonly GridColumn[]; days: readonly string[];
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
          {TURNOVER_IDLE_LABEL}{row.closingQty !== null && ` · остаток ${formatQuantity(row.exact?.closingQty ?? row.closingQty)}${unit ? ` ${unit}` : ""}`}
        </span>}
      </th>
      <StandardMetricCells metrics={row} columns={columns} periodDays={days.length} rowHeaders={`${sectionHeaders} ${rowId}`}
        excess={excessStockCost(row, days)} purchase={rowPurchase(row, days)} />
    </tr>);
  }
  return <>{products}</>;
});

const IdleTotalRow = memo(function IdleTotalRow({ id, label, noun, totals, columnCount, unitLabels, parentHeaders, boundary }: {
  id: string; label: string; noun: string; totals: IdleScope; columnCount: number;
  unitLabels: ReadonlyMap<string, string>; parentHeaders?: string; boundary?: boolean;
}) {
  const stock = totals.byUnit.map(({ unitKey, unit, quantity, exact }) => {
    const value = exact?.quantity ?? quantity;
    return `${value === null ? "—" : formatQuantity(value)} ${unitLabels.get(unitKey) ?? turnoverUnitDisplayName(unit, unitKey)}`;
  });
  const idleCost = totals.exact?.stockCost ?? totals.stockCost;
  if (totals.unknownUnit) stock.push(`${formatNumber(totals.unknownUnit)} без единицы`);
  return <tr className="turnover-overall-total turnover-idle-total" data-turnover-boundary={boundary ? "subtotal" : undefined}>
    <th id={id} headers={parentHeaders} scope="row" colSpan={columnCount}>
      <div className="turnover-idle-content" title={IDLE_SHARE_NOTE}>
        <span className="turnover-idle-total-label">{label}</span>
        <strong className="turnover-idle-share">ТБД {percent(totals.share)}</strong>
        <span className="turnover-idle-prior"><IdlePrior prior={totals.prior} /></span>
        <span>без движения: {formatNumber(totals.idle)} из {formatNumber(totals.skus)} {noun}</span>
        {stock.length ? <span>остаток: {stock.join(" · ")}</span> : null}
        {idleCost !== null
          ? <span>{formatMetric(idleCost)} ₸{totals.partialStockCost ? <small className="turnover-stock-note"> Неполная сумма</small> : null}
            {totals.stockCostEstimated ? <small className="turnover-stock-note"> расчётная оценка</small> : null}</span>
          : totals.idle ? <span>стоимость не рассчитана</span> : null}
      </div>
    </th>
  </tr>;
});

const TotalRows = memo(function TotalRows({
  id, label, idleLabel, level, total, byUnit, columns, periodDays, unitLabels, parentHeaders, storeSubtotal,
  showUnits, showMoney, idle, idleNoun, excess, purchase
}: {
  id: string; label: string; idleLabel: string; level: "category" | "store" | "overall";
  total: DisplayTotal; byUnit: readonly (DisplayTotal & { unitKey: string })[];
  columns: readonly GridColumn[]; periodDays: number; unitLabels: ReadonlyMap<string, string>;
  parentHeaders?: string; storeSubtotal?: boolean;
  showUnits: boolean; showMoney: boolean; idle: IdleScope | null; idleNoun: string;
  excess?: ExcessStock; purchase: PurchaseScope;
}) {
  // A homogeneous scope sends its sole quantity total in total, not in byUnit.
  const singleUnit = byUnit.length ? null : total.unit;
  const singleUnitKey = total.daily[0]?.unitKey;
  let shown = 0;

  function renderRow(basis: GridColumn["basis"], key: string, unit: string, metrics: StandardMetrics, unitKey?: string | null) {
    const index = shown++;
    const rowId = `${id}-${index}`;
    const rowHeaders = parentHeaders ? `${parentHeaders} ${rowId}` : rowId;
    return <tr key={key} className={`turnover-overall-total turnover-total-${level} turnover-${basis}-total`}
      data-turnover-boundary={storeSubtotal && index === 0 ? "subtotal" : undefined}>
      <th id={rowId} headers={parentHeaders} scope="row">{label}, {unit}</th>
      <StandardMetricCells metrics={metrics} columns={columns} periodDays={periodDays} rowHeaders={rowHeaders} only={basis}
        excess={basis === "money" ? excess : undefined}
        purchase={totalPurchase(purchase, basis, unitKey === null ? null : { key: unitKey, label: unit })} />
    </tr>;
  }

  const quantityRows = !showUnits ? [] : byUnit.length
    ? byUnit.map(unit => renderRow("quantity", `unit:${unit.unitKey}`,
      unitLabels.get(unit.unitKey) ?? turnoverUnitDisplayName(unit.unit, unit.unitKey), unit, unit.unitKey))
    : singleUnit !== null
      ? [renderRow("quantity", `unit:${singleUnitKey ?? singleUnit}`,
        (singleUnitKey ? unitLabels.get(singleUnitKey) : undefined) ?? turnoverUnitDisplayName(singleUnit, singleUnitKey), total, null)]
      : [];
  const moneyRow = showMoney ? renderRow("money", "money", "₸", total) : null;
  const idleRow = idle ? <IdleTotalRow key="idle" id={`${id}-${shown}`} label={idleLabel} noun={idleNoun} totals={idle}
    columnCount={columns.length + 1} unitLabels={unitLabels} parentHeaders={parentHeaders} boundary={storeSubtotal && shown === 0} /> : null;
  return <>{quantityRows}{moneyRow}{idleRow}</>;
});

function CategoryTotals({ rows, start, end, days, idle, windows, ...props }: {
  rows: readonly TurnoverPreviewRow[]; start: number; end: number; days: readonly string[]; idle: boolean;
  windows: TurnoverIdleWindows | undefined;
} & Pick<Parameters<typeof TotalRows>[0], "id" | "columns" | "unitLabels" | "parentHeaders" | "showUnits" | "showMoney">) {
  const totals = useMemo(() => categoryPreviewTotals(rows, start, end, days), [rows, start, end, days]);
  const idleTotals = useMemo(() => idle ? idleScope(rows, start, end, windows) : null, [idle, rows, start, end, windows]);
  const purchase = useMemo(() => scopePurchase(rows, start, end, days), [rows, start, end, days]);
  const excess = useMemo(() => props.showMoney ? previewExcessStockTotal(rows, start, end, days) : undefined,
    [props.showMoney, rows, start, end, days]);
  return <TotalRows {...props} {...totals} level="category" label="ИТОГО по категории" idleLabel="ТБД по категории"
    idle={idleTotals} idleNoun="SKU" periodDays={days.length} excess={excess} purchase={purchase} />;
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

const INDICATOR_FORMULAS = [
  ["Сумма остатков за период", " = остаток первого дня / 2 + остатки всех промежуточных дней + остаток последнего дня / 2. Учитываются только положительные остатки."],
  ["Средний товарный запас", " = Сумма остатков за период / число дней с положительным остатком (первый и последний день считаются как половина дня). Если положительного остатка не было — 0."],
  ["Коэффициент оборачиваемости", " = Продажи за период / Средний товарный запас (в одной единице измерения). Цвет: меньше 2 — плохо, от 2 до 3 — средне, 3 и больше — хорошо."],
  ["Дни оборота", " = Дней в периоде / Коэффициент оборачиваемости."],
  ["Средний запас, ₸", " = то же, что средний товарный запас, но по стоимости ежедневных остатков."],
  ["Себестоимость продаж, ₸", " = себестоимость проданного товара за период минус себестоимость возвратов покупателей. Это не розничная выручка."],
  ["Излишек запаса, ₸", " = Остаток на конец периода, ₸ − Себестоимость продаж за период, ₸. Если получилось меньше нуля — 0. Это деньги в товаре, который при текущих продажах не продастся за такой же срок, как выбранный период."],
  ["Закуп, шт", " = количество товара по проведённым поступлениям от поставщиков за выбранный период. Берётся как записано в поступлении, в единице измерения товара. Если количество в какой-то строке поступления не указано, показатель не рассчитан."],
  ["Закуп, ₸", " = сумма по проведённым поступлениям от поставщиков за выбранный период; цена берётся из строки поступления. Если сумма в какой-то строке не указана, показатель не рассчитан, а в итогах стоит пометка «Неполная сумма»."],
  ["Рентабельность, %", " = (Себестоимость продаж − Закуп) / Закуп × 100. Если закупа за период не было — пусто. В итогах считается по суммам всех товаров группы, а не как среднее процентов. Результат может быть отрицательным."],
  ["Товары без движения", " = на конец периода есть остаток, а за период не было продаж, возвратов покупателей и поступлений от поставщиков."],
  ["Доля товаров без движения (ТБД)", " = Количество товаров без движения / (Общее количество товаров / 100). При разбивке по магазинам один товар в двух магазинах — две позиции."],
  ["Доля товаров без движения за прошлый календарный месяц и за прошлый квартал", " — то же правило, что и для выбранного периода, но для календарного месяца (квартала) перед ним. Например, для периода с 10 декабря: прошлый месяц — ноябрь, прошлый квартал — июль, август и сентябрь. Показывается как «не рассчитан», если данные этого месяца (квартала) загружены не полностью или состояние хотя бы одного товара подтвердить нельзя; это не ноль."],
  [IDLE_COST_LABEL, " = стоимость остатка на конец периода у всех товаров без движения"],
  ["Итоги", ": количество складывается только в одинаковых единицах измерения (штуки отдельно, литры отдельно, килограммы отдельно). Средний запас, ₸ в итогах считается по ежедневным суммам остатков всех товаров группы. Излишек запаса в итогах — сумма излишков товаров."],
  ["«Неполная сумма» / «Частично»", " — стоимость известна не для всех товаров или дней; показана сумма только по известным значениям."]
] as const;

function TurnoverIndicatorsHelp({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const surface = dialog.current!;
    surface.showModal();
    return () => { surface.close(); };
  }, []);
  return <dialog ref={dialog} className="turnover-indicators-help" aria-labelledby={heading}
    onCancel={event => event.stopPropagation()}
    onClose={event => {
      event.stopPropagation();
      if (!event.currentTarget.open) onClose();
    }}>
    <header className="turnover-dialog-header">
      <h2 id={heading}>{INDICATORS_LABEL}</h2>
      <button type="button" className="turnover-button" onClick={() => dialog.current?.close()}>Закрыть</button>
    </header>
    <ul tabIndex={0} aria-label="Формулы показателей">
      {INDICATOR_FORMULAS.map(([label, formula]) => <li key={label}><strong>{label}</strong>{formula}</li>)}
    </ul>
  </dialog>;
}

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
      stores.set(key, scopePurchase(report.rows, categories[0].start, categories.at(-1)!.end, days));
    }
    return { stores, overall: scopePurchase(report.rows, 0, report.rows.length, days) };
  }, [splitStores, original, report.rows, days]);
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
