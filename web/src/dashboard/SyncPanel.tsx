import { useEffect, useState } from "react";
import { api } from "../api";
import type { SyncHealth } from "../api";
import { formatDate, formatDateTime, formatDurationSeconds, formatNumber } from "../format";
import type { LoadState } from "./types";
import { reloadReadinessLabel } from "./metricPanelsA";
import { syncModeLabels, syncStatusClass, syncStatusLabel, formatAgeHours, syncRangeLabel, schedulerStatusLabel, schedulerStatusClass, schedulerReasonLabel, schedulerDecisionLabel, schedulerSilent, SyncFreshnessTable } from "./syncHelpers";
import { FullScreenState } from "./FullScreenState";

export function SyncPanel() {
  const [state, setState] = useState<LoadState<SyncHealth>>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const refresh = () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      api.syncHealth(controller.signal)
        .then((health) => {
          if (!controller.signal.aborted) {
            setState({ status: "success", data: health });
          }
        })
        .catch((caught) => {
          if (controller.signal.aborted) return;
          setState((previous) => ({
            status: "error",
            data: previous.data,
            error:
              caught instanceof Error
                ? caught.message
                : "Не удалось загрузить состояние синхронизации"
          }));
        })
        .finally(() => { pending = false; });
    };
    refresh();
    const interval = window.setInterval(refresh, 30_000);
    return () => {
      window.clearInterval(interval);
      controller.abort();
    };
  }, []);

  const health = state.data;
  const latest = health?.latest ?? null;
  const failedChunk = latest?.per_chunk.find((chunk) => chunk.exit_code !== 0) ?? null;
  const hoursSinceStart = latest?.started_at
    ? (Date.now() - new Date(latest.started_at).getTime()) / 3_600_000
    : null;
  const runOverdue =
    health !== undefined && hoursSinceStart !== null && hoursSinceStart > health.staleAfterHours;

  return (
    <section className="panel sync-panel">
      <div className="panel-title">
        <h3>Синхронизация 1C</h3>
        {health ? (
          <span>
            {latest
              ? `Последний запуск ${formatDateTime(latest.started_at)} · прошло ${formatAgeHours(hoursSinceStart)}`
              : "Записей о запусках нет"}
            {runOverdue ? " · запуск давно не выполнялся" : ""}
          </span>
        ) : null}
      </div>
      {health ? <p className="panel-note" role="status">{reloadReadinessLabel(health.reloadReadiness)}</p> : null}
      <details className="report-disclosure">
        <summary>Как читать даты, порции и свежесть синхронизации</summary>
        <div className="stack-list">
          <p>Запуски/порции — записи ops.sync_runs, а решения и heartbeat — ops.sync_scheduler; они независимы от дат продажи в 1С. Длительность взята из duration_seconds и отображается в секундах/минутах/часах. «Прочитано/записано» — счётчики операции экспорта, не уникальные документы или продажи; повторная загрузка может снова записать существующие строки. Порции — завершённые части / плановые части; код выхода 0 означает успешное завершение процесса, не полную готовность всех финансовых источников.</p>
          <p>Диапазон загрузки и границы порций полуоткрытые [начало, конец): дата конца не включается. Checkpoint до/после — контрольные границы продвижения планировщика, не последняя реальная продажа и не доказательство загрузки чеков/балансов, которые могли не входить в профиль запуска. Месяц глубокой перепроверки — дополнительная повторно прочитанная история, а не отдельная новая выручка.</p>
          <p>В таблице свежести «Строк» = точный COUNT(*) всей таблицы; «Изменений» = COUNT(DISTINCT _loaded_at), число разных меток последнего изменения содержимого, не число обновлённых товаров или успешных чтений 1С. Последнее изменение = MAX(_loaded_at), время изменения сохранённых строк UTC; давность = (текущее время − эта метка) ÷ 3600 секунд, округлённая до десятых часа. Отметка «без изменений больше двух суток» включается строго после 48 часов; она не доказывает ни изменения документов 1С, ни пропуск синхронизации.</p>
          <p>Давность последнего запуска считается от started_at, а не от завершения. Heartbeat считают пропавшим, когда с updatedAtUtc прошло больше max(3 × heartbeatSeconds, 180 секунд). Окно обслуживания и следующий запуск читаются из настроек планировщика с указанной часовой зоной; кулдаун — часы запрета повторного обхода окна. Число строк лога — строки текста, не ошибки; детали статуса и команды помогают выяснить, какие источники действительно входили в конкретный запуск.</p>
        </div>
      </details>

      {state.status === "loading" ? (
        <FullScreenState title="Загружаем состояние синхронизации" compact />
      ) : null}

      {state.status === "error" ? (
        <div className="empty-state inset">{state.error}</div>
      ) : null}

      {health && !health.available ? (
        <p className="panel-note">
          Таблица <code>ops.sync_runs</code> недоступна: у базы нет этой таблицы либо у роли
          сайта нет прав на схему <code>ops</code>. Свежесть таблиц ниже считается независимо.
          {health.unavailableReason ? ` Ответ базы: ${health.unavailableReason}` : ""}
        </p>
      ) : null}

      {health && health.available && !latest ? (
        <p className="panel-note">
          Планировщик экспорта ещё не записал ни одного запуска в <code>ops.sync_runs</code>.
        </p>
      ) : null}

      {health?.schedulerUnavailableReason ? (
        <p className="panel-note">
          Состояние планировщика недоступно: {health.schedulerUnavailableReason}
        </p>
      ) : null}

      {health?.scheduler ? (
        <>
          <dl className="sync-facts">
            <div>
              <dt>Планировщик на сервере экспорта</dt>
              <dd>
                <span
                  className={`status-chip ${schedulerStatusClass(health.scheduler.status)}`}
                >
                  {schedulerStatusLabel(health.scheduler.status)}
                </span>
                <span className="muted">
                  {" "}
                  · на связи {formatDateTime(health.scheduler.updatedAtUtc)}
                  {schedulerSilent(health.scheduler)
                    ? " · сигналов нет, контейнер мог быть остановлен"
                    : ""}
                </span>
              </dd>
            </div>
            <div>
              <dt>Последнее решение</dt>
              <dd>
                <span className="muted">
                  {schedulerDecisionLabel(health.scheduler.lastDecision)}
                  {" · "}
                </span>
                {schedulerReasonLabel(health.scheduler)}
                <span className="muted">
                  {health.scheduler.lastDecisionAt
                    ? ` · ${formatDateTime(health.scheduler.lastDecisionAt)}`
                    : ""}
                </span>
              </dd>
            </div>
            <div>
              <dt>Следующий плановый запуск</dt>
              <dd>{formatDateTime(health.scheduler.nextRunAt)}</dd>
            </div>
            <div>
              <dt>Запуск при старте и обход окна</dt>
              <dd>
                <code>SCHEDULE_RUN_ON_STARTUP={health.scheduler.runOnStartup ? "true" : "false"}</code>{" "}
                <code>
                  SCHEDULE_STARTUP_IGNORE_WINDOW=
                  {health.scheduler.ignoreWindow ? "true" : "false"}
                </code>
                <span className="muted">
                  {health.scheduler.minIntervalHours !== null
                    ? ` · кулдаун обхода ${health.scheduler.minIntervalHours} ч`
                    : ""}
                </span>
              </dd>
            </div>
            <div>
              <dt>Окно обслуживания</dt>
              <dd>
                {health.scheduler.windowStart ?? "—"}–{health.scheduler.windowEnd ?? "—"}
                <span className="muted">
                  {health.scheduler.timezone ? ` ${health.scheduler.timezone}` : ""}
                </span>
              </dd>
            </div>
          </dl>

          {health.scheduler.logTail ? (
            <details
              className="sync-log"
              open={
                health.scheduler.status === "failed" ||
                health.scheduler.lastReason === "bypass_cooldown" ||
                health.scheduler.lastReason === "probe_failed"
              }
            >
              <summary>
                Последние строки лога планировщика
                <span className="muted">
                  {" "}
                  · {health.scheduler.logTail.split("\n").length} строк
                </span>
              </summary>
              <pre>{health.scheduler.logTail}</pre>
            </details>
          ) : null}
        </>
      ) : null}

      {health && latest ? (
        <>
          <dl className="sync-facts">
            <div>
              <dt>Состояние последнего запуска</dt>
              <dd>
                <span className={`status-chip ${syncStatusClass(latest.status)}`}>
                  {syncStatusLabel(latest.status)}
                </span>
                <span className="muted"> код выхода {latest.exit_code ?? "—"}</span>
              </dd>
            </div>
            <div>
              <dt>Завершён</dt>
              <dd>{formatDateTime(latest.finished_at)}</dd>
            </div>
            <div>
              <dt>Длительность</dt>
              <dd>{formatDurationSeconds(latest.duration_seconds)}</dd>
            </div>
            <div>
              <dt>Диапазон данных</dt>
              <dd>{syncRangeLabel(latest)}</dd>
            </div>
            <div>
              <dt>Строк прочитано / записано</dt>
              <dd>
                {formatNumber(latest.rows_read ?? 0)} / {formatNumber(latest.rows_written ?? 0)}
              </dd>
            </div>
            <div>
              <dt>Порции</dt>
              <dd>
                {latest.chunks_completed ?? 0} из {latest.chunks_planned ?? 0}
                {latest.mode ? ` · ${syncModeLabels[latest.mode] ?? latest.mode}` : ""}
              </dd>
            </div>
            <div>
              <dt>Данные покрыты до</dt>
              <dd>
                {formatDate(latest.checkpoint_after)}
                <span className="muted">
                  {latest.checkpoint_before
                    ? ` · было ${formatDate(latest.checkpoint_before)}`
                    : ""}
                </span>
              </dd>
            </div>
            <div>
              <dt>Глубокая перепроверка</dt>
              <dd>
                {formatDate(latest.deep_reread_month)}
                <span className="muted">
                  {latest.deep_reread_status ? ` · ${syncStatusLabel(latest.deep_reread_status)}` : ""}
                </span>
              </dd>
            </div>
            <div>
              <dt>Лог запуска на сервере экспорта</dt>
              <dd>
                {latest.log_file ? <code>{latest.log_file}</code> : <span className="muted">—</span>}
              </dd>
            </div>
            <div>
              <dt>Файл метрик</dt>
              <dd>
                {latest.metrics_file ? (
                  <code>{latest.metrics_file}</code>
                ) : (
                  <span className="muted">—</span>
                )}
              </dd>
            </div>
          </dl>

          {latest.error_class || failedChunk ? (
            <p className="panel-note">
              {failedChunk
                ? `Порция ${failedChunk.start} → ${failedChunk.end_exclusive} завершилась с кодом ${failedChunk.exit_code}. `
                : ""}
              {latest.error_class ? `Причина: ${latest.error_class}. ` : ""}
              Ниже — последние строки лога запуска; полный лог лежит на сервере
              экспорта по пути из «Лог запуска».
            </p>
          ) : null}

          {latest.log_tail ? (
            <details className="sync-log" open={latest.status !== "success"}>
              <summary>
                Последние строки лога запуска
                <span className="muted">
                  {" "}
                  · {latest.log_tail.split("\n").length} строк
                </span>
              </summary>
              <pre>{latest.log_tail}</pre>
            </details>
          ) : null}

          <p className="panel-note">
            «Изменений» — число разных сохранённых меток <code>_loaded_at</code>, не число запусков.
            {" "}Метка обновляется только при изменении содержимого строк; давняя дата сама по себе
            не подтверждает ни отсутствие новых данных в 1С, ни пропуск экспорта. Конец диапазона не включается.
            Сборка экспортёра: {latest.sync_source_sha256
              ? latest.sync_source_sha256.slice(0, 12)
              : "—"}
            {latest.skipped_entities ? ` · пропущено сущностей: ${latest.skipped_entities}` : ""}
            .
          </p>
        </>
      ) : null}

      {health ? (
        <>
          <h4 className="sync-subtitle">Свежесть таблиц</h4>
          {health.groups.map((group) => (
            <div key={group.title}>
              <p className="muted">{group.title}</p>
              <SyncFreshnessTable rows={group.tables} />
            </div>
          ))}
        </>
      ) : null}

      {health && health.runs.length > 0 ? (
        <>
          <h4 className="sync-subtitle">Последние запуски</h4>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Начало</th>
                  <th scope="col">Состояние</th>
                  <th scope="col">Режим</th>
                  <th scope="col">Диапазон</th>
                  <th scope="col" className="num">Порции</th>
                  <th scope="col" className="num">Строк (чтение → запись)</th>
                  <th scope="col" className="num">Длительность</th>
                  <th scope="col">Причина</th>
                </tr>
              </thead>
              <tbody>
                {health.runs.map((run) => (
                  <tr key={run.id}>
                    <td>{formatDateTime(run.started_at)}</td>
                    <td>
                      <span className={`status-chip ${syncStatusClass(run.status)}`}>
                        {syncStatusLabel(run.status)}
                      </span>
                    </td>
                    <td>{run.mode ? (syncModeLabels[run.mode] ?? run.mode) : "—"}</td>
                    <td>{syncRangeLabel(run)}</td>
                    <td className="num">
                      {run.chunks_completed ?? 0}/{run.chunks_planned ?? 0}
                    </td>
                    <td className="num">
                      {formatNumber(run.rows_read ?? 0)} → {formatNumber(run.rows_written ?? 0)}
                    </td>
                    <td className="num">{formatDurationSeconds(run.duration_seconds)}</td>
                    <td title={run.command ?? undefined}>
                      {run.error_class ?? (run.exit_code ? `код ${run.exit_code}` : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}
