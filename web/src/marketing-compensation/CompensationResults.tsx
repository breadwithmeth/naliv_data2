import { useMemo, useState, type ReactNode } from "react";
import type { CompensationIssue, MarketingCompensationReport } from "../api";
import { formatNumber } from "../format";
import { OptionPicker, Segmented, type PickerOption } from "../form-controls";
import {
  branchHasCalculatedRows, calculatedSubtotal, compensationBases, projectCompensationReport, salesOnlyLabel
} from "../../../api/src/services/marketing-compensation-presentation";
import { CalculationMethod } from "./actions";
import { ReportTable } from "./ReportTable";
import { money, moneyFormatter, noAmount } from "./format";
import { CoverageSummary } from "./parts";
import { reportRows, sumAmounts, type GroupKey, type ReportRow } from "./report-rows";

const GROUPS: { key: GroupKey; label: string }[] = [{ key: "none", label: "Нет" }, { key: "store", label: "Магазин" }, { key: "activity", label: "Акция" }];

/** Every limitation of the figures in one list, each with the place it belongs to. */
function reportIssues(report: MarketingCompensationReport): CompensationIssue[] {
  const at = (issues: CompensationIssue[], ...place: (string | undefined)[]) =>
    issues.map(({ code, message }) => ({ code, message: `${place.filter(Boolean).join(" · ")}: ${message}` }));
  return [
    ...report.issues,
    ...report.activities.flatMap(activity => [...at(activity.issues, activity.name),
      ...activity.branches.flatMap(branch => at(branch.issues, activity.name, branch.name))]),
    ...(report.excludedIncompleteDiagnostics ?? []).flatMap(entry => at(entry.issues, entry.activity.name, entry.branch?.name, entry.row?.name))
  ];
}

