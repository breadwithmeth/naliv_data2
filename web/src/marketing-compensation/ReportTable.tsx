import { Fragment, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";
import { formatNumber } from "../format";
import { compensationBases, retailFallbackLabel, type CompensationBasis } from "../../../api/src/services/marketing-compensation-presentation";
import { decimalFormatter, money, moneyFormatter, periodLabel, quantity } from "./format";
import { groupRows, sortRows, sumAmounts, unknownAmounts, type GroupKey, type ReportRow, type Sort, type SortKey } from "./report-rows";

type Column = { key: SortKey; label: string; text?: true; wide?: true; value: (row: ReportRow) => number | null | undefined; format: (value: number) => string };
const amountFormat = (value: number) => moneyFormatter.format(value);
const quantityFormat = (value: number) => quantity(value);
const calculatedColumns: Column[] = [
  { key: "price", label: "Цена, ₸", wide: true, value: row => row.item?.price, format: amountFormat },
  { key: "percent", label: "%", wide: true, value: row => row.item?.discountPct, format: value => decimalFormatter.format(value) },
  { key: "unit", label: "На единицу, ₸", wide: true, value: row => row.item?.unitCompensation, format: amountFormat },
  { key: "quantity", label: "Кол-во", value: row => row.item?.quantity, format: quantityFormat },
  { key: "amount", label: "Компенсация, ₸", value: row => row.amount, format: amountFormat }
];
const salesColumns: Column[] = [
  { key: "sold", label: "Продано", wide: true, value: row => row.item?.sales?.sold, format: quantityFormat },
  { key: "returned", label: "Возвраты", wide: true, value: row => row.item?.sales?.returned, format: quantityFormat },
  { key: "quantity", label: "Нетто", value: row => row.item?.quantity, format: quantityFormat },
  { key: "amount", label: "Сумма продаж нетто, ₸", value: row => row.amount, format: amountFormat }
];

const narrowQuery = "(max-width: 900px)";
function useNarrow() {
  return useSyncExternalStore(notify => {
    const media = window.matchMedia(narrowQuery);
    media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  }, () => window.matchMedia(narrowQuery).matches, () => false);
}

/** Rows are mounted in portions while the reader scrolls; totals always cover every row. */
const PORTION = 300;

export function ReportTable({ rows, group, filtered, sales, basis }: {
  rows: ReportRow[]; group: GroupKey; filtered: boolean; sales: boolean; basis: CompensationBasis;
}) {
  const id = useId();
  const narrow = useNarrow();
  const [sort, setSort] = useState<Sort>({ key: "amount", descending: true });
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [limit, setLimit] = useState(PORTION);
  const more = useRef<HTMLButtonElement>(null);
  const columns = (sales ? salesColumns : calculatedColumns).filter(column => !narrow || !column.wide);
  const names = ([["store", "Магазин"], ["activity", "Акция"]] as const).filter(([key]) => !narrow && key !== group);
  const width = names.length + 1 + columns.length;
  const sorted = sortRows(rows, sort);
  const groups = group === "none" ? [{ key: "", name: "", rows: sorted, total: 0, partial: false }] : groupRows(sorted, group, sort);
  const isCollapsed = (key: string) => collapsed.has(`${group}/${key}`);
  const listed = groups.reduce((count, { key, rows }) => count + (isCollapsed(key) ? 0 : rows.length), 0);
  const unknown = unknownAmounts(rows);

  useEffect(() => {
    const button = more.current;
    if (!button) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(count => count + PORTION);
    }, { root: button.closest(".compensation-report-scroll"), rootMargin: "600px" });
    observer.observe(button);
    return () => observer.disconnect();
  }, [limit, listed]);

  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const header = (key: SortKey, label: string, text: boolean) => {
    const active = sort.key === key;
    const Arrow = sort.descending ? ArrowDown : ArrowUp;
    return <th key={key} scope="col" className={text ? undefined : "num"} aria-sort={active ? sort.descending ? "descending" : "ascending" : undefined}>
      <button type="button" onClick={() => setSort({ key, descending: active ? !sort.descending : !text })}>{label}{active && <Arrow size={14} aria-hidden="true" />}</button>
    </th>;
  };

  let left = limit;
  return <div className="compensation-report-scroll" role="region" aria-label="Результаты отчёта" tabIndex={0}>
    <table className="compensation-report-table" aria-label={sales ? "Продажи без процента" : "Компенсации"}>
      <thead><tr>
        {names.map(([key, label]) => header(key, label, true))}
        {header("product", "Товар", true)}
        {columns.map(column => header(column.key, column.label, false))}
      </tr></thead>
      {groups.map(({ key, name, rows, total, partial }) => {
        const closed = isCollapsed(key);
        const shown = closed ? [] : rows.slice(0, Math.max(0, left));
        left -= shown.length;
        const Chevron = closed ? ChevronRight : ChevronDown;
        return <tbody key={key}>
          {group !== "none" && <tr className="compensation-group">
            <th scope="rowgroup" colSpan={width - 1}>
              <button type="button" aria-expanded={!closed} onClick={() => setCollapsed(set => toggle(set, `${group}/${key}`))}>
                <Chevron size={16} aria-hidden="true" /><span>{name}</span>
              </button>
              <small>строк: {formatNumber(rows.length)}{partial ? " · рассчитанная часть" : ""}</small>
            </th>
            <td className="num">{amountFormat(total)}</td>
          </tr>}
          {shown.map(row => {
            const open = opened.has(row.id);
            const place = [group !== "store" && row.store, group !== "activity" && row.activity].filter(Boolean).join(" · ");
            const tags = [row.item?.retailFallback && retailFallbackLabel,
              row.review && !row.item?.retailFallback && (row.status === "Рассчитано" || row.status === "Возврат" ? "Есть замечание" : row.status)].filter(Boolean);
            return <Fragment key={row.id}>
              <tr>
                {names.map(([key]) => <td key={key}>{row[key]}</td>)}
                <th scope="row">
                  {row.item || row.block.branch.issues.length || row.block.activity.issues.length
                    ? <button type="button" className="compensation-product" aria-expanded={open} aria-controls={`${id}-${row.id}`}
                      onClick={() => setOpened(set => toggle(set, row.id))}>{row.product}</button> : row.product}
                  {tags.map(tag => <span key={String(tag)} className="compensation-tag">{tag}</span>)}
                  {narrow && place && <small>{place}</small>}
                  {row.item?.barcode && <small>{row.item.barcode}</small>}
                </th>
                {columns.map(column => {
                  const value = column.value(row);
                  return <td key={column.key} className={value != null && value < 0 ? "num negative" : "num"}>
                    {value == null ? row.item ? <span className="compensation-unknown">Нет данных</span> : "" : column.format(value)}
                  </td>;
                })}
              </tr>
              {open && <tr className="compensation-row-detail" id={`${id}-${row.id}`}><td colSpan={width}><RowDetail row={row} basis={basis} /></td></tr>}
            </Fragment>;
          })}
        </tbody>;
      })}
      <tfoot><tr>
        <th scope="row" colSpan={width - 1}>{filtered ? "Итого по фильтру" : "Итого"} · строк: {formatNumber(rows.length)}{unknown ? ` · без суммы: ${formatNumber(unknown)}` : ""}</th>
        <td className="num">{amountFormat(sumAmounts(rows))}</td>
      </tr></tfoot>
    </table>
    {listed > limit && <button ref={more} type="button" className="compensation-button compensation-more" onClick={() => setLimit(count => count + PORTION)}>
      Показать ещё, осталось строк: {formatNumber(listed - limit)}</button>}
  </div>;
}

