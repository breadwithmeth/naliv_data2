import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { api, ReportTransfer } from "./api";
import { ReportProgress } from "./ReportProgress";
import type {
  CompensationActivity, CompensationActivityOption, CompensationBranch, CompensationCalculationMode,
  CompensationIssue, CompensationRow, CompensationTotals, MarketingCompensationFilters, MarketingCompensationReport,
  ReportDateRange
} from "./api";
import { formatNumber } from "./format";
import {
  type CompensationBasis, branchHasCalculatedRows, calculatedSubtotal, compensationBases,
  isInactiveCompensationActivity, isInactiveCompensationBranch, projectCompensationReport,
  retailFallbackLabel, retailFallbackNotice, salesOnlyLabel
} from "../../api/src/services/marketing-compensation-presentation";

type InclusiveDateRange = Required<Pick<ReportDateRange, "from" | "to">>;
type LoadResult<T> = { status: "success"; data: T } | { status: "error"; error: string };
type DownloadState = { status: "loading"; transfer: ReportTransfer }
  | { status: "success" | "error"; message: string };
type ReportSettings = {
  includeIncomplete: boolean;
  calculationMode: CompensationCalculationMode;
};
const moneyFormatter = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const decimalFormatter = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 6 });
const dateFormatter = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const unavailableCoverage = "В запрошенном периоде нет подтверждённых дней для расчёта.";
const noAmount = "Нет рассчитанных строк";

function money(value: number | null): string {
  return value === null ? "Нет данных" : `${moneyFormatter.format(value)} ₸`;
}

function quantity(value: number | null): string {
  return value === null ? "Нет данных" : decimalFormatter.format(value);
}

function dateLabel(date: string): string {
  return dateFormatter.format(new Date(date));
}

// API response ends are exclusive; display the last included calendar day.
function lastIncludedDate(toExclusive: string): string {
  return new Date(Date.parse(toExclusive) - 86_400_000).toISOString().slice(0, 10);
}

function periodLabel(from: string, toExclusive: string): string {
  return `${dateLabel(from)} — ${dateLabel(lastIncludedDate(toExclusive))}`;
}

function CoverageSummary({ coverage, announce = false }: { coverage: MarketingCompensationReport["coverage"]; announce?: boolean }) {
  return <div className="compensation-coverage" role={announce ? "status" : undefined}>
    {coverage.status !== "verified" && <p className="compensation-note">Запрошено: {periodLabel(coverage.requestedFrom, coverage.requestedToExclusive)}</p>}
    {coverage.status !== "unavailable" && coverage.from && coverage.toExclusive && <p className="compensation-note">
      <strong>В расчёте: {periodLabel(coverage.from, coverage.toExclusive)}</strong>
    </p>}
    {coverage.status === "partial" && <p className="compensation-note">В расчёт вошли только эти дни.</p>}
    {coverage.status === "unavailable" && <p className="compensation-note">{unavailableCoverage}</p>}
  </div>;
}

function Issues({ issues, label }: { issues: CompensationIssue[]; label: string }) {
  if (!issues.length) return null;
  return <details className="compensation-issues">
    <summary>{label} ({formatNumber(issues.length)})</summary>
    <ul>{issues.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}</ul>
  </details>;
}

function isIncomplete(totals: Pick<CompensationTotals, "compensation" | "incompleteRows">): boolean {
  return !Number.isFinite(totals.compensation) || totals.incompleteRows > 0;
}

function Totals({ report, filtered }: { report: MarketingCompensationReport; filtered: boolean }) {
  const { totals, activities } = report;
  const partial = isIncomplete(totals) || filtered;
  const amount = partial ? calculatedSubtotal(totals.knownCompensation,
    totals.knownCompensation === 0 && activities.some(activity => activity.branches.some(branchHasCalculatedRows))) : totals.compensation;
  const missingRows = Math.max(totals.incompleteRows, report.excludedIncompleteRows ?? 0);
  return <div className="compensation-total-block">
    <dl className="compensation-totals">
      <div><dt>{partial ? "Рассчитанная часть" : "Итого компенсация"}</dt><dd>{money(amount ?? 0)}</dd></div>
    </dl>
    {partial && <p className="compensation-note">
      {amount === null ? `${noAmount}. ` : ""}
      {missingRows > 0 ? `Строк без расчёта: ${formatNumber(missingRows)}. ` : ""}
      {report.excludedIncompleteBlocks ? `Скрыто блоков: ${formatNumber(report.excludedIncompleteBlocks)}. ` : ""}
      Причины — в подробностях отчёта.
    </p>}
    {partial && amount === null && missingRows > 0 && report.calculationMode === "purchase-title" &&
      <p className="compensation-note">Можно отдельно проверить розничный расчёт, переключив режим.</p>}
  </div>;
}

