import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { Download } from "lucide-react";
import { api, ReportTransfer } from "./api";
import { CategoryChoices, categoryHierarchy, categoryRequestKeys } from "./CategoryTree";
import { OptionPicker, PeriodRow, SettingRow } from "./form-controls";
import { DAY_MS, dateNumber, periodDays, periodError, type InclusiveDateRange } from "./period";
import { ReportProgress } from "./ReportProgress";
import type {
  TurnoverOption, TurnoverOptions, TurnoverPreview, TurnoverRequest
} from "./api";
import { formatNumber } from "./format";
import { TurnoverPreviewTable } from "./TurnoverPreviewTable";
import { INDICATORS_LABEL } from "./turnover-preview/constants";
import { TurnoverIndicatorsHelp } from "./turnover-preview/IndicatorsHelp";

type ReportFormat = "sample" | "stores";
const EMPTY_OPTIONS: TurnoverOption[] = [];
type Filters = {
  store: string[]; warehouse: string; category: string[]; brand: string; search: string;
  format: ReportFormat; includeNonRetail: boolean; excludeZero: boolean; includeIncomplete: boolean;
};
type PreparedRequest = { valid: true; request: TurnoverRequest } | { valid: false; error: string };
type DownloadState = { status: "idle" } | { status: "loading"; transfer: ReportTransfer } | { status: "success" | "error"; message: string };
type ReportState =
  | { status: "idle" }
  | { status: "loading"; requestKey: string; transfer: ReportTransfer }
  | { status: "error"; requestKey: string; message: string }
  | { status: "ready"; requestKey: string; request: TurnoverRequest; report: TurnoverPreview };

function selectedNames(values: string[], options: TurnoverOption[]): string {
  const names = new Map(options.map((option) => [option.key, option.name]));
  return values.map((key) => names.get(key) ?? "Выбранное значение отсутствует в справочнике").join(", ");
}


function prepareRequest(range: InclusiveDateRange, filters: Filters, categoryKeys: string[]): PreparedRequest {
  const error = periodError(range, 2);
  if (error) return { valid: false, error };
  const detail = filters.format === "stores";
  return {
    valid: true,
    request: {
      from: range.from,
      // Dashboard and all builder controls own inclusive dates. Only the API end is exclusive.
      to: new Date(dateNumber(range.to)! + DAY_MS).toISOString().slice(0, 10),
      mode: "quantity", profile: detail ? "summary" : "sample", groupBy: "sku", sort: "name",
      storeScope: filters.includeNonRetail ? "all" : "retail",
      ...(filters.excludeZero ? { excludeZero: true } : {}),
      includeIncomplete: filters.includeIncomplete,
      ...(filters.store.length ? { store: [...filters.store].sort() } : {}),
      ...(filters.warehouse ? { warehouse: filters.warehouse } : {}),
      ...(categoryKeys.length ? { category: [...categoryKeys].sort() } : {}),
      ...(filters.brand ? { brand: filters.brand } : {}),
      ...(filters.search.trim() ? { search: filters.search.trim() } : {})
    }
  };
}

function OptionSelect({ label, value, options, disabled, onChange, placeholder }: {
  label: string; value: string; options: TurnoverOption[]; disabled?: boolean;
  onChange: (value: string) => void; placeholder: string;
}) {
  return <select className="setting-input" value={value} disabled={disabled} aria-label={label} onChange={(event) => onChange(event.target.value)}>
    <option value="">{placeholder}</option>
    {value && !options.some((option) => option.key === value) ? <option value={value}>Выбранное значение отсутствует в справочнике</option> : null}
    {options.map((option) => <option value={option.key} key={option.key}>{option.name}</option>)}
  </select>;
}

function previewDate(value: string, exclusive = false): string {
  const number = dateNumber(value);
  return number === null ? value : new Date(number - (exclusive ? DAY_MS : 0)).toISOString().slice(0, 10).split("-").reverse().join(".");
}