function RowDetail({ row: { item, status, block: { activity, branch } }, basis }: { row: ReportRow; basis: CompensationBasis }) {
  const actual = item?.retailFallback ? compensationBases["retail-rule"] : basis;
  const issues = [...(item?.issues ?? []), ...branch.issues, ...activity.issues];
  return <>
    <dl>
      <div><dt>Статус</dt><dd>{status}</dd></div>
      <div><dt>Период расчёта</dt><dd>{periodLabel(item?.from ?? activity.from, item?.to ?? activity.to)}</dd></div>
      {item?.sales ? <>
        <div><dt>Продано</dt><dd>{quantity(item.sales.sold)}</dd></div>
        <div><dt>Возвраты</dt><dd>{quantity(item.sales.returned)}</dd></div>
      </> : item && <>
        <div><dt>{actual.priceLabel}</dt><dd>{money(item.price)}</dd></div>
        <div><dt>{actual.percentageLabel}</dt><dd>{item.discountPct === null ? "Нет данных" : `${decimalFormatter.format(item.discountPct)} %`}</dd></div>
        <div><dt>Компенсация на единицу</dt><dd>{money(item.unitCompensation)}</dd></div>
      </>}
      {item?.characteristicKey && <div><dt>Ключ характеристики</dt><dd>{item.characteristicKey}</dd></div>}
    </dl>
    {issues.length > 0 && <ul>{issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>}
  </>;
}
