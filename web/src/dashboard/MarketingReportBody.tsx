import { BarChart3, ChevronDown, ChevronRight, Megaphone, Package, Receipt, Store, TrendingUp } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import type { MarketingPromotion, MarketingReport } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDate, formatDecimal, formatMoney, formatNumber } from "../format";
import { legacyNote } from "../../../api/src/lib/legacy-note";
import type { PromotionSortKey } from "./MarketingReports";
import { promotionStatusLabels, promotionStatusOptions, formatDiscountPct, formatPromotionPeriod } from "./MarketingReports";
import { MetricCard } from "./MetricCard";

export function MarketingReportBody({ report, view }: { report: MarketingReport; view: string }) {
  const [showAllPromotions, setShowAllPromotions] = useState(false);
  const [showAllItems, setShowAllItems] = useState(false);
  const [showAllStores, setShowAllStores] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | MarketingPromotion["status"]>("all");
  const [sortKey, setSortKey] = useState<PromotionSortKey>("revenue");
  const [sortDescending, setSortDescending] = useState(true);
  const [expandedPromotions, setExpandedPromotions] = useState<Record<string, boolean>>({});
  const [expandedStores, setExpandedStores] = useState<Record<string, boolean>>({});

  const summary = report.summary;
  const { status: coverageStatus, from, toExclusive, requestedFrom, requestedToExclusive, legacyBefore } = report.reloadCoverage;
  const inclusivePeriod = (start: string, end: string) => {
    const lastDay = new Date(Date.parse(end) - 86_400_000).toISOString().slice(0, 10);
    return `${formatDate(`${start}T00:00:00`)} — ${formatDate(`${lastDay}T00:00:00`)}`;
  };

  const sortedPromotions = useMemo(() => {
    const filtered =
      statusFilter === "all"
        ? report.promotions
        : report.promotions.filter((promotion) => promotion.status === statusFilter);
    const direction = sortDescending ? -1 : 1;

    return [...filtered].sort((left, right) => {
      if (sortKey === "name") {
        return left.name.localeCompare(right.name, "ru") * direction;
      }

      if (sortKey === "startsOn") {
        return (left.startsOn ?? "").localeCompare(right.startsOn ?? "") * direction;
      }

      return (left[sortKey] - right[sortKey]) * direction;
    });
  }, [report.promotions, sortDescending, sortKey, statusFilter]);

  const visiblePromotions = showAllPromotions ? sortedPromotions : sortedPromotions.slice(0, 12);

  const itemRows = useMemo(
    () =>
      report.promotions
        .flatMap((promotion) =>
          promotion.stores.flatMap((store) =>
            store.items.map((item) => ({
              key: `${promotion.key}:${store.key}:${item.key}`,
              promotionName: promotion.name,
              storeName: store.name,
              itemName: item.name,
              reportCount: item.reportCount,
              quantity: item.quantity,
              revenue: item.revenue,
              discountAmount: item.discountAmount,
              discountPct: item.discountPct,
              avgPrice: item.avgPrice
            }))
          )
        )
        .sort((left, right) => right.revenue - left.revenue),
    [report.promotions]
  );
  const visibleItemRows = showAllItems ? itemRows : itemRows.slice(0, 100);

  const storeRows = useMemo(
    () => [...report.stores].sort((left, right) => right.promoRevenue - left.promoRevenue),
    [report.stores]
  );
  const visibleStoreRows = showAllStores ? storeRows : storeRows.slice(0, 10);

  const toggleSort = (key: PromotionSortKey) => {
    if (key === sortKey) {
      setSortDescending((current) => !current);
      return;
    }

    setSortKey(key);
    setSortDescending(key !== "name");
  };

  const sortIndicator = (key: PromotionSortKey) =>
    key === sortKey ? (sortDescending ? " ↓" : " ↑") : "";

  const togglePromotion = (key: string) => {
    setExpandedPromotions((current) => ({ ...current, [key]: !current[key] }));
  };

  const toggleStore = (key: string) => {
    setExpandedStores((current) => ({ ...current, [key]: !current[key] }));
  };

  return (
    <>
      <p className={`metric-note${coverageStatus === "partial" ? " warning" : ""}`} role="note">
        Данные за {inclusivePeriod(from, toExclusive)}, включительно.
        {coverageStatus === "partial" ? ` Выбран период ${inclusivePeriod(requestedFrom, requestedToExclusive)}. Остальные даты не вошли в расчёт.` : ""}
        {legacyBefore ? ` ${legacyNote(legacyBefore)}` : ""}
      </p>
      {view === "summary" ? <>
      <section className="metric-grid report-metric-grid six-metrics" aria-label="Метрики маркетинга">
        <MetricCard
          icon={<Megaphone size={18} />}
          metricId="marketing.revenue"
          status="experimental"
          label="Оценка продаж по акциям, до возвратов"
          value={formatMoney(summary.promoRevenue)}
          detail={<MetricLabel metricId="marketing.share">{formatDecimal(summary.promoSharePct, 2)}% положительного заголовочного оборота</MetricLabel>}
        />
        <MetricCard
          icon={<BarChart3 size={18} />}
          metricId="marketing.discount"
          status="experimental"
          label="Скидки по акциям"
          value={formatMoney(summary.promoDiscountAmount)}
          detail={<MetricLabel metricId="marketing.discount-percent">средняя эффективная скидка {formatDecimal(summary.avgDiscountPct, 2)}%</MetricLabel>}
        />
        <MetricCard
          icon={<Package size={18} />}
          metricId="marketing.quantity"
          status="experimental"
          label="Продано единиц по акциям"
          value={formatDecimal(summary.promoQuantity, 0)}
          detail={<><MetricLabel metricId="marketing.items">{formatNumber(summary.promoItemCount)} товаров</MetricLabel>{" · "}<MetricLabel metricId="marketing.lines">{formatNumber(summary.promoLineCount)} строк</MetricLabel></>}
        />
        <MetricCard
          icon={<Receipt size={18} />}
          metricId="marketing.reports"
          label="Отчетов с акциями"
          value={formatNumber(summary.promoReportCount)}
          detail={<MetricLabel metricId="marketing.total-reports">из {formatNumber(summary.totalReports)} положительных отчётов периода</MetricLabel>}
        />
        <MetricCard
          icon={<TrendingUp size={18} />}
          metricId="marketing.return"
          status="experimental"
          label="Выручка на 1 ₸ скидки"
          value={formatDecimal(summary.revenuePerDiscount, 2)}
          detail={<MetricLabel metricId="marketing.avg-report">средний отнесённый отчёт {formatMoney(summary.avgCheck)}</MetricLabel>}
        />
        <MetricCard
          icon={<Store size={18} />}
          metricId="marketing.positive-stores"
          label="Магазинов с положительными продажами акций"
          value={formatNumber(summary.promoStoreCount)}
          detail={<><MetricLabel metricId="marketing.promotions-in-period">акций в периоде: {formatNumber(summary.promotionCount)}</MetricLabel>{" · "}<MetricLabel metricId="marketing.promotion-count">с продажами: {formatNumber(summary.promotionWithSalesCount)}</MetricLabel></>}
        />
      </section>
      </> : null}
      <div className="metric-note warning">
        Продажи по акциям — оценка по магазину, дате, товару и скидке. Возвраты не удалось надежно связать с акциями, поэтому они не вычтены из этих показателей.
      </div>
      <details className="report-disclosure">
        <summary>Точные формулы акций, скидок и счётчиков</summary>
        <div className="stack-list">
          <p>Это атрибуция, не подтверждённый документом факт применения акции и не её прирост продаж. Продажная строка с положительными количеством и базовой ценой сопоставляется с правилом по точке, товару, датам и скидке: (1 − сумма строки ÷ (количество × базовая цена)) × 100 отличается от процента правила не более чем на 0,25 процентного пункта. Отдельного отбора суммы строки &gt; 0 нет; заголовок отчёта должен быть положительным. Возвраты не атрибутируются. Если подходят несколько правил, берётся одно — с большей скидкой, затем по ключу акции; строка не дублируется. Окончание правила сравнивается строго как date &lt; window_end.</p>
          <p>Продажи акции = сумма отнесённых строк; базовая выручка = количество × базовая цена; сумма скидки = max(базовая выручка − продажи акции, 0). Средняя скидка (%) = общая сумма скидки ÷ базовую выручку × 100, не среднее процентов правил. Доля акции (%) = отнесённая выручка ÷ общая выручка подходящих положительных заголовков отчётов × 100. «Без акций» = общая выручка − отнесённая, но сюда входят несопоставленные строки, а не доказанное отсутствие скидки.</p>
          <p>В колонках товара/точки «Макс. скидка, %» — максимальный процент совпавшего правила, не эффективная средняя скидка. Диапазон процентов акции — минимум/максимум этих магазинных максимумов, не минимум/максимум всех товарных процентов. Проценты настроек из экспортируемых условий — отдельная информация, не наблюдавшаяся средняя скидка. Не смешивайте проценты с суммой скидки в ₸.</p>
          <p>Отчёты акции/товара и сетевой счётчик — уникальные документы отчёта розницы, не чеки ККМ. «Средний отнесённый отчёт» = отнесённая выручка ÷ уникальные отчёты соответствующего набора, не официальный средний чек и не клиентская средняя покупка. Один документ с несколькими акциями/товарами повторяется в детальных счётчиках; поле магазинного promoReports также складывает счётчики акций и может повторять документ. Проданные товары — уникальные ключи совпавших строк. Магазины в строке акции — все её совпавшие магазинные ключи, а сетевая карточка считает только магазины с суммарной акционной выручкой &gt; 0. Количество — сумма положительных единиц 1С без физической нормализации; «строк» — отнесённые товарные строки.</p>
          <p>«Выручка на 1 ₸ скидки» = выручка акции ÷ сумма скидки. Это коэффициент оборота, не ROI и не дополнительная прибыль: себестоимость, эффект без акции и возвраты неизвестны. Для нулевого знаменателя эти маркетинговые формулы технически возвращают 0; он не означает доказанную нулевую эффективность. Записанные цены и суммы сохраняют НДС; P&amp;L без НДС здесь не рассчитан.</p>
          <p>«Период» в таблице и отбор акций по пересечению с окном используют даты самого документа document_marketingovaya_aktsiya, не объединённые сроки правил. Акция не пересекается, если её начало ≥ исключённого конца окна или её конец ≤ начала окна; отсутствующая граница не исключает запись. Для сопоставления продажной строки используется другое окно: наибольшее заполненное начало и наименьший заполненный конец правила и документа, обе границы должны быть пригодны. «С продажами» — акции с найденными совпадениями; таблица показывает только их и учитывает фильтр статуса. «Активные сейчас» проверяются на текущую UTC-календарную дату среди акций выбранного периода, не на конец исторического окна. Общие метрики не меняются от фильтра/сортировки таблицы. Первоначально видны 12 акций, 100 строк «акция/точка/товар» или 10 магазинов; кнопка раскрывает весь полученный набор. Общее число магазинов в таблице — магазинные ключи с положительным заголовком розничного отчёта, не все магазины сети. Ассортимент акции — объединение уникальных товаров её условий, не только проданные товары.</p>
        </div>
      </details>

      {view === "promotions" ? (
      <section className="panel">
        <div className="panel-title">
          <div>
            <h3><MetricLabel metricId="marketing.revenue">Оценка продаж по акциям</MetricLabel></h3>
            <span>
              {formatNumber(sortedPromotions.length)} акций
              {statusFilter === "all" ? "" : ` (фильтр: ${promotionStatusLabels[statusFilter as MarketingPromotion["status"]]})`}
            </span>
          </div>
          <div className="panel-actions">
            {promotionStatusOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={option.value === statusFilter ? "chip chip-active" : "chip"}
                onClick={() => setStatusFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
            {sortedPromotions.length > 12 ? (
              <button
                type="button"
                className="chip"
                onClick={() => setShowAllPromotions((value) => !value)}
              >
                {showAllPromotions ? "Свернуть" : `Все (${formatNumber(sortedPromotions.length)})`}
              </button>
            ) : null}
          </div>
        </div>
        <span className="panel-note">
          Продажа отнесена к акции, когда магазин, дата, номенклатура и фактическая скидка строки
          совпали с условиями акции; скидка строки восстановлена как 1 − сумма / (количество × цена).
          Разверните акцию для детализации по магазинам и товарам.
        </span>

        {visiblePromotions.length > 0 ? (
          <div className="heatmap-scroll">
            <table className="data-table promo-table">
              <thead>
                <tr>
                  <th scope="col" className="expand-cell" />
                  <th scope="col">
                    <button type="button" className="sort-button" onClick={() => toggleSort("name")}>
                      Акция{sortIndicator("name")}
                    </button>
                  </th>
                  <th scope="col">№ документа</th>
                  <th scope="col">
                    <button type="button" className="sort-button" onClick={() => toggleSort("startsOn")}>
                      Период{sortIndicator("startsOn")}
                    </button>
                  </th>
                  <th scope="col">Статус</th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.rule-discount-percent">
                    <button type="button" className="sort-button" onClick={() => toggleSort("discountPctMax")}>
                      Скидка, %{sortIndicator("discountPctMax")}
                    </button>
                    </MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.stores">
                    <button type="button" className="sort-button" onClick={() => toggleSort("storeCount")}>
                      Магазинов{sortIndicator("storeCount")}
                    </button>
                    </MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.items">
                    <button type="button" className="sort-button" onClick={() => toggleSort("itemCount")}>
                      Продано товаров{sortIndicator("itemCount")}
                    </button>
                    </MetricLabel>
                    {" / "}<MetricLabel metricId="marketing.assortment">В условиях</MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.reports">
                    <button type="button" className="sort-button" onClick={() => toggleSort("reportCount")}>
                      Отчетов{sortIndicator("reportCount")}
                    </button>
                    </MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.quantity">
                    <button type="button" className="sort-button" onClick={() => toggleSort("quantity")}>
                      Кол-во{sortIndicator("quantity")}
                    </button>
                    </MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.revenue">
                    <button type="button" className="sort-button" onClick={() => toggleSort("revenue")}>
                      Выручка{sortIndicator("revenue")}
                    </button>
                    </MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.discount">
                    <button type="button" className="sort-button" onClick={() => toggleSort("discountAmount")}>
                      Скидка ₸{sortIndicator("discountAmount")}
                    </button>
                    </MetricLabel>
                  </th>
                  <th scope="col" className="num">
                    <MetricLabel metricId="marketing.return">
                    <button
                      type="button"
                      className="sort-button"
                      onClick={() => toggleSort("revenuePerDiscount")}
                    >
                      ₸ на 1 ₸ скидки{sortIndicator("revenuePerDiscount")}
                    </button>
                    </MetricLabel>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visiblePromotions.map((promotion) => {
                  const isExpanded = Boolean(expandedPromotions[promotion.key]);

                  return (
                    <Fragment key={promotion.key}>
                      <tr>
                        <td className="expand-cell">
                          <button
                            type="button"
                            className="row-toggle"
                            aria-expanded={isExpanded}
                            aria-label={`Товары и магазины акции «${promotion.name}»`}
                            onClick={() => togglePromotion(promotion.key)}
                          >
                            {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                          </button>
                        </td>
                        <td className="promotion-name">{promotion.name}</td>
                        <td>{promotion.number ?? "—"}</td>
                        <td>{formatPromotionPeriod(promotion.startsOn, promotion.endsOn)}</td>
                        <td>
                          <span className={`status-chip ${promotion.status}`}>
                            {promotionStatusLabels[promotion.status]}
                          </span>
                        </td>
                        <td className="num">
                          {formatDiscountPct(promotion.discountPctMin, promotion.discountPctMax)}
                        </td>
                        <td className="num">{formatNumber(promotion.storeCount)}</td>
                        <td
                          className="num"
                          title={`продано ${formatNumber(promotion.itemCount)} из ${formatNumber(promotion.assortmentSize)} товаров акции`}
                        >
                          {formatNumber(promotion.itemCount)}
                          <span className="muted"> / {formatNumber(promotion.assortmentSize)}</span>
                        </td>
                        <td className="num">{formatNumber(promotion.reportCount)}</td>
                        <td className="num">{formatDecimal(promotion.quantity, 1)}</td>
                        <td className="num">{formatMoney(promotion.revenue)}</td>
                        <td className="num">{formatMoney(promotion.discountAmount)}</td>
                        <td className="num">{formatDecimal(promotion.revenuePerDiscount, 2)}</td>
                      </tr>

                      {isExpanded ? (
                        <tr className="promotion-detail-row">
                          <td colSpan={13}>
                            {promotion.stores.length > 0 ? (
                              <table className="data-table sub-table">
                                <thead>
                                  <tr>
                                    <th scope="col" className="expand-cell" />
                                    <th scope="col">Магазин</th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.reports">Отчётов</MetricLabel></th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.items">Продано товаров</MetricLabel></th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.quantity">Кол-во</MetricLabel></th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.revenue">Выручка</MetricLabel></th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.discount">Скидка ₸</MetricLabel></th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.matched-discount-percent">Макс. скидка, %</MetricLabel></th>
                                    <th scope="col" className="num"><MetricLabel metricId="marketing.avg-report">Средний отнесённый отчёт</MetricLabel></th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {promotion.stores.map((store) => {
                                    const storeKey = `${promotion.key}:${store.key}`;
                                    const isStoreExpanded = Boolean(expandedStores[storeKey]);

                                    return (
                                      <Fragment key={store.key}>
                                        <tr>
                                          <td className="expand-cell">
                                            <button
                                              type="button"
                                              className="row-toggle"
                                              aria-expanded={isStoreExpanded}
                                              aria-label={`Товары магазина «${store.name}» в акции «${promotion.name}»`}
                                              onClick={() => toggleStore(storeKey)}
                                            >
                                              {isStoreExpanded ? (
                                                <ChevronDown size={14} />
                                              ) : (
                                                <ChevronRight size={14} />
                                              )}
                                            </button>
                                          </td>
                                          <td className="promotion-name">{store.name}</td>
                                          <td className="num">{formatNumber(store.reportCount)}</td>
                                          <td className="num">{formatNumber(store.itemCount)}</td>
                                          <td className="num">{formatDecimal(store.quantity, 1)}</td>
                                          <td className="num">{formatMoney(store.revenue)}</td>
                                          <td className="num">{formatMoney(store.discountAmount)}</td>
                                          <td className="num">{formatDiscountPct(store.discountPct, store.discountPct)}</td>
                                          <td className="num">{formatMoney(store.avgCheck)}</td>
                                        </tr>

                                        {isStoreExpanded ? (
                                          <tr>
                                            <td colSpan={9}>
                                              {store.items.length > 0 ? (
                                                <table className="data-table sub-table items-table">
                                                  <thead>
                                                    <tr>
                                                      <th scope="col">Номенклатура</th>
                                                      <th scope="col" className="num"><MetricLabel metricId="marketing.reports">Отчётов</MetricLabel></th>
                                                      <th scope="col" className="num"><MetricLabel metricId="marketing.quantity">Кол-во</MetricLabel></th>
                                                      <th scope="col" className="num"><MetricLabel metricId="marketing.price">Цена</MetricLabel></th>
                                                      <th scope="col" className="num"><MetricLabel metricId="marketing.revenue">Выручка</MetricLabel></th>
                                                      <th scope="col" className="num"><MetricLabel metricId="marketing.discount">Скидка ₸</MetricLabel></th>
                                                      <th scope="col" className="num"><MetricLabel metricId="marketing.matched-discount-percent">Макс. скидка, %</MetricLabel></th>
                                                    </tr>
                                                  </thead>
                                                  <tbody>
                                                    {store.items.map((item) => (
                                                      <tr key={item.key}>
                                                        <td>{item.name}</td>
                                                        <td className="num">{formatNumber(item.reportCount)}</td>
                                                        <td className="num">{formatDecimal(item.quantity, 1)}</td>
                                                        <td className="num">{formatMoney(item.avgPrice)}</td>
                                                        <td className="num">{formatMoney(item.revenue)}</td>
                                                        <td className="num">{formatMoney(item.discountAmount)}</td>
                                                        <td className="num">{formatDecimal(item.discountPct, 2)}%</td>
                                                      </tr>
                                                    ))}
                                                  </tbody>
                                                </table>
                                              ) : (
                                                <div className="empty-state inset">Нет товарной детализации</div>
                                              )}
                                            </td>
                                          </tr>
                                        ) : null}
                                      </Fragment>
                                    );
                                  })}
                                </tbody>
                              </table>
                            ) : (
                              <div className="empty-state inset">Нет продаж по акции в периоде</div>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state inset">Нет акций с продажами в выбранном периоде</div>
        )}
      </section>
      ) : null}

      {view === "stores" ? (
      <section className="panel">
        <div className="panel-title">
          <div>
            <h3>Магазины</h3>
            <span>
              <MetricLabel metricId="marketing.positive-stores">{formatNumber(summary.promoStoreCount)} с положительными продажами акций</MetricLabel>{" · "}{formatNumber(storeRows.length)} с положительными отчётами
            </span>
          </div>
          {storeRows.length > 10 ? (
            <div className="panel-actions">
              <button type="button" className="chip" onClick={() => setShowAllStores((value) => !value)}>
                {showAllStores ? "Свернуть" : `Все (${formatNumber(storeRows.length)})`}
              </button>
            </div>
          ) : null}
        </div>
        <span className="panel-note">
          Выручка по акциям — сумма отнесённых товарных строк, доля — относительно суммы положительных
          заголовков отчётов магазина до возвратов. Количество и товары относятся только к совпавшим продажам.
        </span>
        {visibleStoreRows.length > 0 ? (
          <div className="heatmap-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Магазин</th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.total-reports">Положительных отчётов</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.total-revenue">Выручка положительных заголовков</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.revenue">Выручка по акциям</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.share">Доля</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.discount">Скидка ₸</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.quantity">Кол-во по акциям</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.items">Товаров по акциям</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.promotion-count">Акций с продажами</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {visibleStoreRows.map((store) => (
                  <tr key={store.key}>
                    <td className="promotion-name">{store.name}</td>
                    <td className="num">{formatNumber(store.totalReports)}</td>
                    <td className="num">{formatMoney(store.totalRevenue)}</td>
                    <td className="num">{formatMoney(store.promoRevenue)}</td>
                    <td className="num">{formatDecimal(store.promoSharePct, 2)}%</td>
                    <td className="num">{formatMoney(store.promoDiscountAmount)}</td>
                    <td className="num">{formatDecimal(store.promoQuantity, 1)}</td>
                    <td className="num">{formatNumber(store.promoItemCount)}</td>
                    <td className="num">{formatNumber(store.promotionCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state inset">Нет данных по магазинам</div>
        )}
      </section>
      ) : null}

      {view === "items" ? (
      <section className="panel">
        <div className="panel-title">
          <div>
            <h3>Товары в акциях</h3>
            <span>{formatNumber(itemRows.length)} строк акция / магазин / товар</span>
          </div>
          {itemRows.length > 100 ? (
            <div className="panel-actions">
              <button type="button" className="chip" onClick={() => setShowAllItems((value) => !value)}>
                {showAllItems ? "Свернуть" : `Все (${formatNumber(itemRows.length)})`}
              </button>
            </div>
          ) : null}
        </div>
        <span className="panel-note">
          Построчная выручка по акциям. «Макс. скидка, %» — максимум совпавших процентов правил, не средняя фактическая скидка и не сумма в ₸.
        </span>
        {visibleItemRows.length > 0 ? (
          <div className="heatmap-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Акция</th>
                  <th scope="col">Магазин</th>
                  <th scope="col">Номенклатура</th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.reports">Отчётов</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.quantity">Кол-во</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.price">Цена</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.revenue">Выручка</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.discount">Скидка ₸</MetricLabel></th>
                  <th scope="col" className="num"><MetricLabel metricId="marketing.matched-discount-percent">Макс. скидка, %</MetricLabel></th>
                </tr>
              </thead>
              <tbody>
                {visibleItemRows.map((row) => (
                  <tr key={row.key}>
                    <td title={row.promotionName}>{row.promotionName}</td>
                    <td title={row.storeName}>{row.storeName}</td>
                    <td title={row.itemName}>{row.itemName}</td>
                    <td className="num">{formatNumber(row.reportCount)}</td>
                    <td className="num">{formatDecimal(row.quantity, 1)}</td>
                    <td className="num">{formatMoney(row.avgPrice)}</td>
                    <td className="num">{formatMoney(row.revenue)}</td>
                    <td className="num">{formatMoney(row.discountAmount)}</td>
                    <td className="num">{formatDecimal(row.discountPct, 2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state inset">Нет данных по номенклатуре в акциях</div>
        )}
      </section>
      ) : null}

      {view === "summary" ? <details className="report-disclosure">
        <summary>Другие показатели акций</summary>
        <div className="stack-list">
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.promotions-in-period">Акций в периоде</MetricLabel></strong>
            <span>
              {formatNumber(summary.promotionCount)}{" · "}<MetricLabel metricId="marketing.active-promotions">активных сейчас {formatNumber(summary.activePromotionCount)}</MetricLabel>{" · "}
              <MetricLabel metricId="marketing.promotion-count">с продажами {formatNumber(summary.promotionWithSalesCount)}</MetricLabel>
            </span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.revenue">Выручка по акциям</MetricLabel></strong>
            <span>
              {formatMoney(summary.promoRevenue)}{" · "}<MetricLabel metricId="marketing.share">доля {formatDecimal(summary.promoSharePct, 2)}%</MetricLabel>
            </span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.nonpromo-revenue">Выручка без атрибуции акции</MetricLabel></strong>
            <span>{formatMoney(summary.totalRevenue - summary.promoRevenue)}</span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.discount">Сумма скидок по акциям</MetricLabel></strong>
            <span>
              {formatMoney(summary.promoDiscountAmount)}{" · "}
              <MetricLabel metricId="marketing.discount-percent">средняя эффективная скидка {formatDecimal(summary.avgDiscountPct, 2)}%</MetricLabel>
            </span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.list-revenue">Выручка до скидки</MetricLabel></strong>
            <span>{formatMoney(summary.promoListRevenue)}</span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.return">Выручка на 1 ₸ скидки</MetricLabel></strong>
            <span>{formatDecimal(summary.revenuePerDiscount, 2)}</span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.reports">Отчётов с акциями</MetricLabel></strong>
            <span>
              {formatNumber(summary.promoReportCount)}{" "}
              <MetricLabel metricId="marketing.total-reports">из {formatNumber(summary.totalReports)}</MetricLabel>
              {summary.totalReports > 0 ? <>
                {" · "}<MetricLabel metricId="marketing.report-share">{formatDecimal((summary.promoReportCount / summary.totalReports) * 100, 2)}%</MetricLabel>
              </> : null}
            </span>
          </div>
          <div className="summary-row">
            <strong><MetricLabel metricId="marketing.avg-report">Средний отнесённый отчёт по акции</MetricLabel></strong>
            <span>{formatMoney(summary.avgCheck)}</span>
          </div>
        </div>
      </details> : null}
    </>
  );
}