function ScopeTotal({ totals, status, hasCalculatedRows, filtered = false }: {
  totals: CompensationTotals; status: string; hasCalculatedRows: boolean; filtered?: boolean;
}) {
  const partial = isIncomplete(totals) || filtered;
  const amount = partial ? calculatedSubtotal(totals.knownCompensation, hasCalculatedRows) : totals.compensation;
  return <div className="compensation-scope-total">
    <p className="compensation-line-total">{money(amount ?? 0)}</p>
    <p className="compensation-note">{partial ? amount === null ? noAmount : "Рассчитанная часть" : status}</p>
  </div>;
}

function branchStatus(branch: CompensationBranch): string {
  if (isIncomplete(branch.totals)) return "См. подробности";
  if (isInactiveCompensationBranch(branch)) return "Без движений";
  if (!branch.hasSales && !branch.hasReturns) return "См. подробности";
  return !branch.hasSales && branch.hasReturns ? "Только возвраты / корректировки" : "Рассчитано";
}

function activityStatus(activity: CompensationActivity): string {
  if (isIncomplete(activity.totals) || !activity.branches.length || activity.issues.length
    || activity.branches.some((branch) => branchStatus(branch) === "См. подробности")) return "См. подробности";
  if (isInactiveCompensationActivity(activity)) return "Без движений";
  return !activity.branches.some((branch) => branch.hasSales) && activity.branches.some((branch) => branch.hasReturns)
    ? "Только возвраты / корректировки" : "Рассчитано";
}

type Disclosure = { id: string; expanded: boolean; visited: boolean; toggle: () => void };

function useDisclosure(): Disclosure {
  const id = useId();
  const [state, setState] = useState<"unopened" | "open" | "closed">("unopened");
  return {
    id, expanded: state === "open", visited: state !== "unopened",
    toggle: () => setState((previous) => previous === "open" ? "closed" : "open")
  };
}

function DisclosureButton({ label, disclosure }: { label: string; disclosure: Disclosure }) {
  const Icon = disclosure.expanded ? ChevronDown : ChevronRight;
  return <button type="button" className="compensation-disclosure" aria-expanded={disclosure.expanded}
    aria-controls={disclosure.id} onClick={disclosure.toggle}>
    <Icon size={16} aria-hidden="true" /><span>{label}</span>
  </button>;
}

