import { turnoverCoefficientBand } from "../../../api/src/services/turnover-domain";
import { TURNOVER_IDLE_LABEL, turnoverStandardDisplayValue } from "../../../api/src/services/turnover-presentation";
import type { IdleTotals } from "../../../api/src/services/turnover-scope-totals";
import {
  COEFFICIENT_LABELS, COST_COLUMNS, IDLE_PRIOR_NOTE, IDLE_PRIOR_WINDOWS, IDLE_STOCK_NOTE, PARTIAL_COST_NOTE, PROFIT_FORMAT,
  formatMetric, formatQuantity
} from "./constants";
import { priorShare } from "./helpers";
import type { ExcessStock, GridColumn, PriorIdle, PurchaseCells, StandardMetrics } from "./types";

export function PreviewNumber<Value extends number | string>({ value, format = formatMetric }: {
  value: Value | null; format?: (value: Value) => string;
}) {
  return value !== null && (typeof value === "string" || Number.isFinite(value))
    ? <>{format(value)}</>
    : <span aria-label="Показатель не рассчитан" title="Показатель не рассчитан"><span aria-hidden="true">—</span><span className="turnover-visually-hidden">Показатель не рассчитан</span></span>;
}

export function CoefficientCell({ value, headers }: { value: number | null; headers: string }) {
  const band = turnoverCoefficientBand(value);
  return <td headers={headers} className={`turnover-numeric${band ? ` turnover-coefficient-${band}` : ""}`}>
    <PreviewNumber value={value} />
    {band ? <span className="turnover-visually-hidden"> — {COEFFICIENT_LABELS[band]}</span> : null}
  </td>;
}

export function PartialCostNote() {
  return <span className="turnover-stock-note" title={PARTIAL_COST_NOTE}> Неполная сумма</span>;
}

export function IdlePrior({ prior }: { prior: PriorIdle }) {
  return <>{IDLE_PRIOR_WINDOWS.map(([key, label], index) =>
    <span key={key} title={IDLE_PRIOR_NOTE}>{index ? " · " : ""}{label} {priorShare(prior[key])}</span>)}</>;
}

export function IdleBalanceCost({ totals, currency = "" }: { totals: IdleTotals; currency?: string }) {
  const value = totals.exact?.stockCost ?? totals.stockCost;
  return value === null ? <PreviewNumber value={null} /> : <>{formatMetric(value)}{currency}{totals.partialStockCost && <PartialCostNote />}</>;
}

export function PurchaseCell({ kind, purchase, headers }: { kind: "revenue" | "purchaseQty" | "purchaseCost" | "profit"; purchase: PurchaseCells; headers: string }) {
  let content = null;
  if (kind === "purchaseQty") {
    content = purchase.quantity !== null ? <>{formatQuantity(purchase.quantity)}{purchase.quantityPartial && <PartialCostNote />}</>
      : purchase.total ? <PreviewNumber value={null} /> : null;
  } else if (kind === "revenue") {
    content = <><PreviewNumber value={purchase.revenue} />{purchase.revenuePartial && <PartialCostNote />}</>;
  } else if (kind === "purchaseCost") {
    content = purchase.cost !== null ? <>{formatMetric(purchase.cost)}{purchase.costPartial && <PartialCostNote />}</>
      : <PreviewNumber value={null} />;
  } else {
    content = purchase.profit !== null ? `${PROFIT_FORMAT.format(purchase.profit)} %` : purchase.profitUnknown ? <PreviewNumber value={null} /> : null;
  }
  return <td headers={headers} className="turnover-numeric turnover-money">{content}</td>;
}

export function StandardMetricCells({ metrics, columns, periodDays, rowHeaders, only, excess, purchase }: {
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
    if (column.kind === "revenue" || column.kind === "purchaseQty" || column.kind === "purchaseCost" || column.kind === "profit") {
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
