import { AtomicTurnoverCalendar, packTurnoverDays, type TurnoverDailySeries } from "./turnover-history.js";
import type { TurnoverPreview, TurnoverPreviewRow } from "./turnover-types.js";

type WireRow = Omit<TurnoverPreviewRow, "daily"> & { daily?: TurnoverPreviewRow["daily"]; dailySeries?: TurnoverDailySeries };
export type TurnoverPreviewWire = Omit<TurnoverPreview, "rows"> & { rows: WireRow[] };

/** Rows are packed one by one while the response is written, so the days of the whole report never coexist. */
export function packTurnoverPreview(preview: TurnoverPreview): unknown {
  return { ...preview, rows: preview.rows.map(row => ({
    toJSON(): WireRow {
      const { daily, ...fields } = row;
      return daily.length ? { ...fields, dailySeries: packTurnoverDays(daily) } : { ...fields, daily };
    }
  })) };
}

/** Restores the rows in place; days are expanded only when a row is read. */
export function unpackTurnoverPreview(wire: TurnoverPreviewWire): TurnoverPreview {
  const dates: string[] = [];
  for (let day = Date.parse(wire.params.from), end = Date.parse(wire.params.to); day < end; day += 86_400_000) dates.push(new Date(day).toISOString().slice(0, 10));
  const calendar = new AtomicTurnoverCalendar(dates);
  for (const row of wire.rows) if (row.dailySeries) {
    calendar.restore(row, row.dailySeries);
    delete row.dailySeries;
  }
  return wire as TurnoverPreview;
}
