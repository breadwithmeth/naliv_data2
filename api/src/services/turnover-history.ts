import type { TurnoverDailyRow } from "./turnover-types.js";

type Amount = "quantity" | "stockCost" | "salesQty" | "salesCost" | "revenue";
type Column = number | null | Float64Array;

// A NaN slot denotes only null. Exact text is sparse and stored separately
// when the number column cannot represent the source decimal.
function column(days: readonly TurnoverDailyRow[], field: Amount): Column {
  const first = days[0]![field];
  for (let i = 1; i < days.length; i++) {
    if (Object.is(first, days[i]![field])) continue;
    const values = new Float64Array(days.length);
    values.fill(first ?? NaN, 0, i);
    for (; i < days.length; i++) values[i] = days[i]![field] ?? NaN;
    return values;
  }
  return first;
}

function at(values: Column, index: number) {
  if (!(values instanceof Float64Array)) return values;
  const value = values[index]!;
  return Number.isNaN(value) ? null : value;
}

type History = Record<Amount, Column> & { unit: string; unitKey?: string;
  estimates?: Uint8Array; exact?: Map<number, NonNullable<TurnoverDailyRow["exact"]>> };

const AMOUNTS = ["quantity", "stockCost", "salesQty", "salesCost", "revenue"] as const;
/**
 * Daily rows of one report row as columns in `AMOUNTS` order; one value stands for a constant column. A year of
 * day objects for every row does not fit into one JSON response.
 */
export type TurnoverDailySeries = {
  unit: string; unitKey?: string; amounts: (number | null | (number | null)[])[];
  estimates?: [day: number, flags: number][]; exact?: [day: number, values: NonNullable<TurnoverDailyRow["exact"]>][];
};

export function packTurnoverDays(days: readonly TurnoverDailyRow[]): TurnoverDailySeries {
  const first = days[0]!, estimates: TurnoverDailySeries["estimates"] = [], exact: TurnoverDailySeries["exact"] = [];
  days.forEach((day, index) => {
    const flags = (day.stockCostEstimated ? 1 : 0) | (day.salesCostEstimated ? 2 : 0);
    if (flags) estimates.push([index, flags]);
    if (day.exact) exact.push([index, day.exact]);
  });
  return {
    unit: first.unit, ...(first.unitKey === undefined ? {} : { unitKey: first.unitKey }),
    amounts: AMOUNTS.map(field => days.every(day => day[field] === first[field]) ? first[field] : days.map(day => day[field])),
    ...(estimates.length ? { estimates } : {}), ...(exact.length ? { exact } : {})
  };
}

function replaceDaily(this: { daily: TurnoverDailyRow[] }, value: TurnoverDailyRow[]) {
  Object.defineProperty(this, "daily", { configurable: true, enumerable: true, writable: true, value });
}

/** Only for makeRow's complete, single-unit, calendar-ordered SKU/store history. */
export class AtomicTurnoverCalendar {
  private last?: { history: History; days: TurnoverDailyRow[] };

  constructor(private readonly dates: readonly string[]) {}

  retain(row: { daily: TurnoverDailyRow[] }, days: readonly TurnoverDailyRow[]) {
    let estimates: Uint8Array | undefined;
    let exact: History["exact"];
    for (let i = 0; i < days.length; i++) {
      const day = days[i]!;
      const flags = (day.stockCostEstimated ? 1 : 0) | (day.salesCostEstimated ? 2 : 0);
      if (flags) (estimates ??= new Uint8Array(days.length))[i] = flags;
      if (day.exact) (exact ??= new Map()).set(i, day.exact);
    }
    const history: History = {
      unit: days[0]!.unit, unitKey: days[0]!.unitKey, estimates, exact,
      quantity: column(days, "quantity"), stockCost: column(days, "stockCost"), salesQty: column(days, "salesQty"),
      salesCost: column(days, "salesCost"), revenue: column(days, "revenue")
    };
    this.attach(row, history);
  }

  /** Attaches the lazily expanded days of a received series. */
  restore(row: object, { unit, unitKey, amounts, estimates, exact }: TurnoverDailySeries) {
    const flags = estimates && new Uint8Array(this.dates.length);
    for (const [day, value] of estimates ?? []) flags![day] = value;
    const columns = amounts.map((values): Column => Array.isArray(values) ? Float64Array.from(values, value => value ?? NaN) : values);
    this.attach(row, { unit, unitKey, estimates: flags, exact: exact && new Map(exact),
      quantity: columns[0]!, stockCost: columns[1]!, salesQty: columns[2]!, salesCost: columns[3]!, revenue: columns[4]! });
  }

  private attach(row: object, history: History) {
    // The getter closes over the compact record, never the source row or days.
    Object.defineProperty(row, "daily", {
      configurable: true, enumerable: true, get: this.expand.bind(this, history), set: replaceDaily
    });
  }

  private expand(history: History): TurnoverDailyRow[] {
    // XLSX reads several columns of one row; never cache the whole report.
    if (this.last?.history === history) return this.last.days;
    const days = this.dates.map((date, i) => {
      const flags = history.estimates?.[i] ?? 0;
      const exact = history.exact?.get(i);
      return {
        date, unit: history.unit, unitKey: history.unitKey, quantity: at(history.quantity, i), stockCost: at(history.stockCost, i),
        ...(flags & 1 ? { stockCostEstimated: true } : {}),
        ...(flags & 2 ? { salesCostEstimated: true } : {}),
        ...(exact ? { exact } : {}),
        salesQty: at(history.salesQty, i), salesCost: at(history.salesCost, i), revenue: at(history.revenue, i),
        weight: this.dates.length > 1 && (i === 0 || i === this.dates.length - 1) ? 0.5 : 1
      };
    });
    this.last = { history, days };
    return days;
  }
}
