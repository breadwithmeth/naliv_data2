// Pure arithmetic of the sales plan, mirroring the "Расчет плана продаж" workbook:
//   plan of a month -> share of three ten-day periods -> share of a day inside its period.
// Shares are averaged over the same month of previous years ("three yardsticks").

export type DayAmount = { day: number; revenue: number };
export type BaseMonth = { month: string; days: DayAmount[] };
export type PeriodIndex = 0 | 1 | 2;

export const periodOf = (day: number): PeriodIndex => day <= 10 ? 0 : day <= 20 ? 1 : 2;
export const periodRange = (period: PeriodIndex, daysInMonth: number): [number, number] =>
  period === 0 ? [1, 10] : period === 1 ? [11, 20] : [21, daysInMonth];

export type MonthShares = {
  /** Months that contributed, in the order given. */
  usedMonths: string[];
  /** Share of each ten-day period in the month; sums to 1. */
  periodShares: [number, number, number];
  /** Share of each day inside its own period (index day-1); sums to 1 within a period. */
  dayShares: number[];
  /** False when no base month had sales, so shares are an even split. */
  hasBase: boolean;
};

export function monthLength(month: string): number {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, mon, 0)).getUTCDate();
}

export function addMonths(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (mon - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthShares(bases: readonly BaseMonth[], daysInMonth: number): MonthShares {
  const used: { month: string; byDay: Map<number, number>; period: [number, number, number]; total: number }[] = [];
  for (const base of bases) {
    const byDay = new Map<number, number>();
    for (const { day, revenue } of base.days) byDay.set(day, (byDay.get(day) ?? 0) + revenue);
    const period: [number, number, number] = [0, 0, 0];
    for (const [day, revenue] of byDay) period[periodOf(day)] += revenue;
    const total = period[0] + period[1] + period[2];
    if (total > 0) used.push({ month: base.month, byDay, period, total });
  }
  const evenDays = new Array<number>(daysInMonth).fill(0);
  for (const period of [0, 1, 2] as const) {
    const [from, to] = periodRange(period, daysInMonth);
    for (let day = from; day <= to; day++) evenDays[day - 1] = 1 / (to - from + 1);
  }
  if (!used.length) {
    const lengths = [0, 1, 2].map((p) => { const [a, b] = periodRange(p as PeriodIndex, daysInMonth); return b - a + 1; });
    return { usedMonths: [], periodShares: [lengths[0]! / daysInMonth, lengths[1]! / daysInMonth, lengths[2]! / daysInMonth], dayShares: evenDays, hasBase: false };
  }
  const periodShares: [number, number, number] = [0, 0, 0];
  for (const m of used) for (const p of [0, 1, 2] as const) periodShares[p] += m.period[p] / m.total / used.length;
  const dayShares = new Array<number>(daysInMonth).fill(0);
  for (const period of [0, 1, 2] as const) {
    const [from, to] = periodRange(period, daysInMonth);
    const raw: number[] = [];
    for (let day = from; day <= to; day++) {
      const shares = used.filter((m) => m.period[period] > 0).map((m) => (m.byDay.get(day) ?? 0) / m.period[period]);
      raw.push(shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 0);
    }
    const sum = raw.reduce((a, b) => a + b, 0);
    for (let day = from; day <= to; day++) dayShares[day - 1] = sum > 0 ? raw[day - from]! / sum : 1 / (to - from + 1);
  }
  return { usedMonths: used.map((m) => m.month), periodShares, dayShares, hasBase: true };
}

/** The workbook types shares rounded to 0.01%; scaling back to 1 keeps the days adding up to the plan. */
export function roundShares(shares: MonthShares, daysInMonth: number): MonthShares {
  const rounded = (values: number[]) => { const r = values.map((v) => Math.round(v * 10_000) / 10_000); const total = r.reduce((a, b) => a + b, 0); return total > 0 ? r.map((v) => v / total) : values; };
  const dayShares = [...shares.dayShares];
  for (const period of [0, 1, 2] as const) {
    const [from, to] = periodRange(period, daysInMonth);
    dayShares.splice(from - 1, to - from + 1, ...rounded(dayShares.slice(from - 1, to)));
  }
  return { ...shares, periodShares: rounded(shares.periodShares) as [number, number, number], dayShares };
}

export type PlanDay = { day: number; period: PeriodIndex; periodShare: number; dayShare: number; share: number; plan: number };
export type PlanPeriod = { period: PeriodIndex; fromDay: number; toDay: number; share: number; plan: number };

export function allocatePlan(plan: number, shares: MonthShares, daysInMonth: number): { periods: PlanPeriod[]; days: PlanDay[] } {
  const periods = ([0, 1, 2] as const).map((period) => {
    const [fromDay, toDay] = periodRange(period, daysInMonth);
    return { period, fromDay, toDay, share: shares.periodShares[period], plan: plan * shares.periodShares[period] };
  });
  const days = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1, period = periodOf(day), periodShare = shares.periodShares[period], dayShare = shares.dayShares[i]!;
    return { day, period, periodShare, dayShare, share: periodShare * dayShare, plan: plan * periodShare * dayShare };
  });
  return { periods, days };
}

/** Fact of the elapsed part of a month against the plan of the same days. */
export type FactSummary = { actual: number; planToDate: number; deviation: number; completion: number | null };

export function factSummary(actual: number, planToDate: number): FactSummary {
  return { actual, planToDate, deviation: actual - planToDate, completion: planToDate > 0 ? actual / planToDate : null };
}

/** Sums plan and fact over days 1..factDays (the elapsed days that have data). */
export function compareDays(days: readonly { day: number; plan: number }[], actualByDay: ReadonlyMap<number, number>, factDays: number): FactSummary {
  let actual = 0, planToDate = 0;
  for (const d of days) if (d.day <= factDays) { actual += actualByDay.get(d.day) ?? 0; planToDate += d.plan; }
  return factSummary(actual, planToDate);
}
