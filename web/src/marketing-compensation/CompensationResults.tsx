import { useMemo, useState } from "react";
import type { MarketingCompensationReport } from "../api";
import { formatNumber } from "../format";
import {
  compensationBases, isInactiveCompensationActivity, isInactiveCompensationBranch, projectCompensationReport,
  retailFallbackNotice
} from "../../../api/src/services/marketing-compensation-presentation";
import { Issues, Totals } from "./parts";
import { ActivityRow } from "./rows";
import { isIncomplete } from "./status";

export function CompensationResults({ report: source, showInactive, onShowInactiveChange, includeIncomplete = source.includeIncomplete === true }: {
  report: MarketingCompensationReport; showInactive: boolean; onShowInactiveChange?: (show: boolean) => void; includeIncomplete?: boolean;
}) {
  const [search, setSearch] = useState("");
  const report = useMemo(() => projectCompensationReport(source, includeIncomplete), [source, includeIncomplete]);
  if (report.coverage.status === "unavailable") return <>
    <section className="compensation-summary" aria-label="Общий итог компенсаций">
      <h3>Общий итог</h3>
      <Totals report={report} filtered={false} />
    </section>
    <Issues issues={report.issues} label="Подробности проверки отчёта" />
  </>;

  const basis = compensationBases[report.calculationMode];
  const excludedRows = report.excludedIncompleteRows ?? 0;
  const excludedBlocks = report.excludedIncompleteBlocks ?? 0;
  const filtered = excludedRows > 0 || excludedBlocks > 0;
  const excludedIssues = (report.excludedIncompleteDiagnostics ?? []).flatMap(entry => entry.issues.map(issue => ({
    code: issue.code, message: `${entry.activity.name}${entry.branch ? ` · ${entry.branch.name}` : ""}${entry.row ? ` · ${entry.row.name}` : ""}: ${issue.message}`
  })));
  const activities = report.activities.filter((activity) => showInactive || activity.key === report.activityKey || !isInactiveCompensationActivity(activity));
  const query = search.trim().toLocaleLowerCase("ru-RU");
  const matches = activities.map((activity) => !query || activity.name.toLocaleLowerCase("ru-RU").includes(query));
  const hasMatches = matches.some(Boolean);
  const inactiveCount = report.activities.reduce((count, activity) => {
    if (isInactiveCompensationActivity(activity) && activity.key !== report.activityKey) return count + 1;
    return count + (activity.issues.length ? 0 : activity.branches.filter(isInactiveCompensationBranch).length);
  }, 0);
  const noMovements = !filtered && report.activities.length > 0 && !isIncomplete(report.totals) && report.issues.length === 0
    && report.activities.every(isInactiveCompensationActivity);
  const onlySales = !filtered && !report.issues.length && report.activities.length > 0 && report.activities.every(activity => activity.salesOnly);
  const noMovementsMessage = report.coverage.status === "partial"
    ? "За расчётный период продаж и возвратов не было" : "За выбранный период продаж и возвратов не было";
  return <>
    <section className="compensation-summary" aria-label="Общий итог компенсаций">
      <h3>{report.coverage.status === "partial" ? "Итог за подтверждённый период" : "Общий итог"}</h3>
      {onlySales ? <p className="compensation-note">В отчёте только продажи без процента. Эти суммы не входят в компенсацию.</p> : <>
        <p className="compensation-note">{basis.title}</p>
        <Totals report={report} filtered={filtered} />
        {report.calculationMode === "purchase-title" && <p className="compensation-note">{retailFallbackNotice}</p>}
      </>}
    </section>
    {(activities.length > 0 || (inactiveCount > 0 && onShowInactiveChange)) && <div className="compensation-preview-controls">
      {activities.length > 0 && <label className="compensation-field">
        <span>Поиск по акциям</span>
        <input type="search" value={search} placeholder="Название акции" onChange={(event) => setSearch(event.target.value)} />
      </label>}
      {inactiveCount > 0 && onShowInactiveChange && <label className="compensation-inactive-toggle">
        <input type="checkbox" checked={showInactive} onChange={(event) => onShowInactiveChange(event.target.checked)} />
        <span>Показать без движений ({formatNumber(inactiveCount)})</span>
      </label>}
    </div>}
    {!activities.length && (filtered
      ? <p className="compensation-note">Чтобы увидеть исходные строки, включите «Включить строки без полного расчёта».</p>
      : <div className="compensation-empty">
        <h3>{noMovements ? noMovementsMessage : "Акций по выбранным условиям нет"}</h3>
        <p>{noMovements ? "Пустые акции можно вернуть переключателем «Показать без движений»." : "Выберите другой период или «Все акции»."}</p>
      </div>)}
    {activities.length > 0 && <>
      {noMovements && <p className="compensation-note">{noMovementsMessage}</p>}
      {!hasMatches && <div className="compensation-empty" role="status"><strong>Акции не найдены</strong><p>Измените запрос.</p></div>}
      <table className="compensation-table compensation-activities" aria-label="Акции" hidden={!hasMatches}>
        <thead><tr>
          <th scope="col">Акция</th>
          <th scope="col" className="compensation-period-column">Период</th>
          <th scope="col" className="num">{onlySales ? "Статус" : "Компенсация"}</th>
          <th scope="col" className="num compensation-stores-column">Магазины</th>
        </tr></thead>
        <tbody>{activities.map((activity, index) => <ActivityRow key={activity.key} activity={activity}
          showInactive={showInactive} basis={basis} hidden={!matches[index]} />)}</tbody>
      </table>
    </>}
    <Issues issues={report.issues} label="Подробности проверки отчёта" />
    <Issues issues={excludedIssues} label="Подробности исключённых строк и блоков" />
  </>;
}
