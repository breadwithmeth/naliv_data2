import type { SyncRun, SyncSchedulerStatus, SyncTableFreshness } from "../api";
import { formatDate, formatDateTime, formatNumber } from "../format";

export const syncStatusLabels: Record<string, string> = {
  success: "успех",
  failed: "ошибка",
  interrupted: "прерван",
  running: "выполняется"
};

export const syncModeLabels: Record<string, string> = {
  scheduled: "расписание",
  explicit: "вручную"
};

export function syncStatusClass(status: string | null | undefined) {
  if (status === "success") {
    return "active";
  }

  if (status === "failed") {
    return "failed";
  }

  return "upcoming";
}

export function syncStatusLabel(status: string | null | undefined) {
  if (!status) {
    return "нет данных";
  }

  return syncStatusLabels[status] ?? status;
}

export function formatAgeHours(ageHours: number | null) {
  if (ageHours === null) {
    return "—";
  }

  if (ageHours < 1) {
    return "меньше часа";
  }

  if (ageHours < 48) {
    return `${Math.round(ageHours)} ч`;
  }

  return `${Math.floor(ageHours / 24)} дн ${Math.round(ageHours % 24)} ч`;
}

export function syncRangeLabel(run: SyncRun) {
  if (!run.range_start || !run.range_end_exclusive) {
    return "—";
  }

  return `${formatDate(run.range_start)} → ${formatDate(run.range_end_exclusive)}`;
}

// The scheduler is the only component that can answer "why did the sync not
// run?": a skip writes no run row, and its own output lives in the container.
export function schedulerStatusLabel(status: string | null | undefined) {
  switch (status) {
    case "running":
      return "выполняет экспорт";
    case "starting":
      return "запускается";
    case "idle":
      return "ожидает по расписанию";
    case "failed":
      return "ошибка";
    case "stopped":
      return "остановлен";
    default:
      return "нет данных";
  }
}

export function schedulerStatusClass(status: string | null | undefined) {
  if (status === "failed") {
    return "failed";
  }

  if (status === "running" || status === "idle") {
    return "active";
  }

  return "upcoming";
}

export function schedulerReasonLabel(scheduler: SyncSchedulerStatus) {
  const cooldown = scheduler.nextBypassAllowedAt
    ? ` · обход окна доступен ${formatDateTime(scheduler.nextBypassAllowedAt)}`
    : "";

  switch (scheduler.lastReason) {
    case "startup_bypass":
      return "запуск при старте вне окна (SCHEDULE_STARTUP_IGNORE_WINDOW=true)";
    case "schedule_window":
      return "плановый запуск внутри окна обслуживания";
    case "outside_window":
      return `вне окна ${scheduler.windowStart ?? "—"}–${scheduler.windowEnd ?? "—"}`;
    case "bypass_cooldown":
      return `обход окна запрещён кулдауном${cooldown}`;
    case "already_succeeded":
      return `в этом окне уже был успешный запуск${cooldown}`;
    case "run_on_startup_disabled":
      return "запуск при старте выключен (SCHEDULE_RUN_ON_STARTUP=false)";
    case "probe_failed":
      return "1C недоступна: проверка сети не прошла, контейнер перезапускается";
    case "export_failed":
      return "экспорт завершился с ошибкой";
    case "window_expired":
      return "окно обслуживания истекло во время экспорта";
    case "success":
      return "экспорт завершён успешно";
    case "stopped":
      return "остановлен по сигналу";
    case "interrupted":
      return "прерван по сигналу";
    case null:
    case undefined:
      return "решений пока не было";
    default:
      return scheduler.lastReason;
  }
}

export function schedulerDecisionLabel(decision: string | null | undefined) {
  switch (decision) {
    case "started":
      return "запуск";
    case "finished":
      return "завершён";
    case "skipped":
      return "пропуск";
    case "failed":
      return "ошибка";
    case "stopped":
    case "interrupted":
      return "остановлен";
    default:
      return decision ?? "—";
  }
}

export function schedulerSilent(scheduler: SyncSchedulerStatus) {
  if (!scheduler.updatedAtUtc) {
    return true;
  }

  const ageSeconds = (Date.now() - new Date(scheduler.updatedAtUtc).getTime()) / 1000;
  // The scheduler publishes every heartbeat; a multiple of it means the
  // container is gone even though the table still holds its last state.
  return ageSeconds > Math.max(3 * (scheduler.heartbeatSeconds ?? 30), 180);
}

export function SyncFreshnessTable({ rows }: { rows: SyncTableFreshness[] }) {
  if (rows.length === 0) {
    return <p className="muted">Таблиц этой группы в схеме нет.</p>;
  }

  return (
    <div className="data-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Таблица</th>
            <th scope="col" className="num">Строк</th>
            <th scope="col" className="num">Изменений</th>
            <th scope="col">Последнее изменение (UTC)</th>
            <th scope="col" className="num">Давность</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.table}>
              <td title={row.table}>{row.table}</td>
              <td className="num">{formatNumber(row.rows)}</td>
              <td className="num">{formatNumber(row.changes)}</td>
              <td>{row.lastChangeUtc ?? "—"}</td>
              <td className="num">
                {formatAgeHours(row.ageHours)}
                {row.unchangedForOverTwoDays ? (
                  <span className="status-chip upcoming" style={{ marginLeft: 8 }}>
                    устарела
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