function ItemRow({ row, basis }: { row: CompensationRow; basis: CompensationBasis }) {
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

function BranchRow({ branch, basis, salesOnly }: { branch: CompensationBranch; basis: CompensationBasis; salesOnly?: true }) {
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

const ActivityRow = memo(function ActivityRow({ activity, showInactive, basis, hidden }: {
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

function CompensationPreview({ report, includeIncomplete, open, onClose, opener }: {
  report: MarketingCompensationReport; includeIncomplete: boolean; open: boolean;
  onClose: () => void; opener: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const headingId = useId();
  const [showInactive, setShowInactive] = useState(false);

  useLayoutEffect(() => {
    const surface = dialog.current;
    const viewport = scrollArea.current;
    if (!open || !surface || !viewport) return;
    const { scrollX, scrollY } = window;
    const trigger = opener.current;
    surface.showModal();
    closeButton.current?.focus({ preventScroll: true });
    viewport.scrollTop = scrollTop.current;
    return () => {
      scrollTop.current = viewport.scrollTop;
      surface.close();
      trigger?.focus({ preventScroll: true });
      window.scrollTo(scrollX, scrollY);
    };
  }, [open, opener]);

  return <dialog ref={dialog} className="compensation-dialog" aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClose={(event) => { if (open && !event.currentTarget.open) onClose(); }}>
    <header className="compensation-dialog-header">
      <div><h2 id={headingId}>Компенсации</h2><CoverageSummary coverage={report.coverage} /></div>
      <button ref={closeButton} type="button" className="compensation-button" onClick={onClose}>Закрыть</button>
    </header>
    <div ref={scrollArea} className="compensation-results" role="region" aria-label="Результаты отчёта"
      tabIndex={report.coverage.status !== "unavailable" || report.issues.length ? 0 : undefined}>
      <CompensationResults report={report} showInactive={showInactive} onShowInactiveChange={setShowInactive} includeIncomplete={includeIncomplete} />
    </div>
  </dialog>;
}

export function MarketingCompensation({ dateRange }: { dateRange: InclusiveDateRange }) {
  const [settings, setSettings] = useState<ReportSettings>({ includeIncomplete: false, calculationMode: "purchase-title" });
  // A new period discards all period-specific choices and work, but keeps calculation settings.
  return <CompensationPeriod key={`${dateRange.from}/${dateRange.to}`} dateRange={dateRange} settings={settings} onSettingsChange={setSettings} />;
}

function CompensationPeriod({ dateRange, settings, onSettingsChange }: {
  dateRange: InclusiveDateRange; settings: ReportSettings; onSettingsChange: (settings: ReportSettings) => void;
}) {
  const headingId = useId();
  const selectorId = useId();
  const selectorHintId = useId();
  const modeLabelId = useId();
  const modeBasisId = useId();
  const [activityKey, setActivityKey] = useState("");
  const [options, setOptions] = useState<LoadResult<CompensationActivityOption[]> | { status: "loading" } | null>(null);
  const [state, setState] = useState<LoadResult<{
    report: MarketingCompensationReport; filters: MarketingCompensationFilters;
  }> | { status: "loading"; transfer: ReportTransfer } | null>(null);
  const [view, setView] = useState<"unopened" | "open" | "closed">("unopened");
  const [download, setDownload] = useState<DownloadState | null>(null);
  const requests = useRef<{ options?: AbortController; report?: AbortController; excel?: AbortController }>({});
  const activitySelector = useRef<HTMLSelectElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const listRetry = useRef<HTMLButtonElement>(null);
  const reportButton = useRef<HTMLButtonElement>(null);
  const excelButton = useRef<HTMLButtonElement>(null);
  const reportRetry = useRef<HTMLButtonElement>(null);
  const excelRetry = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ target: RefObject<HTMLButtonElement | null>; previous: Element } | null>(null);
  const ready = state?.status === "success" ? state.data : null;
  const report = ready?.report;
  const coverage = report?.coverage;
  const canExport = coverage && coverage.status !== "unavailable" && coverage.from !== null && coverage.toExclusive !== null;
  const { calculationMode, includeIncomplete } = settings;
  const mode = report?.calculationMode ?? calculationMode;
  const basis = compensationBases[mode];
  const activities = options?.status === "success" ? options.data : [];
  const optionsPending = options?.status === "loading";

  useLayoutEffect(() => {
    const active = requests.current;
    return () => {
      active.options?.abort();
      active.report?.abort();
      active.excel?.abort();
      active.options = active.report = active.excel = undefined;
    };
  }, []);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    if (pending && (document.activeElement === document.body || document.activeElement === pending.previous)) {
      pending.target.current?.focus({ preventScroll: true });
    }
  }, [state, download]);

  function carryFocus(target: RefObject<HTMLButtonElement | null>, retry?: RefObject<HTMLButtonElement | null>) {
    const previous = document.activeElement;
    if (previous && (previous === target.current || previous === retry?.current)) pendingFocus.current = { target, previous };
  }

  function clearDownload() {
    carryFocus(excelButton);
    requests.current.excel?.abort();
    requests.current.excel = undefined;
    setDownload(null);
  }

  function cancelReport() {
    carryFocus(reportButton);
    requests.current.report?.abort();
    requests.current.report = undefined;
    setState(null);
    setView("unopened");
  }

  function invalidateFilters() {
    const active = requests.current;
    if (active.options) {
      active.options.abort();
      active.options = undefined;
      setOptions(null);
    }
    cancelReport();
    clearDownload();
  }

  async function loadActivities() {
    const active = requests.current;
    if (active.options || options?.status === "success") return;
    const controller = new AbortController();
    active.options = controller;
    if (document.activeElement === listButton.current || document.activeElement === listRetry.current) {
      activitySelector.current?.focus({ preventScroll: true });
    }
    setOptions({ status: "loading" });
    try {
      const data = await api.marketingCompensationActivities(dateRange, controller.signal);
      if (active.options !== controller) return;
      setOptions({ status: "success", data: data.activities });
    } catch (caught: unknown) {
      if (active.options !== controller) return;
      setOptions({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось загрузить список активностей." });
    } finally {
      if (active.options === controller) active.options = undefined;
    }
  }

  async function loadReport() {
    const active = requests.current;
    if (active.report || ready) return;
    const filters = { ...dateRange, activityKey: activityKey || undefined, ...settings };
    const controller = new AbortController();
    active.report = controller;
    const transfer = new ReportTransfer();
    carryFocus(reportButton, reportRetry);
    setState({ status: "loading", transfer });
    try {
      const data = await api.marketingCompensationReport(filters, controller.signal, transfer);
      if (active.report !== controller) return;
      carryFocus(reportButton);
      setState({ status: "success", data: { report: data, filters } });
    } catch (caught: unknown) {
      if (active.report !== controller) return;
      carryFocus(reportButton);
      setState({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось загрузить расчёт компенсаций." });
    } finally {
      if (active.report === controller) active.report = undefined;
    }
  }

  async function downloadExcel() {
    const active = requests.current;
    const accepted = ready?.report.coverage;
    if (!ready || !accepted || accepted.status === "unavailable" || !accepted.from || !accepted.toExclusive || active.report || active.excel) return;
    // Keep the requested filters and separately scope Excel to the accepted partial preview.
    const filters = accepted.status === "partial"
      ? { ...ready.filters, acceptedPeriod: { from: accepted.from, toExclusive: accepted.toExclusive } } : ready.filters;
    const controller = new AbortController();
    active.excel = controller;
    const transfer = new ReportTransfer();
    carryFocus(excelButton, excelRetry);
    setDownload({ status: "loading", transfer });
    try {
      const result = await api.marketingCompensationWorkbook(filters, controller.signal, transfer);
      if (active.excel !== controller) return;
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      carryFocus(excelButton);
      setDownload({ status: "success", message: `Файл «${result.filename}» подготовлен для скачивания.` });
    } catch (caught: unknown) {
      if (active.excel !== controller) return;
      carryFocus(excelButton);
      setDownload({ status: "error", message: caught instanceof Error ? caught.message : "Не удалось скачать Excel. Повторите выгрузку." });
    } finally {
      if (active.excel === controller) active.excel = undefined;
    }
  }

  return <section className="reports-section compensation-workspace" aria-labelledby={headingId}>
    <div className="compensation-heading">
      <div><h2 id={headingId}>Компенсации</h2><p className="compensation-note">Итоги по акциям с детализацией по магазинам и товарам.</p></div>
    </div>
    <form className="compensation-form" onSubmit={(event) => { event.preventDefault(); void loadReport(); }}>
      <div className="compensation-configuration">
        <div className="compensation-toolbar">
          <label className="compensation-field" htmlFor={selectorId}><span>Акция</span>
            <select ref={activitySelector} id={selectorId} value={activityKey} aria-describedby={selectorHintId} onChange={(event) => {
              invalidateFilters();
              setActivityKey(event.target.value);
            }}>
              <option value="">Все акции</option>
              {activities.map((activity) => <option key={activity.key} value={activity.key}>{activity.name}</option>)}
            </select>
          </label>
          {options?.status !== "success" && <button ref={listButton} type="button" className="compensation-button" disabled={optionsPending} onClick={loadActivities}>
            Загрузить список акций
          </button>}
          <p className="compensation-note" id={selectorHintId}>Выбранный период: {dateLabel(dateRange.from)} — {dateLabel(dateRange.to)}, включительно</p>
          {optionsPending ? <p className="compensation-note" role="status">Загружаем список акций…</p> : null}
          {options?.status === "error" ? <div className="compensation-error" role="alert">
            <p>Не удалось загрузить список акций. Сам отчёт загружается отдельно.</p>
            <button ref={listRetry} type="button" className="compensation-button" onClick={loadActivities}>Повторить</button>
            <details className="compensation-method"><summary>Подробности ошибки</summary><div><p>{options.error}</p></div></details>
          </div> : null}
          {options?.status === "success" && !activities.length ? <p className="compensation-note">Акций за выбранный период нет. Выберите другой период или проверьте подробности отчёта.</p> : null}
        </div>
        <label className="compensation-inactive-toggle compensation-mode-toggle">
          <input type="checkbox" role="switch" checked={calculationMode === "retail-rule"} aria-labelledby={modeLabelId} aria-describedby={modeBasisId} onChange={(event) => {
            invalidateFilters();
            onSettingsChange({ ...settings, calculationMode: event.target.checked ? "retail-rule" : "purchase-title" });
          }} />
          <span id={modeLabelId}>{compensationBases["retail-rule"].title}</span>
          <span className="compensation-note" id={modeBasisId}>{basis.priceLabel} · {basis.percentageLabel}
            {calculationMode === "purchase-title" && `. ${retailFallbackNotice}`}
          </span>
        </label>
        <label className="compensation-inactive-toggle">
          <input type="checkbox" checked={includeIncomplete} onChange={(event) => {
            invalidateFilters();
            onSettingsChange({ ...settings, includeIncomplete: event.target.checked });
          }} />
          <span>Включить строки без полного расчёта</span>
          <span className="compensation-note">Отбор применяется к предпросмотру и Excel.</span>
        </label>
      </div>
      <div className="compensation-actions">
        {ready ? <>
          <button ref={reportButton} type="button" className="compensation-button compensation-primary"
            onClick={() => setView("open")}>Открыть отчёт</button>
          {canExport && <button ref={download?.status === "loading" ? undefined : excelButton} type="button" className="compensation-button" disabled={download?.status === "loading"} onClick={downloadExcel}>
            <Download size={17} aria-hidden="true" />{download?.status === "loading" ? "Формируем Excel…" : "Скачать Excel"}
          </button>}
          {download?.status === "loading" && <button ref={excelButton} type="button" className="compensation-button" onClick={clearDownload}>Отменить</button>}
        </> : state?.status === "loading" ? <>
          <ReportProgress transfer={state.transfer} />
          <button ref={reportButton} type="button" className="compensation-button" onClick={cancelReport}>Отменить</button>
        </> : <>
          <button ref={reportButton} type="submit" className="compensation-button compensation-primary">Загрузить отчёт</button>
          {!state && options?.status !== "success" && <p className="compensation-note">Для отчёта по всем акциям список загружать не нужно.</p>}
        </>}
      </div>
      {coverage && <CoverageSummary coverage={coverage} announce />}
      {download?.status === "loading" && <ReportProgress transfer={download.transfer} excel />}
      {download?.status === "success" ? <p className="compensation-note" role="status">{download.message}</p> : null}
      {download?.status === "error" ? <div className="compensation-error" role="alert">
        <p>Не удалось скачать Excel. Повторите попытку.</p>
        <button ref={excelRetry} type="button" className="compensation-button" onClick={downloadExcel}>Повторить</button>
        <details className="compensation-method"><summary>Подробности ошибки</summary><div><p>{download.message}</p></div></details>
      </div> : null}
      {state?.status === "error" && <div className="compensation-error" role="alert">
        <p>Не удалось загрузить компенсации. Повторите попытку.</p>
        <button ref={reportRetry} type="button" className="compensation-button" onClick={loadReport}>Повторить</button>
        <details className="compensation-method"><summary>Подробности ошибки</summary><div><p>{state.error}</p></div></details>
      </div>}
    </form>
    <details className="compensation-method">
      <summary>Как считается</summary>
      <div>
        {mode === "purchase-title" ? <>
          <p>{basis.priceSource} Для возврата берём дату и магазин возврата, а не исходной продажи. Это цена последнего поступления, а не цена партии.</p>
          <p>{basis.percentageSource} Например, «Иртыш Сауда ноябрь 2026 26%» означает 26%; 2026 не участвует в расчёте.</p>
          <p>{retailFallbackNotice} Для такой строки используется процент в начале названия правила скидки, а не из названия акции.</p>
        </> : <>
          <p>Розничная цена до скидки — поле «Цена» той же строки продажи или возврата в 1С. Цена другой продажи, выручка и установки цен не подставляются.</p>
          <p>Процент — только префикс названия правила скидки, например «18,57% в строке…». Название акции и числовое поле скидки не используются. Товары берутся из сегмента номенклатуры правила.</p>
        </>}
        <p>Количество — продажи со своим знаком минус абсолютное количество возвратов. Разные цены одного товара показаны отдельными строками. Компенсация на единицу = цена × процент ÷ 100. Компенсация строки = сумма на единицу × нетто количество по этой цене. Округление HALF_UP до двух знаков: сначала на единицу, затем по строке. Итоги — сумма округлённых строк, включая корректировки возвратов.</p>
        <p>В расчёт входят подтверждённые дни действия акции. Итог рассчитанной части — сумма строк, для которых известны цена, процент и количество. Если ни одной такой строки нет, 0 ₸ означает, что в итог ничего не вошло, а не нулевую компенсацию. Причины указаны отдельно.</p>
        <p>Один товар может входить в несколько активностей: компенсация рассчитывается для каждой отдельно, без распределения продаж между активностями.</p>
      </div>
    </details>
    {ready && view !== "unopened" && <CompensationPreview report={ready.report} includeIncomplete={includeIncomplete}
      open={view === "open"} onClose={() => setView("closed")} opener={reportButton} />}
  </section>;
}
