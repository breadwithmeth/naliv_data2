import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import { api, ReportTransfer } from "./api";
import { ReportProgress } from "./ReportProgress";
import type {
  CompensationActivityOption, CompensationCalculationMode, MarketingCompensationFilters, MarketingCompensationReport
} from "./api";
import { OptionPicker, PeriodRow, Segmented, SettingRow } from "./form-controls";
import { formatNumber } from "./format";
import { periodError, type InclusiveDateRange } from "./period";
import { ActionGroup, CalculationMethod, ExcelDownload } from "./marketing-compensation/actions";
import { CompensationPreview } from "./marketing-compensation/CompensationPreview";
import { CoverageSummary } from "./marketing-compensation/parts";
import type { DownloadState, LoadResult, ReportSettings } from "./marketing-compensation/types";

const MODES: { key: CompensationCalculationMode; label: string }[] = [
  { key: "purchase-title", label: "По закупу" }, { key: "retail-rule", label: "По рознице (прежний)" }
];
/** Typing a year passes through several valid dates; only the settled period is requested. */
const LIST_DELAY_MS = 300;

export function MarketingCompensation({ dateRange, onDateRangeChange }: {
  dateRange: InclusiveDateRange; onDateRangeChange: (range: InclusiveDateRange) => void;
}) {
  const headingId = useId();
  const [settings, setSettings] = useState<ReportSettings>({ includeIncomplete: false, calculationMode: "purchase-title" });
  const [activityKey, setActivityKey] = useState("");
  const [options, setOptions] = useState<LoadResult<CompensationActivityOption[]> | { status: "loading" }>({ status: "loading" });
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [state, setState] = useState<LoadResult<{
    report: MarketingCompensationReport; filters: MarketingCompensationFilters;
  }> | { status: "loading"; transfer: ReportTransfer } | null>(null);
  const [view, setView] = useState<"unopened" | "open" | "closed">("unopened");
  const [download, setDownload] = useState<DownloadState | null>(null);
  const requests = useRef<{ report?: AbortController; excel?: AbortController }>({});
  const openButton = useRef<HTMLButtonElement>(null);
  const error = periodError(dateRange, 1);
  const ready = state?.status === "success" ? state.data : null;
  const coverage = ready?.report.coverage;
  const canExport = coverage && coverage.status !== "unavailable" && coverage.from !== null && coverage.toExclusive !== null;
  const activities = options.status === "success" ? options.data : [];

  useLayoutEffect(() => {
    const active = requests.current;
    return () => {
      active.report?.abort();
      active.excel?.abort();
      active.report = active.excel = undefined;
    };
  }, []);

  useEffect(() => {
    if (error) return;
    const controller = new AbortController();
    setOptions({ status: "loading" });
    const timer = window.setTimeout(() => {
      api.marketingCompensationActivities({ from: dateRange.from, to: dateRange.to }, controller.signal).then(data => {
        if (!controller.signal.aborted) setOptions({ status: "success", data: data.activities });
      }).catch((caught: unknown) => {
        if (!controller.signal.aborted) setOptions({ status: "error", error: caught instanceof Error ? caught.message : "Не удалось загрузить список активностей." });
      });
    }, LIST_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [dateRange.from, dateRange.to, error, optionsAttempt]);

  function cancelDownload() {
    requests.current.excel?.abort();
    requests.current.excel = undefined;
    setDownload(null);
  }

  function cancelReport() {
    requests.current.report?.abort();
    requests.current.report = undefined;
    setState(null);
    setView("unopened");
  }

  function invalidate() {
    cancelReport();
    cancelDownload();
  }

  function changePeriod(range: InclusiveDateRange) {
    // A new period discards period-specific choices and work, but keeps calculation settings.
    invalidate();
    setActivityKey("");
    onDateRangeChange(range);
  }

  function changeSettings(next: Partial<ReportSettings>) {
    invalidate();
    setSettings({ ...settings, ...next });
  }

  async function loadReport() {
    const active = requests.current;
    if (error || active.report || ready) return;
    const filters = { ...dateRange, activityKey: activityKey || undefined, ...settings };
    const controller = new AbortController();
    active.report = controller;
    const transfer = new ReportTransfer();
    setState({ status: "loading", transfer });
    try {
      const data = await api.marketingCompensationReport(filters, controller.signal, transfer);
      if (active.report !== controller) return;
      setState({ status: "success", data: { report: data, filters } });
    } catch (caught: unknown) {
      if (active.report !== controller) return;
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
      setDownload({ status: "success", message: `Файл «${result.filename}» подготовлен для скачивания.` });
    } catch (caught: unknown) {
      if (active.excel !== controller) return;
      setDownload({ status: "error", message: caught instanceof Error ? caught.message : "Не удалось скачать Excel. Повторите выгрузку." });
    } finally {
      if (active.excel === controller) active.excel = undefined;
    }
  }

  return <section className="reports-section compensation-workspace" aria-labelledby={headingId}>
    <h2 className="report-title" id={headingId}>Компенсации</h2>
    <form className="report-form" noValidate onSubmit={(event) => { event.preventDefault(); void loadReport(); }}>
      <div className="setting-rows">
        <PeriodRow range={dateRange} error={error} onChange={changePeriod} />
        <SettingRow label="Акция">
          <OptionPicker label="Акция" allLabel="Все акции" searchLabel="Найти акцию" single options={activities}
            values={activityKey ? [activityKey] : []} pending={options.status === "loading"} unavailable={options.status === "error"}
            onChange={([key = ""]) => { if (key !== activityKey) { invalidate(); setActivityKey(key); } }} />
          {error ? null : options.status === "loading" ? <span className="compensation-note" role="status">Загружаем список…</span>
            : options.status === "success" ? <span className="compensation-note">{activities.length ? `Акций за период: ${formatNumber(activities.length)}` : "Акций за выбранный период нет"}</span>
              : <div className="compensation-error" role="alert">
                <p>Не удалось загрузить список акций. Отчёт по всем акциям можно загрузить без него.</p>
                <button type="button" className="compensation-button" onClick={() => setOptionsAttempt(attempt => attempt + 1)}>Повторить</button>
                <details className="compensation-method"><summary>Подробности ошибки</summary><div><p>{options.error}</p></div></details>
              </div>}
        </SettingRow>
        <SettingRow label="Расчёт">
          <Segmented label="Цена и процент для расчёта" options={MODES} value={settings.calculationMode}
            onChange={calculationMode => { if (calculationMode !== settings.calculationMode) changeSettings({ calculationMode }); }} />
        </SettingRow>
        <SettingRow label="Строки">
          <label className="setting-check">
            <input type="checkbox" checked={settings.includeIncomplete} onChange={(event) => changeSettings({ includeIncomplete: event.target.checked })} />
            <span>Включить строки без полного расчёта</span>
          </label>
        </SettingRow>
      </div>
      <div className="report-form-foot">
        <ActionGroup state={state?.status}>
          {ready ? <button ref={openButton} type="button" className="compensation-button compensation-primary" onClick={() => setView("open")}>Открыть отчёт</button>
            : state?.status === "loading" ? <>
              <ReportProgress transfer={state.transfer} />
              <button type="button" className="compensation-button" onClick={cancelReport}>Отменить</button>
            </> : state?.status === "error" ? <div className="compensation-error" role="alert">
              <p>Не удалось загрузить компенсации. Повторите попытку.</p>
              <button type="button" className="compensation-button" onClick={loadReport}>Повторить</button>
              <details className="compensation-method"><summary>Подробности ошибки</summary><div><p>{state.error}</p></div></details>
            </div> : <button type="submit" className="compensation-button compensation-primary" disabled={error !== null}>Загрузить отчёт</button>}
        </ActionGroup>
        {canExport && <ExcelDownload state={download} onStart={downloadExcel} onCancel={cancelDownload} />}
        {coverage && <CoverageSummary coverage={coverage} announce />}
        <CalculationMethod mode={settings.calculationMode} />
      </div>
    </form>
    {ready && view !== "unopened" && <CompensationPreview report={ready.report} includeIncomplete={settings.includeIncomplete}
      open={view === "open"} onClose={() => setView("closed")} opener={openButton}
      excel={canExport && <ExcelDownload state={download} onStart={downloadExcel} onCancel={cancelDownload} />} />}
  </section>;
}
