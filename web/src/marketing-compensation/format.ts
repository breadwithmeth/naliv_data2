export const moneyFormatter = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const decimalFormatter = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 6 });
export const dateFormatter = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
export const unavailableCoverage = "В запрошенном периоде нет подтверждённых дней для расчёта.";
export const noAmount = "Нет рассчитанных строк";

export function money(value: number | null): string {
  return value === null ? "Нет данных" : `${moneyFormatter.format(value)} ₸`;
}

export function quantity(value: number | null): string {
  return value === null ? "Нет данных" : decimalFormatter.format(value);
}

export function dateLabel(date: string): string {
  return dateFormatter.format(new Date(date));
}

// API response ends are exclusive; display the last included calendar day.
export function lastIncludedDate(toExclusive: string): string {
  return new Date(Date.parse(toExclusive) - 86_400_000).toISOString().slice(0, 10);
}

export function periodLabel(from: string, toExclusive: string): string {
  return `${dateLabel(from)} — ${dateLabel(lastIncludedDate(toExclusive))}`;
}
