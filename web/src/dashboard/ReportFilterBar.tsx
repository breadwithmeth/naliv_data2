import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReloadCoverage, SalesPeriod } from "../api";
import { formatDate } from "../format";
import type { DateRangeValue } from "./types";
import { periodOptions, currentMonthRange } from "./shared";

export function SeriesGrouping({ period, onChange, label }: { period: SalesPeriod; onChange: (period: SalesPeriod) => void; label: string }) {
  return <div className="segmented-control" role="group" aria-label={label}>
    {periodOptions.map((option) => <button key={option.value} className={period === option.value ? "active" : ""} type="button" aria-pressed={period === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

export function ReportFilterBar({ dateRange, onDateRangeChange }: {
  dateRange: DateRangeValue;
  onDateRangeChange: (dateRange: DateRangeValue) => void;
}) {
  const [draftRange, setDraftRange] = useState<DateRangeValue>(dateRange);

  useEffect(() => {
    setDraftRange(dateRange);
  }, [dateRange.from, dateRange.to]);

  const defaultRange = currentMonthRange();
  const isDefaultRange =
    draftRange.from === defaultRange.from && draftRange.to === defaultRange.to;
  const hasChanges =
    draftRange.from !== dateRange.from || draftRange.to !== dateRange.to;
  const invalidRange = !draftRange.from || !draftRange.to || draftRange.from > draftRange.to;

  return (
    <div className="report-controls">
      <div className="date-range-control" aria-label="Диапазон дат отчета">
        <label>
          <span>С</span>
          <input
            type="date"
            value={draftRange.from}
            max={draftRange.to || undefined}
            onChange={(event) =>
              setDraftRange({ ...draftRange, from: event.target.value })
            }
          />
        </label>
        <label>
          <span>По</span>
          <input
            type="date"
            value={draftRange.to}
            min={draftRange.from || undefined}
            onChange={(event) =>
              setDraftRange({ ...draftRange, to: event.target.value })
            }
          />
        </label>
        {isDefaultRange ? null : (
          <button
            className="date-reset-button"
            type="button"
            onClick={() => {
              setDraftRange(defaultRange);
              onDateRangeChange(defaultRange);
            }}
            title="Вернуть текущий месяц"
          >
            <RotateCcw size={15} />
            <span>Текущий месяц</span>
          </button>
        )}
        <button
          className="date-apply-button"
          type="button"
          disabled={!hasChanges || invalidRange}
          onClick={() => onDateRangeChange(draftRange)}
        >
          Применить
        </button>
      </div>
      {hasChanges ? <span className="context-note date-range-state" role="status">{invalidRange ? "Укажите обе даты: начало периода не должно быть позже окончания." : `Данные пока за ${formatDate(dateRange.from)} — ${formatDate(dateRange.to)}. Примените новый период, чтобы обновить показатели.`}</span> : null}
    </div>
  );
}

export function ReloadCoverageNotice({ coverage }: { coverage: ReloadCoverage }) {
  if (coverage.status !== "partial" || coverage.reason !== "open_period") return null;
  let loadedThrough: string | null = null;
  if (coverage.verifiedThrough) {
    const lastDay = new Date(coverage.verifiedThrough);
    lastDay.setUTCDate(lastDay.getUTCDate() - 1);
    loadedThrough = lastDay.toLocaleDateString("ru-RU", { timeZone: "UTC" });
  }
  return (
    <p className="metric-note warning" role="note">
      {loadedThrough ? `Данные загружены по ${loadedThrough};` : "Проверенная дата загрузки недоступна;"}
      {" "}текущий период не завершён. Итоги предварительные.
    </p>
  );
}
