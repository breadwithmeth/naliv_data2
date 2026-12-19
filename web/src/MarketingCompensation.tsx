import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Download } from "lucide-react";
import { api, ReportTransfer } from "./api";
import { ReportProgress } from "./ReportProgress";
import type {
  CompensationActivityOption, MarketingCompensationFilters, MarketingCompensationReport
} from "./api";
import { compensationBases, retailFallbackNotice } from "../../api/src/services/marketing-compensation-presentation";
import { CompensationPreview } from "./marketing-compensation/CompensationPreview";
import { CompensationResults } from "./marketing-compensation/CompensationResults";
import { dateLabel } from "./marketing-compensation/format";
import { CoverageSummary } from "./marketing-compensation/parts";
import type { DownloadState, InclusiveDateRange, LoadResult, ReportSettings } from "./marketing-compensation/types";

export { CompensationResults };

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
