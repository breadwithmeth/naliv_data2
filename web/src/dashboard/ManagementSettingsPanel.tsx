import { useEffect, useState } from "react";
import { api } from "../api";
import type { ManagementSettings } from "../api";
import { MetricLabel } from "../MetricHint";
import type { MetricId } from "../metric-definitions";
import { formatDate, formatNumber } from "../format";
import { flowTypeLabels } from "./metricPanelsA";
import { FullScreenState } from "./FullScreenState";

export function ManagementSettingsPanel() {
  const [settings, setSettings] = useState<ManagementSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.managementSettings(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setSettings(data);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Не удалось загрузить справочники");
        }
      });
    return () => controller.abort();
  }, []);

  const saveStore = async (store: ManagementSettings["stores"][number]) => {
    const key = `store:${store.storeKey}`;
    setSavingKey(key);
    setError(null);
    try {
      await api.updateStoreSetting({
        storeKey: store.storeKey,
        active: store.active,
        displayName: store.displayName
      });
      setSettings((current) => current ? {
        ...current,
        stores: current.stores.map((item) =>
          item.storeKey === store.storeKey ? { ...item, configured: true } : item
        )
      } : current);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не удалось сохранить точку");
    } finally {
      setSavingKey(null);
    }
  };

  const saveMetric = async (metric: ManagementSettings["metrics"][number]) => {
    const key = `metric:${metric.metricId}`;
    setSavingKey(key);
    setError(null);
    try {
      await api.updateMetricSetting(metric);
      setSettings((current) => current ? {
        ...current,
        metrics: current.metrics.map((item) =>
          item.metricId === metric.metricId ? { ...item, configured: true } : item
        )
      } : current);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не удалось сохранить порог");
    } finally {
      setSavingKey(null);
    }
  };

  const saveCashArticle = async (article: ManagementSettings["cashArticles"][number]) => {
    const key = `article:${article.articleKey}`;
    setSavingKey(key);
    setError(null);
    try {
      await api.updateCashArticleSetting({
        articleKey: article.articleKey,
        flowType: article.flowType,
        approved: article.approved
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не удалось сохранить статью");
    } finally {
      setSavingKey(null);
    }
  };

  if (!settings && !error) {
    return <FullScreenState title="Загружаем управленческие справочники" compact />;
  }

  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Управленческие справочники</h2>
        <span>настройки хранятся отдельно от выгрузки 1С и не перезаписываются синхронизацией</span>
      </div>
      {error ? <div className="empty-state">{error}</div> : null}
      {settings ? (
        <>
          <details className="report-disclosure">
            <summary>Что означают даты, пороги и счётчики настроек</summary>
            <p className="context-note">Активность по умолчанию означает наличие проведённого неудалённого розничного отчёта за 90 дней; ручной флаг имеет приоритет. Дата последнего отчёта — максимальная дата такого документа до момента загрузки настроек, не дата последнего чека или положительной товарной продажи. Порог, период проверки и ответственный вводятся вручную; их единицы и смысл раскрыты у соответствующей метрики. Они не превращают недоступную финансовую величину в рассчитанную. Счётчики кассовых статей здесь охватывают всю загруженную историю расшифровок, а не выбранное окно кассового отчёта; предложения по названию ещё не являются подтверждённым типом потока.</p>
          </details>
          <section className="panel">
            <div className="panel-title">
              <div>
                <h3>Активные точки</h3>
                <span>по умолчанию — продажи за 90 дней; решение администратора имеет приоритет</span>
              </div>
            </div>
            <div className="data-table-wrap">
              <table className="data-table settings-table">
                <thead><tr><th scope="col">Активна</th><th scope="col">Название 1С</th><th scope="col">Название в отчётах</th><th scope="col">Последний розничный отчёт</th><th scope="col" /></tr></thead>
                <tbody>
                  {settings.stores.map((store) => (
                    <tr key={store.storeKey}>
                      <td>
                        <input
                          type="checkbox"
                          checked={store.active}
                          onChange={(event) => setSettings((current) => current ? {
                            ...current,
                            stores: current.stores.map((item) => item.storeKey === store.storeKey ? { ...item, active: event.target.checked } : item)
                          } : current)}
                        />
                      </td>
                      <td>{store.sourceName}</td>
                      <td>
                        <input
                          value={store.displayName ?? ""}
                          placeholder={store.sourceName}
                          onChange={(event) => setSettings((current) => current ? {
                            ...current,
                            stores: current.stores.map((item) => item.storeKey === store.storeKey ? { ...item, displayName: event.target.value || null } : item)
                          } : current)}
                        />
                      </td>
                      <td>{formatDate(store.lastSaleAt)}</td>
                      <td><button type="button" onClick={() => saveStore(store)} disabled={savingKey !== null}>{savingKey === `store:${store.storeKey}` ? "Сохраняем" : "Сохранить"}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">
              <div>
                <h3>Пороги и ответственные</h3>
                <span>используются центром решений; заблокированные метрики не создают ложных тревог</span>
              </div>
            </div>
            <div className="data-table-wrap">
              <table className="data-table settings-table">
                <thead><tr><th scope="col">Метрика</th><th scope="col">Норма</th><th scope="col">Тревога</th><th scope="col">Частота</th><th scope="col">Ответственный</th><th scope="col" /></tr></thead>
                <tbody>
                  {settings.metrics.map((metric) => (
                    <tr key={metric.metricId}>
                      <td><MetricLabel metricId={metric.metricId as MetricId} /></td>
                      {(["normal", "critical", "cadence", "owner"] as const).map((field) => (
                        <td key={field}>
                          <input
                            value={metric[field]}
                            onChange={(event) => setSettings((current) => current ? {
                              ...current,
                              metrics: current.metrics.map((item) => item.metricId === metric.metricId ? { ...item, [field]: event.target.value } : item)
                            } : current)}
                          />
                        </td>
                      ))}
                      <td><button type="button" onClick={() => saveMetric(metric)} disabled={savingKey !== null}>{savingKey === `metric:${metric.metricId}` ? "Сохраняем" : "Сохранить"}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">
              <div>
                <h3>Классификация статей ДДС</h3>
                <span>предложение по названию не применяется, пока финансист его не подтвердит</span>
              </div>
            </div>
            <div className="data-table-wrap">
              <table className="data-table settings-table">
                <thead><tr><th scope="col">Статья</th><th scope="col"><MetricLabel metricId="cash.settings-lines">Строк · вся история</MetricLabel></th><th scope="col">Предложение</th><th scope="col">Поток</th><th scope="col">Подтверждено</th><th scope="col" /></tr></thead>
                <tbody>
                  {settings.cashArticles.map((article) => (
                    <tr key={article.articleKey}>
                      <td>{article.articleName}</td>
                      <td>{formatNumber(article.lineCount)}</td>
                      <td>{article.suggestedFlow ? flowTypeLabels[article.suggestedFlow] : "Нет"}</td>
                      <td>
                        <select
                          value={article.flowType ?? ""}
                          onChange={(event) => setSettings((current) => current ? {
                            ...current,
                            cashArticles: current.cashArticles.map((item) => item.articleKey === article.articleKey ? {
                              ...item,
                              flowType: (event.target.value || null) as ManagementSettings["cashArticles"][number]["flowType"],
                              approved: false
                            } : item)
                          } : current)}
                        >
                          <option value="">Не классифицировано</option>
                          <option value="operating">Операционный</option>
                          <option value="investing">Инвестиционный</option>
                          <option value="financing">Финансовый</option>
                          <option value="internal">Внутреннее перемещение</option>
                        </select>
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={article.approved}
                          disabled={!article.flowType}
                          onChange={(event) => setSettings((current) => current ? {
                            ...current,
                            cashArticles: current.cashArticles.map((item) => item.articleKey === article.articleKey ? { ...item, approved: event.target.checked } : item)
                          } : current)}
                        />
                      </td>
                      <td>
                        <button type="button" onClick={() => saveCashArticle(article)} disabled={savingKey !== null}>
                          {savingKey === `article:${article.articleKey}` ? "Сохраняем" : "Сохранить"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </section>
  );
}
