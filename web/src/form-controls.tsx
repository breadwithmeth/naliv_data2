import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { formatNumber } from "./format";
import { presetRange, type InclusiveDateRange, type PeriodPreset } from "./period";

/** One labelled line of a report form. */
export function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return <div className="setting-row" role="group" aria-labelledby={id}>
    <span className="setting-label" id={id}>{label}</span>
    <div className="setting-controls">{children}</div>
  </div>;
}

const PERIOD_PRESETS: { key: PeriodPreset; label: string }[] = [
  { key: "previous-month", label: "Прошлый месяц" }, { key: "current-month", label: "Текущий месяц" },
  { key: "last-30-days", label: "30 дней" }, { key: "previous-quarter", label: "Прошлый квартал" }
];

export function PeriodRow({ range, error, onChange }: {
  range: InclusiveDateRange; error: string | null; onChange: (range: InclusiveDateRange) => void;
}) {
  const errorId = useId();
  const update = (next: InclusiveDateRange) => { if (next.from !== range.from || next.to !== range.to) onChange(next); };
  const invalid = { "aria-invalid": error !== null, "aria-describedby": error ? errorId : undefined };
  return <SettingRow label="Период">
    <div className="period-inputs">
      <input type="date" className="setting-input" aria-label="С" value={range.from} {...invalid} onChange={event => update({ ...range, from: event.target.value })} />
      <span aria-hidden="true">—</span>
      <input type="date" className="setting-input" aria-label="По" value={range.to} {...invalid} onChange={event => update({ ...range, to: event.target.value })} />
    </div>
    <Segmented label="Быстрый выбор периода" options={PERIOD_PRESETS}
      value={PERIOD_PRESETS.find(({ key }) => { const preset = presetRange(key); return preset.from === range.from && preset.to === range.to; })?.key}
      onChange={key => update(presetRange(key))} />
    {error && <p className="setting-error" id={errorId} role="status">{error}</p>}
  </SettingRow>;
}

export function Segmented<K extends string>({ label, options, value, onChange }: {
  label: string; options: readonly { key: K; label: string }[]; value: K | undefined; onChange: (key: K) => void;
}) {
  return <div className="segmented-control setting-segments" role="group" aria-label={label}>
    {options.map(option => <button type="button" key={option.key} aria-pressed={option.key === value} onClick={() => onChange(option.key)}>{option.label}</button>)}
  </div>;
}

export type PickerOption = { key: string; name: string; detail?: string };

/**
 * A compact button that opens a searchable list. `values` empty means everything.
 * `single` picks one value and closes; `children` replaces the plain list, for example with a tree.
 */
export function OptionPicker({ label, allLabel, searchLabel, options, values, onChange, single, count = values.length, pending, unavailable, children }: {
  label: string; allLabel: string; searchLabel: string; options: readonly PickerOption[]; values: readonly string[];
  onChange: (values: string[]) => void; single?: boolean; count?: number; pending?: boolean; unavailable?: boolean;
  children?: (term: string) => ReactNode;
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const term = search.trim().toLocaleLowerCase("ru-RU");
  const visible = children ? null : options.filter(option => `${option.name} ${option.key}`.toLocaleLowerCase("ru-RU").includes(term));

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open]);

  function close() {
    setOpen(false);
    root.current?.querySelector("summary")?.focus({ preventScroll: true });
  }

  const text = count === 0 ? allLabel : count === 1 && values.length === 1 ? options.find(({ key }) => key === values[0])?.name ?? "Выбранное значение отсутствует в справочнике"
    : `Выбрано: ${formatNumber(count)}`;
  return <details ref={root} className="picker" open={open} data-active={count > 0 || undefined}
    onToggle={event => setOpen(event.currentTarget.open)}
    onKeyDown={event => {
      if (event.key !== "Escape" || !open) return;
      // Close only the list, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    <summary><span className="turnover-visually-hidden">{label}: </span><span className="picker-text">{text}</span><ChevronDown size={15} aria-hidden="true" /></summary>
    <div className="picker-panel">
      <input type="search" className="setting-input" aria-label={searchLabel} placeholder={searchLabel} value={search}
        disabled={pending || unavailable} onChange={event => setSearch(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
      {children ? children(term) : <div className="picker-options" role="group" aria-label={label}>
        {single && !term && <button type="button" aria-pressed={!values.length} onClick={() => { onChange([]); close(); }}>{allLabel}</button>}
        {visible?.map(option => single
          ? <button type="button" key={option.key} aria-pressed={values[0] === option.key} onClick={() => { onChange([option.key]); close(); }}>{option.name}</button>
          : <label key={option.key}><input type="checkbox" checked={values.includes(option.key)} onChange={event => onChange(
            event.target.checked ? [...values, option.key] : values.filter(key => key !== option.key))} />
          <span>{option.name}</span>{option.detail && <small>{option.detail}</small>}</label>)}
      </div>}
      {pending ? <p className="turnover-note" role="status">Загружаем список…</p>
        : unavailable ? <p className="turnover-note">Список недоступен.</p>
          : !options.length ? <p className="turnover-note">Список пуст.</p>
            : visible?.length === 0 ? <p className="turnover-note" role="status">Ничего не найдено.</p> : null}
      {!single && <button type="button" className="picker-clear" disabled={!values.length} onClick={() => onChange([])}>Очистить выбор</button>}
    </div>
  </details>;
}
