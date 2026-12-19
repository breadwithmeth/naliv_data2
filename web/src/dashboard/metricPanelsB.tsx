import { BarChart3, Boxes, CalendarDays, Clock, Database, Package, Receipt, RotateCcw, ShieldCheck, ShoppingCart, Store, TrendingUp } from "lucide-react";
import type { LostSalesMetrics, MoneyPositionMetrics, PurchasingRecommendations, StoreStockMetrics, SupplierTermsMetrics } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDate, formatDecimal, formatMoney, formatNumber } from "../format";
import type { LoadState } from "./types";
import { MetricCard } from "./MetricCard";
import { FullScreenState } from "./FullScreenState";

export function SupplierTermsPanel({ state }: { state: LoadState<SupplierTermsMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Заказы и график оплаты поставщикам</h2>
        <span>плановые этапы заказов; исполнение — связанные поступления</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Считаем заказы поставщикам" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid" aria-label="Условия поставщиков">
            <MetricCard
              icon={<Clock size={18} />}
              metricId="supplier.deferral"
              label="Средняя отсрочка поставщиков"
              value={state.data.summary.weightedDeferralDays === null ? null : `${formatDecimal(state.data.summary.weightedDeferralDays, 1)} дн.`}
              status={state.data.summary.deferralStatus}
              coveragePct={state.data.summary.receiptStageCoveragePct}
              reason={state.data.summary.weightedDeferralDays === null ? state.data.limitation : undefined}
            />
            <MetricCard icon={<Receipt size={18} />} metricId="supplier.orders" label="Заказов" value={formatNumber(state.data.summary.orderCount)} />
            <MetricCard icon={<CalendarDays size={18} />} metricId="supplier.staged-orders" label="С этапами оплаты" value={formatNumber(state.data.summary.stagedOrderCount)} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="supplier.coverage" label="Покрытие этапами" value={`${formatDecimal(state.data.summary.stageCoveragePct, 1)}%`} status={state.data.summary.status} />
            <MetricCard icon={<ShoppingCart size={18} />} metricId="supplier.ordered-amount" label="Заказано" value={formatMoney(state.data.summary.orderedAmount)} />
            <MetricCard icon={<Boxes size={18} />} metricId="supplier.received-amount" label="Поступило по заказам" value={formatMoney(state.data.summary.receivedAmount)} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="supplier.execution" label="Исполнение" value={state.data.summary.executionPct === null ? null : `${formatDecimal(state.data.summary.executionPct, 1)}%`} />
            <MetricCard icon={<CalendarDays size={18} />} metricId="supplier.next-30" value={formatMoney(state.data.summary.next30DayScheduledAmount)} status="partial" reason="Только этапы открытых заказов; факт оплаты банком неизвестен." />
            <MetricCard icon={<CalendarDays size={18} />} metricId="supplier.next-56" value={formatMoney(state.data.summary.next56DayScheduledAmount)} status="partial" />
          </section>
          <div className="metric-note warning">{state.data.limitation}</div>
          <details className="report-disclosure">
            <summary>Какие даты и документы входят в этапы оплаты</summary>
            <p className="context-note">Карточки заказов и их исполнение выбирают документы по дате заказа; связанные поступления ограничены концом окна, но не его началом. Отсрочка использует отдельно даты и этапы поступлений, а не заказы. Историческая таблица ниже выбирает дату платежа этапа внутри выбранного окна независимо от даты заказа и включает также закрытые проведённые заказы. Сумма — плановые суммы этапов, не подтверждённая оплата; число заказов — уникальные ссылки в конкретной дате/поставщике. Один заказ с несколькими датами повторяется в нескольких строках, поэтому счётчики строк нельзя складывать как число заказов периода.</p>
            <p className="context-note">Горизонт открытых заказов начинается с UTC-полуночи более раннего из переданного конца отчёта и текущего момента: min(toExclusive, сейчас), затем начало календарного дня. Конец — через 30/56 дней, не включается. Выбор будущей даты не переносит начало горизонта в будущее. В этой таблице только проведённые незакрытые заказы; старый заказ может входить по будущей дате этапа. Итоги 30/56 дней считаются по всем подходящим этапам до ограничения выдачи таблицы. Это только часть обязательств: не весь платёжный календарь и не прогноз остатка денег.</p>
          </details>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Плановая дата</th>
                  <th scope="col">Контрагент</th>
                  <th scope="col"><MetricLabel metricId="supplier.scheduled-amount">Сумма этапов</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="supplier.scheduled-documents">Заказов на дату</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.schedule.map((row) => (
                  <tr key={`${row.dueDay}-${row.counterpartyName}`}>
                    <td>{formatDate(row.dueDay)}</td>
                    <td>{row.counterpartyName}</td>
                    <td>{formatMoney(row.amount)}</td>
                    <td>{formatNumber(row.documentCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="section-heading">
            <h3>Плановые этапы открытых заказов · 8 недель</h3>
            <span>не вся кредиторская задолженность; оплаты банком не подтверждены</span>
          </div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Плановая дата</th>
                  <th scope="col">Контрагент</th>
                  <th scope="col"><MetricLabel metricId="supplier.upcoming-amount">Сумма открытых этапов</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="supplier.upcoming-documents">Открытых заказов на дату</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.upcomingSchedule.map((row) => (
                  <tr key={`upcoming-${row.dueDay}-${row.counterpartyName}`}>
                    <td>{formatDate(row.dueDay)}</td>
                    <td>{row.counterpartyName}</td>
                    <td>{formatMoney(row.amount)}</td>
                    <td>{formatNumber(row.documentCount)}</td>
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

export function MoneyPositionPanel({ state }: { state: LoadState<MoneyPositionMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Деньги в точках</h2>
        <span>Наличные в кассах и кассовых аппаратах; банковские счета пока не включены.</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Собираем остатки денег" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data?.stores.length === 0 ? <div className="empty-state">На выбранную дату нет данных об остатках наличных. Это не означает, что денег нет.</div> : null}
      {state.data && state.data.stores.length > 0 ? (
        <>
          <section className="metric-grid report-metric-grid six-metrics" aria-label="Остатки денег">
            <MetricCard icon={<Receipt size={18} />} metricId="money.cash" label="Кассы" value={formatMoney(state.data.summary.cashBalance)} />
            <MetricCard icon={<Store size={18} />} metricId="money.kkm" label="В ККМ" value={formatMoney(state.data.summary.kkmBalance)} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="money.cash-total" label="Наличные итого" value={formatMoney(state.data.summary.totalCash)} status="partial" reason="Банковские счета в сумму не входят." />
            <MetricCard icon={<Database size={18} />} metricId="money.bank" label="Банк" value={null} status="unavailable" reason="Остатки на банковских счетах пока не загружены." />
            <MetricCard icon={<ShieldCheck size={18} />} metricId="supplier.balance-raw" label="Расчеты с поставщиками — до проверки" value={formatMoney(state.data.summary.supplierPayableRaw)} status="experimental" reason="Финансист еще не подтвердил, как различать долг поставщику и переплату. Эта сумма не считается подтвержденным долгом." />
            <MetricCard icon={<Clock size={18} />} metricId="money.cash-days" value={state.data.summary.uncollectedCashDays === null ? null : `${formatDecimal(state.data.summary.uncollectedCashDays, 1)} дн.`} status={state.data.summary.cashDaysStatus} coveragePct={state.data.summary.cashSalesCoveragePct} reason={state.data.summary.uncollectedCashDays === null ? "Недостаточно дней наличной выручки для расчёта." : undefined} />
          </section>
          <div className="metric-note warning">Показаны только наличные. Дни до инкассации оцениваются по наличной выручке за 28 дней. Расчеты с поставщиками требуют проверки: долг и переплата пока не разделены.</div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Точка</th>
                  <th scope="col"><MetricLabel metricId="money.cash">Касса</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="money.kkm">ККМ</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="money.cash-total">Итого без банка</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="money.cash-days">Дней в ККМ</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="supplier.balance-raw">Расчеты до проверки</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.stores.map((row) => (
                  <tr key={row.storeKey}>
                    <td>{row.storeName}</td>
                    <td>{formatMoney(row.cashBalance)}</td>
                    <td>{formatMoney(row.kkmBalance)}</td>
                    <td>{formatMoney(row.totalCash)}</td>
                    <td>{row.uncollectedCashDays === null ? "—" : formatDecimal(row.uncollectedCashDays, 1)}</td>
                    <td>{formatMoney(row.supplierPayableRaw)}</td>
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

export function LostSalesPanel({ state }: { state: LoadState<LostSalesMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Упущенные продажи</h2>
        <span>Оценка выручки, потерянной из-за отсутствия востребованных товаров.</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Оцениваем упущенные продажи" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid" aria-label="Упущенные продажи">
            <MetricCard icon={<TrendingUp size={18} />} metricId="lost.sales" label="Упущенные продажи" value={state.data.summary.lostSales === null ? null : formatMoney(state.data.summary.lostSales)} status={state.data.summary.status} coveragePct={state.data.summary.coveragePct} reason={state.data.summary.lostSales === null ? "Недостаточно дней с чеками и остатками для надежной денежной оценки." : undefined} />
            <MetricCard icon={<CalendarDays size={18} />} metricId="lost.zero-stock-days" label="Товаро-дней без остатка" value={formatNumber(state.data.summary.zeroStockItemDays)} status={state.data.summary.status} />
            <MetricCard icon={<Package size={18} />} metricId="lost.items" label="Затронуто A/B-позиций" value={formatNumber(state.data.summary.affectedItemCount)} />
            <MetricCard icon={<Database size={18} />} metricId="lost.snapshot-coverage" label="Покрытие источниками" value={`${formatDecimal(state.data.summary.coveragePct, 1)}%`} status={state.data.summary.status} detail={`остатки ${formatNumber(state.data.summary.snapshotDays)} дн. · чеки ${formatNumber(state.data.summary.checkDays)} дн.`} />
          </section>
          <details className="report-disclosure">
            <summary>Как оценена упущенная выручка и где её пределы</summary>
            <div className="stack-list">
              <p>Товар рассматривается отдельно в каждой точке. <MetricLabel metricId="lost.abc-class">ABC точки</MetricLabel> здесь не является A/B из номенклатуры: товары ранжируются по положительной чистой выручке чековых строк магазина, доля считается ДО добавления текущего товара. A — доля предыдущих товаров &lt; 80%; B — от 80% включительно до 95% исключительно; остальная часть исключена. Поэтому товар, пересекающий границу, остаётся в предыдущем классе. <MetricLabel metricId="lost.item-revenue">Выручка товара</MetricLabel> — сумма продажных строк чеков минус возвратные строки. <MetricLabel metricId="lost.average-revenue">Средняя дневная выручка</MetricLabel> = положительная чистая выручка товара за выбранный интервал ÷ все календарные дни этого интервала.</p>
              <p>Упущенная оценка = средняя дневная выручка × <MetricLabel metricId="lost.stock-days">число дат без остатка</MetricLabel>. Снимок остатков сопоставляется с точкой через склад 1С; в наблюдаемую дату снимка отсутствие строки товара считается нулём, равно как сумма остатков ≤ 0. Поэтому сумма — экстраполяция продажного темпа, не наблюдавшаяся продажа и не прибыль.</p>
              <p>Товаро-дни без остатка суммируются по товарам и точкам; количество A/B-позиций — число таких пар, для которых найден хотя бы один день без остатка. Детальная таблица отсортирована по оценке потери; она не означает, что найдено ровно столько реальных несостоявшихся покупок.</p>
              <p>Покрытие = меньшее из дней снимков остатков и дней чеков ÷ календарные дни интервала, максимум 100%. Общая денежная оценка скрывается ниже 90% для любого из двух источников (правило приложения, не норматив справочника). Справочник §6.9 описывает ту же базовую идею «продажи в день × дни без запаса», но здесь спрос берётся из чековых товарных строк и усредняется по календарным дням, а не по доказанным дням наличия товара. Группировка складов в точки и неполные снимки могут менять результат.</p>
            </div>
          </details>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Точка</th>
                  <th scope="col">Товар</th>
                  <th scope="col"><MetricLabel metricId="lost.abc-class">ABC точки</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="lost.stock-days">Дней без остатка</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="lost.sales">Упущенная выручка</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.items.map((row) => (
                  <tr key={`${row.storeKey}-${row.itemKey}`}>
                    <td>{row.storeName}</td>
                    <td>{row.itemName}</td>
                    <td>{row.abcClass}</td>
                    <td>{formatNumber(row.zeroStockDays)}</td>
                    <td>{formatMoney(row.lostSales)}</td>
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

export function PurchasingRecommendationsPanel({
  state
}: {
  state: LoadState<PurchasingRecommendations>;
}) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Закупочный бюджет и рекомендации</h2>
        <span>Что заказать с учетом спроса, остатков, открытых заказов и доступной стоимости.</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Формируем рекомендации" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid six-metrics" aria-label="Рекомендации к закупке">
            <MetricCard icon={<ShoppingCart size={18} />} metricId="purchase.recommendations" label="Позиций к заказу" value={formatNumber(state.data.summary.recommendationCount)} />
            <MetricCard icon={<Boxes size={18} />} metricId="purchase.quantity" label="Рекомендовано единиц" value={formatDecimal(state.data.summary.recommendedQty)} />
            <MetricCard icon={<ShieldCheck size={18} />} metricId="purchase.supplier-coverage" label="С основным поставщиком" value={formatNumber(state.data.summary.recommendationsWithSupplier)} />
            <MetricCard icon={<Receipt size={18} />} metricId="purchase.budget" value={state.data.summary.purchaseBudgetAmount === null ? null : formatMoney(state.data.summary.purchaseBudgetAmount)} status={state.data.summary.budgetStatus} coveragePct={state.data.summary.budgetCostCoveragePct} reason={state.data.summary.purchaseBudgetAmount === null ? `Наблюдаемая оценённая часть: ${formatMoney(state.data.summary.observedPurchaseBudgetAmount)}` : undefined} />
            <MetricCard icon={<ShoppingCart size={18} />} metricId="purchase.ordered" value={formatMoney(state.data.summary.orderedAmount)} detail="последние 7 дней" />
            <MetricCard icon={<TrendingUp size={18} />} metricId="purchase.execution" value={state.data.summary.budgetExecutionPct === null ? null : `${formatDecimal(state.data.summary.budgetExecutionPct, 1)}%`} status={state.data.summary.executionStatus} coveragePct={state.data.summary.executionCostCoveragePct} />
          </section>
          <details className="report-disclosure">
            <summary>Как понимать рекомендацию и бюджет</summary>
            <div className="stack-list">
              <p>Норматив здесь — целевое количество в единицах товара из соответствующего поля карточки 1С, не число дней запаса. Обычная рекомендация = max(норматив − остаток − количество в открытых заказах, 0); прогноз в неё не добавляется.</p>
              <p>Для недельного бюджета прогноз = max(чисто проданное количество за 28 дней, 0) ÷ 4. Количество бюджета = max(норматив + прогноз − остаток − открытые заказы, 0); деньги = это количество × каноническая стоимость единицы. Открытый заказ — проведённый, не закрытый документ поставщику минус связанные поступления. Результат относится к последнему снимку запасов на/до даты отчёта, не к фактической оплате.</p>
              <p><MetricLabel metricId="purchase.daily-rate">Дневной темп</MetricLabel> = знаковое чистое количество чековых строк за 28 дней ÷ 28. При чистых возвратах он может быть отрицательным; только прогноз обрезается на нуле. <MetricLabel metricId="purchase.days-of-stock">Дней запаса</MetricLabel> = max(остаток, 0) ÷ положительный дневной темп; при неположительном темпе — «—». Это количественная оценка, не денежные дни запаса по себестоимости из сводки точки.</p>
              <p>Покрытие стоимости = бюджетное количество с найденной себестоимостью ÷ всё положительное бюджетное количество. Полный денежный итог показывается только при покрытии не менее 90%; это защитное правило приложения, не порог справочника. Таблица содержит только позиции с положительным бюджетным количеством; шапочные итоги считаются до ограничения строк.</p>
              <p>Отличия и пробелы: используются только распознанные магазинные поля нормативного количества; автоматическая подстановка групповых норм 7/14/30/14/14 дней из §5.3 не реализована. Заполнение «Себестоимости» добавит оценку денег, но не создаст норматив для товара/магазина без целевого запаса. Сопоставления магазина с полем 1С для всех точек не подтверждены. Фактическое исполнение сопоставляет заказы за семь дней до снимка с бюджетом, рассчитанным на начало этого окна.</p>
            </div>
          </details>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Точка</th>
                  <th scope="col">Товар</th>
                  <th scope="col">Поставщик</th>
                  <th scope="col"><MetricLabel metricId="purchase.stock-quantity">Остаток</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.open-order-quantity">В заказах</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.target-stock">Норматив</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.forecast">Прогноз 7 дн.</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.days-of-stock">Дней запаса</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.quantity">Заказать до норматива</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.budget-quantity">Бюджет, ед.</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="purchase.budget">Бюджет, ₸</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.recommendations.map((row) => (
                  <tr key={`${row.storeKey}-${row.itemKey}`}>
                    <td>{row.storeName}</td>
                    <td>{row.itemName}</td>
                    <td>{row.supplierName ?? "Не указан"}</td>
                    <td>{formatDecimal(row.stockQty)}</td>
                    <td>{formatDecimal(row.openOrderQty)}</td>
                    <td>{formatDecimal(row.targetStock)}</td>
                    <td>{formatDecimal(row.forecastQty7d)}</td>
                    <td>{row.daysOfStock === null ? "Нет продаж" : formatDecimal(row.daysOfStock, 1)}</td>
                    <td>{formatDecimal(row.recommendedQty)}</td>
                    <td>{formatDecimal(row.purchaseBudgetQty)}</td>
                    <td>{row.purchaseBudgetAmount === null ? "—" : formatMoney(row.purchaseBudgetAmount)}</td>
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

export function StoreStockPanel({ state }: { state: LoadState<StoreStockMetrics> }) {
  return (
    <section className="reports-section">
      <div className="section-heading">
        <h2>Остатки в деньгах по точкам</h2>
        <span>Последние доступные остатки на выбранную дату; товары без стоимости отмечены отдельно.</span>
      </div>
      {state.status === "loading" ? <FullScreenState title="Оцениваем остатки" compact /> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}
      {state.data ? (
        <>
          <section className="metric-grid report-metric-grid" aria-label="Остатки по точкам">
            <MetricCard icon={<ShoppingCart size={18} />} metricId="stock.cost" label="Оценённый запас, минимум" value={formatMoney(state.data.summary.stockCost)} status={state.data.summary.unvaluedQty > 0 ? "partial" : "ready"} coveragePct={state.data.summary.costCoveragePct} asOf={state.data.summary.snapshotAt} />
            <MetricCard icon={<Boxes size={18} />} metricId="stock.quantity" label="Количество" value={formatDecimal(state.data.summary.stockQty)} />
            <MetricCard icon={<Package size={18} />} metricId="stock.available" label="Доступно" value={formatDecimal(state.data.summary.availableQty)} />
            <MetricCard icon={<Receipt size={18} />} metricId="stock.reserved" label="В резерве" value={formatDecimal(state.data.summary.reservedQty)} />
            <MetricCard icon={<RotateCcw size={18} />} metricId="stock.negative" label="Отрицательный остаток" value={formatDecimal(state.data.summary.negativeStockQty)} />
            <MetricCard icon={<Package size={18} />} metricId="stock.unvalued" label="Без стоимости" value={formatDecimal(state.data.summary.unvaluedQty)} status={state.data.summary.unvaluedQty > 0 ? "partial" : "ready"} />
            <MetricCard icon={<ShieldCheck size={18} />} metricId="stock.coverage" label="Покрытие стоимости" value={`${formatDecimal(state.data.summary.costCoveragePct, 1)}%`} />
          </section>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Точка</th>
                  <th scope="col">Снимок</th>
                  <th scope="col"><MetricLabel metricId="stock.positions">Позиций</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="stock.quantity">Количество</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="stock.reserved">Резерв</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="stock.negative">Отриц. остаток</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="stock.cost">Оценённая себестоимость</MetricLabel></th>
                  <th scope="col"><MetricLabel metricId="stock.coverage">Покрытие цены</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {state.data.stores.map((row) => (
                  <tr key={row.storeKey}>
                    <td>{row.storeName}</td>
                    <td>{formatDate(row.snapshotAt)}</td>
                    <td>{formatNumber(row.itemCount)}</td>
                    <td>{formatDecimal(row.stockQty)}</td>
                    <td>{formatDecimal(row.reservedQty)}</td>
                    <td>{formatDecimal(row.negativeStockQty)}</td>
                    <td>{formatMoney(row.stockCost)}</td>
                    <td>{formatDecimal(row.costCoveragePct, 1)}%</td>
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
