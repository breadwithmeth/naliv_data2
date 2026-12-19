import { memo, useMemo } from "react";
import type { TurnoverPreviewRow } from "../api";
import { formatNumber } from "../format";
import { hasKnownTurnoverUnit } from "../../../api/src/services/turnover-domain";
import { TURNOVER_IDLE_LABEL, turnoverUnitDisplayName } from "../../../api/src/services/turnover-presentation";
import { categoryPreviewTotals, excessStockCost, previewExcessStockTotal } from "../../../api/src/services/turnover-scope-totals";
import type { TurnoverIdleWindows } from "../../../api/src/services/turnover-types";
import { IDLE_SHARE_NOTE, IDLE_STOCK_NOTE, formatMetric, formatQuantity } from "./constants";
import { IdlePrior, StandardMetricCells } from "./cells";
import { idleScope, percent, rowPurchase, scopePurchase, totalPurchase } from "./helpers";
import type { DisplayTotal, ExcessStock, GridColumn, IdleScope, PurchaseScope, StandardMetrics } from "./types";

export const ProductRows = memo(function ProductRows({ rows, start, end, columns, days, tableId, sectionHeaders }: {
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

export const IdleTotalRow = memo(function IdleTotalRow({ id, label, noun, totals, columnCount, unitLabels, parentHeaders, boundary }: {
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

export const TotalRows = memo(function TotalRows({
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

export function CategoryTotals({ rows, start, end, days, idle, windows, ...props }: {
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