export function CompensationResults({ report: source, includeIncomplete = source.includeIncomplete === true, headingId, actions }: {
  report: MarketingCompensationReport; includeIncomplete?: boolean; headingId?: string; actions?: ReactNode;
}) {
  const report = useMemo(() => projectCompensationReport(source, includeIncomplete), [source, includeIncomplete]);
  const { calculated, sales } = useMemo(() => reportRows(report), [report]);
  const issues = useMemo(() => reportIssues(report), [report]);
  const available = report.coverage.status !== "unavailable";
  const hasSales = sales.rows.length > 0;
  const onlySales = hasSales && !calculated.rows.length;
  const [salesView, setSalesView] = useState(onlySales);
  const [search, setSearch] = useState("");
  const [stores, setStores] = useState<string[]>([]);
  const [activities, setActivities] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [group, setGroup] = useState<GroupKey>("store");

  const current = salesView ? sales : calculated;
  const all = useMemo(() => showInactive ? [...current.rows, ...current.inactive] : current.rows, [current, showInactive]);
  const term = search.trim().toLocaleLowerCase("ru-RU");
  const filtered = term !== "" || stores.length > 0 || activities.length > 0 || review;
  const matches = (row: ReportRow, skip?: "store" | "activity") => (skip === "store" || !stores.length || stores.includes(row.storeKey))
    && (skip === "activity" || !activities.length || activities.includes(row.activityKey))
    && (!review || row.review) && (!term || row.search.includes(term));
  const rows = useMemo(() => filtered ? all.filter(row => matches(row)) : all, [all, term, stores, activities, review]);

  // The choices show what each store or activity adds under the other filters.
  const choices = (by: "store" | "activity"): PickerOption[] => {
    const found = new Map<string, { name: string; rows: ReportRow[] }>();
    for (const row of all) {
      const key = by === "store" ? row.storeKey : row.activityKey;
      let choice = found.get(key);
      if (!choice) found.set(key, choice = { name: row[by], rows: [] });
      if (matches(row, by)) choice.rows.push(row);
    }
    return [...found].map(([key, { name, rows }]) => ({ key, name, detail: moneyFormatter.format(sumAmounts(rows)) }))
      .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  };

  const { totals } = report;
  const missingRows = Math.max(totals.incompleteRows, report.excludedIncompleteRows ?? 0);
  const hiddenBlocks = report.excludedIncompleteBlocks ?? 0;
  const partial = !Number.isFinite(totals.compensation) || missingRows > 0 || hiddenBlocks > 0;
  const amount = partial ? calculatedSubtotal(totals.knownCompensation,
    totals.knownCompensation === 0 && report.activities.some(activity => activity.branches.some(branchHasCalculatedRows))) : totals.compensation;
  const total = salesView ? sumAmounts(sales.rows) : amount ?? 0;
  const noMovements = !partial && !report.issues.length && report.activities.length > 0 && !calculated.rows.length && !hasSales;
  const noMovementsMessage = `За ${report.coverage.status === "partial" ? "расчётный" : "выбранный"} период продаж и возвратов не было`;
  const reset = () => { setSearch(""); setStores([]); setActivities([]); setReview(false); };

  return <>
    <header className="compensation-report-head">
      <div className="compensation-report-title">
        <h2 id={headingId}>Компенсации</h2>
        <CoverageSummary coverage={report.coverage} />
        {available && <p>{compensationBases[report.calculationMode].title}</p>}
      </div>
      <section aria-label="Общий итог компенсаций">
        {onlySales && !partial ? <p className="compensation-note">В отчёте только продажи без процента. Эти суммы не входят в компенсацию.</p> : <>
          <dl><div>
            <dt>{filtered && available ? `По фильтру, из ${money(total)}` : salesView ? "Продажи нетто, не входят в компенсацию" : partial ? "Рассчитанная часть" : "Итого компенсация"}</dt>
            <dd>{money(filtered && available ? sumAmounts(rows) : total)}</dd>
          </div></dl>
          {partial && !salesView && <p className="compensation-note">
            {amount === null ? `${noAmount}. ` : ""}
            {missingRows > 0 ? `Строк без расчёта: ${formatNumber(missingRows)}. ` : ""}
            {hiddenBlocks > 0 ? `Скрыто блоков: ${formatNumber(hiddenBlocks)}. ` : ""}
            {filtered ? "Итог отчёта — рассчитанная часть. " : ""}{issues.length > 0 && "Причины — в «Проверке данных»."}
          </p>}
        </>}
      </section>
      {actions && <div className="compensation-report-actions">{actions}</div>}
    </header>
    <div className="compensation-report-help">
      <CalculationMethod mode={report.calculationMode} />
      {issues.length > 0 && <details className="compensation-method">
        <summary>Проверка данных ({formatNumber(issues.length)})</summary>
        <ul>{issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
      </details>}
    </div>
    {available && (all.length > 0 || current.inactive.length > 0 || hasSales) && <div className="compensation-report-bar">
      {hasSales && !onlySales && <Segmented label="Что показать" value={salesView ? "sales" : "calculated"}
        options={[{ key: "calculated", label: "Компенсации" }, { key: "sales", label: salesOnlyLabel }]}
        onChange={key => { setSalesView(key === "sales"); reset(); }} />}
      <input type="search" className="setting-input" aria-label="Товар или штрихкод" placeholder="Товар или штрихкод" value={search} onChange={event => setSearch(event.target.value)} />
      <OptionPicker label="Магазины" allLabel="Все магазины" searchLabel="Найти магазин" options={choices("store")} values={stores} onChange={setStores} />
      <OptionPicker label="Акции" allLabel="Все акции" searchLabel="Найти акцию" options={choices("activity")} values={activities} onChange={setActivities} />
      <label className="setting-check"><input type="checkbox" checked={review} onChange={event => setReview(event.target.checked)} /><span>Только требующие проверки</span></label>
      {current.inactive.length > 0 && <label className="setting-check">
        <input type="checkbox" checked={showInactive} onChange={event => setShowInactive(event.target.checked)} />
        <span>Показать без движений ({formatNumber(current.inactive.length)})</span>
      </label>}
      {filtered && <button type="button" className="report-help" onClick={reset}>Сбросить фильтры</button>}
      <div className="compensation-report-group"><span aria-hidden="true">Группировать</span>
        <Segmented label="Группировать" options={GROUPS} value={group} onChange={setGroup} /></div>
    </div>}
    {available && (rows.length > 0 ? <ReportTable key={salesView ? "sales" : "calculated"} rows={rows} group={group} filtered={filtered} sales={salesView} basis={compensationBases[report.calculationMode]} />
      : <div className="compensation-empty" role="status">
        <h3>{filtered ? "Ничего не найдено" : noMovements ? noMovementsMessage : "Строк для показа нет"}</h3>
        <p>{filtered ? "Измените поиск или сбросьте фильтры."
          : missingRows > 0 || hiddenBlocks > 0 ? "Чтобы увидеть исходные строки, закройте отчёт и отметьте «Включить строки без полного расчёта»."
            : noMovements ? "Акции без движений можно показать отметкой «Показать без движений»." : "Выберите другой период или «Все акции»."}</p>
      </div>)}
  </>;
}