function ReportDialog({ report, period, open, onClose, opener }: {
  report: TurnoverPreview; period: string; open: boolean;
  onClose: () => void; opener: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const position = useRef({ top: 0, left: 0 });
  const heading = useId();

  useLayoutEffect(() => {
    const surface = dialog.current;
    if (!open || !surface) return;
    const { scrollX, scrollY } = window;
    const trigger = opener.current;
    surface.showModal();
    closeButton.current?.focus({ preventScroll: true });
    const viewport = surface.querySelector<HTMLElement>(".turnover-preview-scroll");
    viewport?.scrollTo(position.current);
    return () => {
      if (viewport) position.current = { top: viewport.scrollTop, left: viewport.scrollLeft };
      surface.close();
      trigger?.focus({ preventScroll: true });
      window.scrollTo(scrollX, scrollY);
    };
  }, [open, opener]);

  return <dialog ref={dialog} className="turnover-dialog" aria-labelledby={heading}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClose={(event) => { if (open && !event.currentTarget.open) onClose(); }}>
    <header className="turnover-dialog-header">
      <div><h2 id={heading}>Оборачиваемость</h2>
        <p>{period}</p>
      </div>
      <button ref={closeButton} type="button" className="turnover-button" onClick={onClose}>Закрыть</button>
    </header>
    <TurnoverPreviewTable report={report} open={open} />
  </dialog>;
}

export function TurnoverReport({ dateRange, onDateRangeChange }: {
  dateRange: InclusiveDateRange; onDateRangeChange: (range: InclusiveDateRange) => void;
}) {
  const headingId = useId();
  const [filters, setFilters] = useState<Filters>({
    store: [], warehouse: "", category: [], brand: "", search: "",
    format: "sample", includeNonRetail: false, excludeZero: false, includeIncomplete: false
  });
  const [options, setOptions] = useState<TurnoverOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [state, setState] = useState<ReportState>({ status: "idle" });
  const [excel, setExcel] = useState<DownloadState>({ status: "idle" });
  const [helpOpen, setHelpOpen] = useState(false);
  const [view, setView] = useState<"unopened" | "open" | "closed">("unopened");
  const jsonController = useRef<AbortController | null>(null);
  const excelController = useRef<AbortController | null>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const categories = options?.categories ?? EMPTY_OPTIONS;
  const hierarchy = useMemo(() => categoryHierarchy(categories), [categories]);
  const categoryKeys = useMemo(() => categoryRequestKeys(hierarchy, filters.category), [hierarchy, filters.category]);
  const prepared = useMemo(() => prepareRequest(dateRange, filters, categoryKeys), [dateRange.from, dateRange.to, filters, categoryKeys]);
  const requestKey = JSON.stringify(prepared.valid ? prepared.request : {
    ...filters, store: [...filters.store].sort(), category: [...categoryKeys].sort(),
    search: filters.search.trim(), from: dateRange.from, to: dateRange.to
  });
  const activeKey = useRef(requestKey);
  const current = state.status !== "idle" && state.requestKey === requestKey ? state : null;
  const ready = current?.status === "ready" ? current : null;
  const downloading = excel.status === "loading";

  useLayoutEffect(() => {
    if (activeKey.current !== requestKey) {
      activeKey.current = requestKey;
      setState({ status: "idle" });
      setExcel({ status: "idle" });
      setView("unopened");
    }
    return () => {
      jsonController.current?.abort();
      excelController.current?.abort();
      jsonController.current = excelController.current = null;
    };
  }, [requestKey]);

  useEffect(() => {
    const requestController = new AbortController();
    setOptionsError(null);
    api.turnoverOptions(requestController.signal).then((data) => {
      if (!requestController.signal.aborted) setOptions(data);
    }).catch((caught) => {
      if (!requestController.signal.aborted) setOptionsError(caught instanceof Error ? caught.message : "Не удалось загрузить справочники.");
    });
    return () => requestController.abort();
  }, [optionsAttempt]);


  const stores = options?.stores ?? EMPTY_OPTIONS;
  const brands = options?.brands ?? EMPTY_OPTIONS;
  const warehouses = (options?.warehouses ?? []).filter((warehouse) => !filters.store.length || warehouse.storeKey === null || filters.store.includes(warehouse.storeKey));
  const optionsPending = !options && !optionsError;
  const optionsUnavailable = !options && !!optionsError;
  const days = periodDays(dateRange);
  const advancedCount = Number(!!filters.warehouse) + Number(!!filters.brand)
    + Number(filters.includeNonRetail) + Number(filters.excludeZero) + Number(filters.includeIncomplete);
  const selectedFilters = [
    ...(filters.store.length ? [`Магазины: ${selectedNames(filters.store, stores)}`] : []),
    ...(filters.search.trim() ? [`Товар: ${filters.search.trim()}`] : []),
    ...(categoryKeys.length ? [`Категории: ${selectedNames(categoryKeys, categories)}`] : []),
    ...(filters.warehouse ? [`Склад: ${selectedNames([filters.warehouse], warehouses)}`] : []),
    ...(filters.brand ? [`Бренд: ${selectedNames([filters.brand], brands)}`] : []),
    ...(filters.format === "stores" ? ["По магазинам"] : []),
    ...(filters.includeNonRetail ? ["Включены офисы и отделы"] : []),
    ...(filters.excludeZero ? ["Нулевые товары исключены"] : []),
    ...(filters.includeIncomplete ? ["Включены строки без полного расчёта"] : [])
  ];

  function update<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((previous) => ({ ...previous, [key]: value }));
  }

  function updateStores(store: string[]) {
    setFilters((previous) => ({ ...previous, store, warehouse: "" }));
  }

  async function load() {
    if (!prepared.valid || jsonController.current || ready) return;
    const controller = new AbortController();
    jsonController.current = controller;
    const isCurrent = () => jsonController.current === controller && activeKey.current === requestKey;
    const transfer = new ReportTransfer();
    setState({ status: "loading", requestKey, transfer });
    try {
      const report = await api.turnoverReport(prepared.request, controller.signal, transfer);
      if (isCurrent()) setState({ status: "ready", requestKey, request: prepared.request, report });
    } catch (error) {
      if (isCurrent()) setState({ status: "error", requestKey,
        message: error instanceof Error ? error.message : "Не удалось загрузить отчёт." });
    } finally {
      if (isCurrent()) jsonController.current = null;
    }
  }

  async function download() {
    if (!ready || excelController.current) return;
    const requestController = new AbortController();
    excelController.current = requestController;
    const isCurrent = () => excelController.current === requestController && activeKey.current === ready.requestKey;
    const transfer = new ReportTransfer();
    setExcel({ status: "loading", transfer });
    try {
      const result = await api.turnoverWorkbook({ ...ready.request, generation: ready.report.generation },
        requestController.signal, transfer);
      if (!isCurrent()) return;
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExcel({ status: "success", message: `Файл ${result.filename} скачан.` });
    } catch (caught) {
      if (isCurrent()) {
        if (caught instanceof Error && "statusCode" in caught && caught.statusCode === 409) {
          setView("unopened");
          setState({ status: "error", requestKey: ready.requestKey, message: caught.message });
          setExcel({ status: "idle" });
          return;
        }
        setExcel({ status: "error", message: caught instanceof Error ? caught.message : "Не удалось сформировать Excel. Повторите выгрузку." });
      }
    } finally {
      if (isCurrent()) excelController.current = null;
    }
  }

  function cancelLoad() {
    jsonController.current?.abort();
    jsonController.current = null;
    setState({ status: "idle" });
  }

  function cancelExcel() {
    excelController.current?.abort();
    excelController.current = null;
    setExcel({ status: "idle" });
  }

  const actual = ready ? ready.report.params : null;
  const period = actual ? `${previewDate(actual.from)} — ${previewDate(actual.to, true)}` : "";

  return <section className="reports-section turnover-workspace" aria-labelledby={headingId}>
    <div className="turnover-heading">
      <div><h2 id={headingId}>Оборачиваемость</h2>
      </div>
    </div>

    <form className="turnover-form report-form" noValidate onSubmit={(event) => { event.preventDefault(); void load(); }}>
      <fieldset className="turnover-configuration setting-rows">
        <legend className="turnover-visually-hidden">Параметры отчёта</legend>
        <PeriodRow range={dateRange} error={prepared.valid ? null : prepared.error} onChange={onDateRangeChange} />
        <SettingRow label="Магазины">
          <OptionPicker label="Магазины" allLabel="Вся сеть" searchLabel="Найти магазин" options={stores} values={filters.store}
            onChange={updateStores} pending={optionsPending} unavailable={optionsUnavailable} />
          <label className="setting-check">
            <input type="checkbox" checked={filters.format === "stores"} onChange={(event) => update("format", event.target.checked ? "stores" : "sample")} />
            <span>Разбить по магазинам</span>
          </label>
        </SettingRow>
        <SettingRow label="Товары">
          <OptionPicker label="Категории" allLabel="Все категории" searchLabel="Найти категорию" options={categories}
            values={filters.category} count={categoryKeys.length} onChange={(value) => update("category", value)}
            pending={optionsPending} unavailable={optionsUnavailable}>
            {(term) => <CategoryChoices hierarchy={hierarchy} term={term} values={filters.category} onChange={(value) => update("category", value)} />}
          </OptionPicker>
          <input type="search" className="setting-input setting-search" aria-label="Товар" value={filters.search} onChange={(event) => update("search", event.target.value)} placeholder="Название, артикул, код или SKU" />
        </SettingRow>
        <details className="turnover-advanced setting-more">
          <summary>Дополнительные настройки{advancedCount ? ` (${advancedCount})` : ""}</summary>
          <div className="setting-controls">
            <OptionSelect label="Склад" value={filters.warehouse} options={warehouses} disabled={!options} onChange={(value) => update("warehouse", value)} placeholder="Все склады" />
            <OptionSelect label="Бренд" value={filters.brand} options={brands} disabled={!brands.length} onChange={(value) => update("brand", value)} placeholder="Все бренды" />
          </div>
          <div className="setting-controls">
            <label className="setting-check">
              <input type="checkbox" checked={filters.includeNonRetail} onChange={(event) => update("includeNonRetail", event.target.checked)} />
              <span>Включать офисы и отделы</span>
            </label>
            <label className="setting-check" title="Нулевой товар — остаток и продажи равны нулю каждый день периода">
              <input type="checkbox" checked={filters.excludeZero} onChange={(event) => update("excludeZero", event.target.checked)} />
              <span>Исключить нулевые товары</span>
            </label>
            <label className="setting-check">
              <input type="checkbox" checked={filters.includeIncomplete} onChange={(event) => update("includeIncomplete", event.target.checked)} />
              <span>Включить строки без полного расчёта</span>
            </label>
          </div>
        </details>

        {selectedFilters.length ? <ul className="turnover-selected" aria-label="Выбранные условия">
          {selectedFilters.map((condition) => <li key={condition}><span>{condition}</span></li>)}
        </ul> : null}
        {optionsError ? <div className="turnover-message turnover-error" role="alert">
          <strong>Не удалось загрузить список магазинов и товаров.</strong>
          <button type="button" className="turnover-button" onClick={() => setOptionsAttempt((attempt) => attempt + 1)}>Повторить</button>
          <details><summary>Подробности ошибки</summary><p>{optionsError}</p></details>
        </div> : null}
      </fieldset>

      <div className="turnover-download-actions report-form-foot">
        {ready ? <>
          <button type="button" ref={openButton} className="turnover-button turnover-primary"
            onClick={() => setView("open")}>Открыть отчёт</button>
          <button type="button" className="turnover-button" disabled={downloading} onClick={() => void download()}>
            <Download size={17} aria-hidden="true" />{downloading ? "Формируем Excel…" : "Скачать Excel"}
          </button>
          {downloading && <button type="button" className="turnover-button" onClick={cancelExcel}>Отменить</button>}
          <p className="turnover-note" role="status">{period} · строк: {formatNumber(ready.report.rows.length)}</p>
          {excel.status === "loading" && <ReportProgress transfer={excel.transfer} excel />}
        </> : current?.status === "loading" ? <>
          <ReportProgress transfer={current.transfer} />
          <button type="button" className="turnover-button" onClick={cancelLoad}>Отменить</button>
        </> : <>
          <button type="submit" className="turnover-button turnover-primary" disabled={!prepared.valid}>Загрузить отчёт</button>
          {prepared.valid && days !== null && <p className="turnover-note">{formatNumber(days)} дн., обе даты включены</p>}
        </>}
        <button type="button" className="report-help" onClick={() => setHelpOpen(true)}>{INDICATORS_LABEL}</button>
      </div>
      {current?.status === "error" && <p className="turnover-message turnover-error" role="alert">{current.message}</p>}
      {ready && excel.status === "error" && <p className="turnover-message turnover-error" role="alert">{excel.message}</p>}
      {ready && excel.status === "success" && <p className="turnover-message turnover-success" role="status">{excel.message}</p>}
    </form>
    {helpOpen && <TurnoverIndicatorsHelp onClose={() => setHelpOpen(false)} />}
    {ready && view !== "unopened" && <ReportDialog report={ready.report} period={period}
      open={view === "open"} onClose={() => setView("closed")} opener={openButton} />}
  </section>;
}
