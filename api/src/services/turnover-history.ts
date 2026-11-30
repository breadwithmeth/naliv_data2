import type { TurnoverDailyRow } from "./turnover-types.js";

type Amount = "quantity" | "stockCost" | "salesQty" | "salesCost" | "revenue";
type Column = number | null | Float64Array;

// Atomic facts have already passed numberOrNull / sumNullable. A NaN slot
// therefore denotes only null; every financial number remains an IEEE double.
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

type History = Record<Amount, Column> & { unit: string; unitKey?: string; entries: Uint8Array | undefined };

function replaceDaily(this: { daily: TurnoverDailyRow[] }, value: TurnoverDailyRow[]) {
  Object.defineProperty(this, "daily", { configurable: true, enumerable: true, writable: true, value });
}

/** Only for makeRow's complete, single-unit, calendar-ordered SKU/store history. */
export class AtomicTurnoverCalendar {
  private last?: { history: History; days: TurnoverDailyRow[] };

  constructor(private readonly dates: readonly string[]) {}

  retain(row: { daily: TurnoverDailyRow[] }, days: readonly TurnoverDailyRow[]) {
    let entries: Uint8Array | undefined;
    for (let i = 0; i < days.length; i++) {
      if (days[i]!.stockCostFromEntry) (entries ??= new Uint8Array(days.length))[i] = 1;
    }
    const history: History = {
      unit: days[0]!.unit, unitKey: days[0]!.unitKey, entries,
      quantity: column(days, "quantity"), stockCost: column(days, "stockCost"), salesQty: column(days, "salesQty"),
      salesCost: column(days, "salesCost"), revenue: column(days, "revenue")
    };
    // The getter closes over the compact record, never the source row or days.
    Object.defineProperty(row, "daily", {
      configurable: true, enumerable: true, get: this.expand.bind(this, history), set: replaceDaily
    });
  }

  private expand(history: History): TurnoverDailyRow[] {
    // XLSX reads several columns of one row; never cache the whole report.
    if (this.last?.history === history) return this.last.days;
    const days = this.dates.map((date, i) => ({
      date, unit: history.unit, unitKey: history.unitKey, quantity: at(history.quantity, i), stockCost: at(history.stockCost, i),
      ...(history.entries?.[i] ? { stockCostFromEntry: true } : {}),
      salesQty: at(history.salesQty, i), salesCost: at(history.salesCost, i), revenue: at(history.revenue, i),
      weight: this.dates.length > 1 && (i === 0 || i === this.dates.length - 1) ? 0.5 : 1
    }));
    this.last = { history, days };
    return days;
  }
}
