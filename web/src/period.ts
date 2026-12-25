import type { ReportDateRange } from "./api";

export const DAY_MS = 86_400_000;
export type InclusiveDateRange = Required<Pick<ReportDateRange, "from" | "to">>;
export type PeriodPreset = "previous-month" | "current-month" | "last-30-days" | "previous-quarter";

export function dateNumber(value: string | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const number = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(number) && new Date(number).toISOString().slice(0, 10) === value ? number : null;
}

/** Calendar days of the inclusive range, or null while a date is missing or the order is wrong. */
export function periodDays({ from, to }: InclusiveDateRange): number | null {
  const start = dateNumber(from), end = dateNumber(to);
  return start !== null && end !== null && end >= start ? (end - start) / DAY_MS + 1 : null;
}

/** Why the range cannot be requested, or null when it can. */
export function periodError(range: InclusiveDateRange, minDays: number): string | null {
  if (dateNumber(range.from) === null || dateNumber(range.to) === null) return "Укажите обе даты периода.";
  const days = periodDays(range);
  if (days === null) return "Дата «По» должна быть не раньше даты «С».";
  return days < minDays || days > 366 ? `Выберите от ${minDays} до 366 календарных дней.` : null;
}

export function presetRange(preset: PeriodPreset, now = new Date()): InclusiveDateRange {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  const quarter = Math.floor(month / 3) * 3;
  const [from, to] = {
    "previous-month": [Date.UTC(year, month - 1, 1), Date.UTC(year, month, 0)],
    "current-month": [Date.UTC(year, month, 1), Date.UTC(year, month + 1, 0)],
    "last-30-days": [Date.UTC(year, month, day - 30), Date.UTC(year, month, day - 1)],
    "previous-quarter": [Date.UTC(year, quarter - 3, 1), Date.UTC(year, quarter, 0)]
  }[preset];
  return { from: new Date(from).toISOString().slice(0, 10), to: new Date(to).toISOString().slice(0, 10) };
}
