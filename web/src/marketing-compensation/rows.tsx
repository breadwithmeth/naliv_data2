import { memo } from "react";
import type { CompensationActivity, CompensationBranch, CompensationRow } from "../api";
import { formatNumber } from "../format";
import {
  type CompensationBasis, branchHasCalculatedRows, compensationBases, isInactiveCompensationBranch,
  retailFallbackLabel, salesOnlyLabel
} from "../../../api/src/services/marketing-compensation-presentation";
import { decimalFormatter, money, periodLabel, quantity } from "./format";
import { DisclosureButton, Issues, ScopeTotal, useDisclosure } from "./parts";
import { activityStatus, branchStatus } from "./status";

export function ItemRow({ row, basis }: { row: CompensationRow; basis: CompensationBasis }) {
  const disclosure = useDisclosure();
  const actualBasis = row.retailFallback ? compensationBases["retail-rule"] : basis;
  return <>
    <tr>
      <th scope="row" className="compensation-item">
        <DisclosureButton label={row.name} disclosure={disclosure} />
        {row.retailFallback && <div className="compensation-note">{retailFallbackLabel}</div>}
      </th>
      <td className="num">{quantity(row.quantity)}</td>
      <td className="num compensation-line-total">{money(row.sales ? row.sales.netAmount : row.compensation)}</td>
    </tr>
    <tr id={disclosure.id} className="compensation-detail" hidden={!disclosure.expanded}>
      <td colSpan={3}>
        {disclosure.visited ? <div className="compensation-detail-content">
          <dl className="compensation-periods">
            {row.barcode ? <div><dt>Штрихкод</dt><dd>{row.barcode}</dd></div> : null}
            {row.sales ? <>
              <div><dt>Продано</dt><dd>{quantity(row.sales.sold)}</dd></div>
              <div><dt>Возвраты</dt><dd>{quantity(row.sales.returned)}</dd></div>
            </> : <>
              <div><dt>{actualBasis.priceLabel}</dt><dd>{money(row.price)}</dd></div>
              <div><dt>{actualBasis.percentageLabel}</dt><dd>{row.discountPct === null ? "Нет данных" : `${decimalFormatter.format(row.discountPct)} %`}</dd></div>
              <div><dt>Компенсация на единицу</dt><dd>{money(row.unitCompensation)}</dd></div>
            </>}
            <div><dt>Период расчёта</dt><dd>{periodLabel(row.from, row.to)}</dd></div>
          </dl>
          <Issues issues={row.issues} label="Подробности проверки строки" />
          {row.characteristicKey !== null ? <details className="compensation-method">
            <summary>Технические сведения</summary>
            <div><p>Ключ характеристики: {row.characteristicKey}</p></div>
          </details> : null}
        </div> : null}
      </td>
    </tr>
  </>;
}

export function BranchRow({ branch, basis, salesOnly }: { branch: CompensationBranch; basis: CompensationBasis; salesOnly?: true }) {
  const disclosure = useDisclosure();
  const status = branchStatus(branch);
  const hasDetails = branch.rows.length > 0 || branch.issues.length > 0 || status === "См. подробности";
  return <>
    <tr>
      <th scope="row" className="compensation-item">{hasDetails
        ? <DisclosureButton label={branch.name} disclosure={disclosure} />
        : <span className="compensation-static-name">{branch.name}</span>}</th>
      <td className="num">{salesOnly ? <span className="compensation-note">{salesOnlyLabel}</span>
        : <ScopeTotal totals={branch.totals} status={status}
          hasCalculatedRows={branch.totals.knownCompensation === 0 && branchHasCalculatedRows(branch)}
          filtered={(branch.excludedIncompleteRows ?? 0) > 0} />}</td>
    </tr>
    {hasDetails && <tr id={disclosure.id} className="compensation-detail" hidden={!disclosure.expanded}>
      <td colSpan={2}>
        {disclosure.visited && <div className="compensation-detail-content">
          {branch.rows.length ? <table className="compensation-table compensation-products" aria-label={`Товары: ${branch.name}`}>
            <thead><tr>
              <th scope="col">{salesOnly ? "Товар" : "Товар / расчёт"}</th>
              <th scope="col" className="num">Кол-во нетто</th>
              <th scope="col" className="num">{salesOnly ? "Сумма продаж нетто, ₸" : "Сумма, ₸"}</th>
            </tr></thead>
            <tbody>{branch.rows.map((row) => <ItemRow key={JSON.stringify([row.itemKey, row.characteristicKey, row.from, row.to, row.price])} row={row} basis={basis} />)}</tbody>
          </table> : <p className="compensation-note">Товарных строк для этого магазина нет.</p>}
          <Issues issues={branch.issues} label="Подробности проверки магазина" />
        </div>}
      </td>
    </tr>}
  </>;
}

export const ActivityRow = memo(function ActivityRow({ activity, showInactive, basis, hidden }: {
  activity: CompensationActivity; showInactive: boolean; basis: CompensationBasis; hidden: boolean;
}) {
  const disclosure = useDisclosure();
  const period = periodLabel(activity.from, activity.to);
  const storeCount = activity.branches.reduce((count, branch) => count + Number(branch.key !== null), 0);
  const stores = disclosure.visited
    ? activity.branches.filter((branch) => showInactive || activity.issues.length > 0 || !isInactiveCompensationBranch(branch))
    : [];
  return <>
    <tr hidden={hidden}>
      <th scope="row" className="compensation-item">
        <DisclosureButton label={activity.name} disclosure={disclosure} />
        <span className="compensation-row-meta">{period}{storeCount ? ` · Магазинов: ${formatNumber(storeCount)}` : ""}</span>
      </th>
      <td className="compensation-period-column">{period}</td>
      <td className="num">{activity.salesOnly ? <span className="compensation-note">{salesOnlyLabel}</span>
        : <ScopeTotal totals={activity.totals} status={activityStatus(activity)}
          hasCalculatedRows={activity.totals.knownCompensation === 0 && activity.branches.some(branchHasCalculatedRows)}
          filtered={(activity.excludedIncompleteRows ?? 0) > 0 || (activity.excludedIncompleteBlocks ?? 0) > 0} />}</td>
      <td className="num compensation-stores-column">{storeCount ? formatNumber(storeCount) : "—"}</td>
    </tr>
    <tr id={disclosure.id} className="compensation-detail" hidden={hidden || !disclosure.expanded}>
      <td colSpan={4}>
        {disclosure.visited && <div className="compensation-detail-content">
          {!activity.branches.length && <p className="compensation-note">Нет данных по магазинам этой акции.</p>}
          {stores.length > 0 && <table className="compensation-table compensation-stores" aria-label={`Магазины: ${activity.name}`}>
            <thead><tr>
              <th scope="col">Магазин</th>
              <th scope="col" className="num">{activity.salesOnly ? "Статус" : "Компенсация"}</th>
            </tr></thead>
            <tbody>{stores.map((branch, index) => <BranchRow key={branch.key ?? index} branch={branch} basis={basis} salesOnly={activity.salesOnly} />)}</tbody>
          </table>}
          {stores.length < activity.branches.length && <p className="compensation-note">Магазины без движений скрыты. Чтобы увидеть их, включите «Показать без движений» над списком.</p>}
          <Issues issues={activity.issues} label="Подробности проверки акции" />
        </div>}
      </td>
    </tr>
  </>;
});
