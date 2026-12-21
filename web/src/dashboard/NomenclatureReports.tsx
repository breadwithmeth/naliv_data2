import { BarChart3, Boxes, CalendarDays, Clock, Package, TrendingUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { ExitProduct, ItemAnalysis, NomenclatureReport, SalesPeriod } from "../api";
import { MetricLabel } from "../MetricHint";
import { formatDate, formatDecimal, formatMoney, formatMoneyCompact, formatNumber } from "../format";
import type { LoadState, DateRangeValue } from "./types";
import { abcColors, xyzLabels, ageLabels, exitReasonLabels } from "./InventoryReports";
import type { ColumnDef } from "./ExpandableTable";
import { ExpandableTable } from "./ExpandableTable";
import { MetricCard } from "./MetricCard";

export function NomenclatureReports({ dateRange }: { dateRange: DateRangeValue }) {
  const period: SalesPeriod = "day";
  const [state, setState] = useState<LoadState<NomenclatureReport>>({ status: "loading" });
  const [showAllTop, setShowAllTop] = useState(false);
  const [showAllAnti, setShowAllAnti] = useState(false);
  const [showAllVelocity, setShowAllVelocity] = useState(false);
  const [showAllProfit, setShowAllProfit] = useState(false);
  const [showAllLost, setShowAllLost] = useState(false);
  const [showAllExit, setShowAllExit] = useState(false);
  const [view, setView] = useState("actions");

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    api
      .nomenclatureReport({ period, ...dateRange }, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          setState({ status: "success", data: report });
        }
      })
      .catch((caught) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({
          status: "error",
          error: caught instanceof Error ? caught.message : "Не удалось загрузить анализ номенклатуры"
        });
      });

    return () => controller.abort();
  }, [dateRange.from, dateRange.to, period]);

  const report = state.data;
  const items = report?.items ?? [];
  const exitItems = report?.exitItems ?? [];

  const topSellers = useMemo(() => items.slice(0, showAllTop ? items.length : 15), [items, showAllTop]);
  const antiLeaders = useMemo(() => [...items].sort((a, b) => a.revenue - b.revenue).slice(0, showAllAnti ? items.length : 15), [items, showAllAnti]);
  const byVelocity = useMemo(() => [...items].sort((a, b) => b.salesVelocity - a.salesVelocity).slice(0, showAllVelocity ? items.length : 15), [items, showAllVelocity]);
  const byProfit = useMemo(() => [...items].sort((a, b) => (b.marginPct ?? Number.NEGATIVE_INFINITY) - (a.marginPct ?? Number.NEGATIVE_INFINITY)).slice(0, showAllProfit ? items.length : 15), [items, showAllProfit]);
  const lostSales = useMemo(() => [...items].filter((i) => i.daysWithoutSales > 0).sort((a, b) => b.daysWithoutSales - a.daysWithoutSales).slice(0, showAllLost ? items.length : 15), [items, showAllLost]);
  const exitProducts = useMemo(() => exitItems.slice(0, showAllExit ? exitItems.length : 15), [exitItems, showAllExit]);

  const abcGroups = useMemo(() => ({
    A: items.filter((i) => i.abcClass === "A"),
    B: items.filter((i) => i.abcClass === "B"),
    C: items.filter((i) => i.abcClass === "C")
  }), [items]);

  const xyzGroups = useMemo(() => ({
    X: items.filter((i) => i.xyzClass === "X"),
    Y: items.filter((i) => i.xyzClass === "Y"),
    Z: items.filter((i) => i.xyzClass === "Z")
  }), [items]);

  const abcXyzMatrix = useMemo(() => {
    const matrix: Record<string, ItemAnalysis[]> = {};
    for (const a of ["A", "B", "C"]) {
      for (const x of ["X", "Y", "Z"]) {
        matrix[`${a}${x}`] = items.filter((i) => i.abcClass === a && i.xyzClass === x);
      }
    }
    return matrix;
  }, [items]);

  const ageGroups = useMemo(() => ({
    new: items.filter((i) => i.ageCategory === "new"),
    regular: items.filter((i) => i.ageCategory === "regular"),
    old: items.filter((i) => i.ageCategory === "old")
  }), [items]);

  return (
    <section className="reports-section">
      <p className="context-note">Сравнивайте продажи и запас товаров; рекомендации не являются автоматическим решением о выводе из ассортимента.</p>

      {state.status === "loading" ? <div className="empty-state">Загружаем анализ номенклатуры</div> : null}
      {state.status === "error" ? <div className="empty-state">{state.error}</div> : null}

      {report ? (
        <>
          <div className="report-toolbar">
            <label>Задача анализа
              <select value={view} onChange={(event) => setView(event.target.value)}>
                <option value="actions">Товары, требующие решения</option>
                <option value="ranking">Лидеры и антилидеры продаж</option>
                <option value="abc">ABC: вклад в выручку</option>
                <option value="xyz">XYZ: стабильность спроса</option>
                <option value="matrix">Матрица ABC + XYZ</option>
                <option value="age">Новые и давно продаваемые товары</option>
                <option value="velocity">Скорость продажи</option>
                <option value="profit">Доходность товаров</option>
                <option value="no-sales">Дни без продаж</option>
              </select>
            </label>
          </div>
          <section className="metric-grid report-metric-grid" aria-label="Сводка номенклатуры">
            {view !== "actions" ? <>
            <MetricCard icon={<Package size={18} />} metricId="catalog.items" label="Товаров со строками продаж/возвратов" value={formatNumber(items.length)} />
            <MetricCard icon={<CalendarDays size={18} />} metricId="catalog.days" label="Календарных дней" value={formatNumber(report.totalDays)} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="catalog.abc" label="ABC: A-класс" value={formatNumber(abcGroups.A.length)} />
            <MetricCard icon={<BarChart3 size={18} />} metricId="catalog.xyz" label="XYZ: X-класс" value={formatNumber(xyzGroups.X.length)} />
            </> : null}
            {view === "actions" ? <>
            <MetricCard icon={<Boxes size={18} />} metricId="catalog.candidates" label="Кандидаты на действие" value={formatNumber(report.exitSummary.totalItems)} />
            <MetricCard icon={<Package size={18} />} metricId="catalog.candidate-stock" label="Остаток кандидатов" value={formatDecimal(report.exitSummary.stockQty, 1)} />
            <MetricCard icon={<Clock size={18} />} metricId="catalog.no-sales-or-dead" label="Без продаж или неликвид" value={formatNumber(report.exitSummary.noSalesCount + report.exitSummary.deadStockCount)} />
            <MetricCard icon={<TrendingUp size={18} />} metricId="catalog.candidate-cost" label="Оценённая стоимость" value={formatMoneyCompact(report.exitSummary.stockCost)} status={report.exitSummary.unvaluedQty > 0 ? "partial" : "ready"} coveragePct={report.exitSummary.costCoveragePct} />
            </> : null}
          </section>
          <details className="report-disclosure">
            <summary>Формулы номенклатуры, ранжирования и матрицы</summary>
            <div className="stack-list">
              <p>Ранжирование, ABC/XYZ и доходность: товарные строки проведённых отчётов розницы, продажа − возврат за выбранные даты. Каждому товару создаётся строка на каждый календарный день окна; день без загруженной строки подставляется как 0. Поэтому нулевая дневная строка не доказывает отсутствие реального спроса при неполной загрузке. Скорость = чистое количество ÷ календарные дни. «Дни с продажами» = дни с чистым количеством &gt; 0; «без продаж» = все дни − такие дни, в том числе чисто возвратные.</p>
              <p>ABC: для веса отрицательная чистая выручка заменяется на 0, товары сортируются по этому весу, равные — по ключу. Доля = вес товара ÷ сумму весов × 100; накопленная доля считается ПОСЛЕ добавления товара. A: накопленная доля ≤ 80%, B: &gt;80% и ≤95%, C: &gt;95%. Поэтому крупный товар, который пересёк границу, может попасть в следующий класс; надписи 80/15/5 — границы алгоритма, не обещание точной суммы классов. В справочнике §6.9 A/B используются для упущенных продаж, но границы ABC/XYZ в документе не установлены.</p>
              <p>XYZ: CV = выборочное стандартное отклонение дневных чистых количеств (stddev_samp, знаменатель N−1) ÷ среднее количество в день × 100. Для одной даты SQL подставляет техническое 0 отклонения — это не доказанная стабильность. Если среднее ≤ 0, приложение записывает техническое 999 и относит товар к Z; в процентах показывается «Не определён», не наблюдавшиеся «999% колебаний». X: CV ≤10%, Y: &gt;10% и ≤25%, Z: &gt;25%. Матрица ABC+XYZ считает товары в пересечении классов, не выручку: строки A/B/C, столбцы X/Y/Z; сумма ячеек равна числу товаров со строками продаж/возвратов.</p>
              <p>Лидеры отсортированы по неотрицательному ABC-весу; антилидеры — по знаковой чистой выручке по возрастанию. Скорость — по единицам в день по убыванию; доходность — по процентной марже по убыванию, без стоимости идут последними; дни без продаж — по числу таких дней по убыванию. Обычно показаны первые 15 товаров; кнопка раскрывает все. Таблицы классов показывают первые 20 строк класса, а счётчик заголовка — весь класс.</p>
              <p><MetricLabel metricId="catalog.age">Возраст товара</MetricLabel> считается от первой найденной продажи за всю загруженную историю до последнего включённого дня отчёта, а не от создания карточки. Новый: меньше 30 дней либо дата не найдена; обычный: 30–180 включительно; давно продаваемый: больше 180. <MetricLabel metricId="catalog.last-sale">Последняя продажа</MetricLabel> тоже ищется за всю историю и может быть позже исторического конца окна. Разности календарных UTC-дат ограничены нулём: 0 дней при будущей дате не является доказанной продажей на дату отчёта. Цены и прибыль оценены на конец выбранного окна: чистое количество × доступная общесетевая установка/90-дневная цена поступлений. Без цены стоимость, прибыль и маржа = «Нет стоимости»; при выручке ≤0 процент также не определён. Потери не распределяются по товару, НДС и внутренняя наценка не исключаются из результата.</p>
              <p>Кандидаты на действие анализируются отдельно по последнему снимку положительного запаса и календарной скорости выбранного периода. Доступно = max(остаток − резерв, 0); запас в днях = остаток ÷ положительную скорость, иначе «—»; замороженная стоимость = max(остаток − скорость × 30, 0) × цена. Здесь скорость учитывает все календарные дни, не только дни наличия — отличие от §6.8; она ограничена нулём, в отличие от знаковой скорости общей номенклатуры. Последняя положительная продажа/поставка ищется за всю историю и может быть позже выбранного окна. Категории назначаются по порядку: чистое количество ≤ 0 и последняя продажа не найдена/старше 30 дней → неликвид; иначе чистое количество ≤ 0 → без чистых продаж; иначе запас &gt; 45 дней → избыточный; иначе запас &gt; 30 дней → медленно оборачиваемый. Отбор по низкой марже не применяется. «Без продаж или неликвид» — сумма двух непересекающихся категорий; <MetricLabel metricId="catalog.candidate-cost-coverage">ценовое покрытие кандидатов</MetricLabel> — доля товарных ключей с ценой, не доля штук. Таблицы возраста показывают первые 15 товаров категории, счётчик — полную категорию.</p>
            </div>
          </details>
          {view === "actions" ? <>
          <div className="metric-note warning">
            Кандидаты требуют решения закупщика; это не автоматический список вывода товаров.
            <MetricLabel metricId="catalog.candidate-unvalued">Неоценённый остаток: {formatDecimal(report.exitSummary.unvaluedQty, 1)} ед.</MetricLabel>
          </div>

          <ExpandableTable
            title="Кандидаты на действие"
            subtitle={`остаток на ${formatDate(report.exitSummary.stockPeriod)} · ${formatNumber(exitItems.length)} товаров`}
            items={exitProducts}
            expanded={showAllExit}
            onToggle={() => setShowAllExit((v) => !v)}
            totalCount={exitItems.length}
            columns={exitProductColumns}
          />
          </> : null}

          {view === "ranking" ? <>
          <ExpandableTable
            title="ТОП продаваемых товаров"
            subtitle={`${formatNumber(topSellers.length)} из ${formatNumber(items.length)}`}
            items={topSellers}
            expanded={showAllTop}
            onToggle={() => setShowAllTop((v) => !v)}
            totalCount={items.length}
            columns={nomenclatureColumns}
          />

          <p className="context-note">Антилидеры — товары с наименьшей чистой выручкой; возвраты могут сделать ее отрицательной.</p>
          <ExpandableTable
            title="Антилидеры"
            subtitle={`${formatNumber(antiLeaders.length)} из ${formatNumber(items.length)}`}
            items={antiLeaders}
            expanded={showAllAnti}
            onToggle={() => setShowAllAnti((v) => !v)}
            totalCount={items.length}
            columns={nomenclatureColumns}
          />
          </> : null}

          {view === "abc" ? (
          <section className="analysis-group">
            <div className="panel-title"><h2><MetricLabel metricId="catalog.abc">ABC: вклад товаров в выручку</MetricLabel></h2><span>по доле в чистой выручке</span></div>
            <div className="reports-grid three-col">
              {(["A", "B", "C"] as const).map((cls) => (
                <div key={cls} className="panel">
                  <div className="panel-title">
                    <strong style={{ color: abcColors[cls] }}>
                      Класс {cls} — {cls === "A" ? "80%" : cls === "B" ? "15%" : "5%"} выручки
                    </strong>
                    <span>{formatNumber(abcGroups[cls].length)} товаров</span>
                  </div>
                  <div className="heatmap-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">Товар</th>
                          <th scope="col" className="num"><MetricLabel metricId="catalog.revenue">Выручка по строкам</MetricLabel></th>
                          <th scope="col" className="num"><MetricLabel metricId="catalog.revenue-share">Доля</MetricLabel></th>
                        </tr>
                      </thead>
                      <tbody>
                        {abcGroups[cls].slice(0, 20).map((item) => (
                          <tr key={item.key}>
                            <td>{item.name}</td>
                            <td className="num">{formatMoney(item.revenue)}</td>
                            <td className="num">{formatDecimal(item.revenuePct, 1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </section>
          ) : null}

          {view === "xyz" ? (
          <section className="analysis-group">
            <div className="panel-title"><h2><MetricLabel metricId="catalog.xyz">XYZ: стабильность спроса</MetricLabel></h2><span>по колебаниям календарного спроса</span></div>
            <div className="reports-grid three-col">
              {(["X", "Y", "Z"] as const).map((cls) => (
                <div key={cls} className="panel">
                  <div className="panel-title">
                    <strong>{xyzLabels[cls]}</strong>
                    <span>{formatNumber(xyzGroups[cls].length)} товаров</span>
                  </div>
                  <div className="heatmap-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">Товар</th>
                          <th scope="col" className="num"><MetricLabel metricId="catalog.cv">CV, %</MetricLabel></th>
                          <th scope="col" className="num"><MetricLabel metricId="catalog.velocity">Продаж/день</MetricLabel></th>
                        </tr>
                      </thead>
                      <tbody>
                        {xyzGroups[cls].slice(0, 20).map((item) => (
                          <tr key={item.key}>
                            <td>{item.name}</td>
                            <td className="num">{item.qty > 0 ? `${formatDecimal(item.cvPct, 1)}%` : "Не определён"}</td>
                            <td className="num">{formatDecimal(item.salesVelocity, 2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </section>
          ) : null}

          {view === "matrix" ? (
          <section className="panel">
            <div className="panel-title"><h3><MetricLabel metricId="catalog.matrix-cell">ABC+XYZ матрица</MetricLabel></h3><span>количество товаров в каждой ячейке</span></div>
            <div
              className="matrix-grid"
              style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px" }}
            >
              {["A", "B", "C"].map((a) =>
                ["X", "Y", "Z"].map((x) => {
                  const cell = abcXyzMatrix[`${a}${x}`] ?? [];
                  return (
                    <div
                      key={`${a}${x}`}
                      className="panel"
                      style={{ borderLeft: `3px solid ${abcColors[a]}`, padding: "12px" }}
                    >
                      <strong>{a}{x}</strong>
                      <span style={{ float: "right", color: "#475467" }}>
                        {formatNumber(cell.length)}
                      </span>
                      <div style={{ fontSize: "12px", color: "#98a2b3", marginTop: "4px" }}>
                        {a === "A" ? "Высокая выручка" : a === "B" ? "Средняя" : "Низкая"}
                        {" · "}
                        {x === "X" ? "Стабильный" : x === "Y" ? "Колеблющийся" : "Нерегулярный"}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
          ) : null}

          {view === "age" ? (
          <section className="analysis-group">
            <div className="panel-title"><h2><MetricLabel metricId="catalog.age">Новые и давно продаваемые товары</MetricLabel></h2></div>
            <div className="reports-grid three-col">
              {(["new", "regular", "old"] as const).map((cat) => (
                <div key={cat} className="panel">
                  <div className="panel-title">
                    <strong>{ageLabels[cat]}</strong>
                    <span>{formatNumber(ageGroups[cat].length)} товаров</span>
                  </div>
                  <div className="heatmap-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">Товар</th>
                          <th scope="col" className="num"><MetricLabel metricId="catalog.revenue">Выручка по строкам</MetricLabel></th>
                          <th scope="col" className="num"><MetricLabel metricId="catalog.velocity">Продаж/день</MetricLabel></th>
                        </tr>
                      </thead>
                      <tbody>
                        {ageGroups[cat].slice(0, 20).map((item) => (
                          <tr key={item.key}>
                            <td>{item.name}</td>
                            <td className="num">{formatMoney(item.revenue)}</td>
                            <td className="num">{formatDecimal(item.salesVelocity, 2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </section>
          ) : null}

          {view === "velocity" ? (
          <ExpandableTable
            title="Скорость продажи товара"
            subtitle="единиц в день"
            items={byVelocity}
            expanded={showAllVelocity}
            onToggle={() => setShowAllVelocity((v) => !v)}
            totalCount={items.length}
            columns={[
              { key: "name", label: "Товар", render: (r) => r.name },
              { key: "qty", label: "Продано", metricId: "catalog.quantity", num: true, render: (r) => formatDecimal(r.qty, 1) },
              { key: "salesVelocity", label: "Ед/день", metricId: "catalog.velocity", num: true, render: (r) => formatDecimal(r.salesVelocity, 2) },
              { key: "cvPct", label: "CV, %", metricId: "catalog.cv", num: true, render: (r) => r.qty > 0 ? `${formatDecimal(r.cvPct, 1)}%` : "Не определён" },
              { key: "revenue", label: "Выручка", metricId: "catalog.revenue", num: true, render: (r) => formatMoney(r.revenue) }
            ]}
          />
          ) : null}

          {view === "profit" ? (
          <ExpandableTable
            title="Доходность товара"
            subtitle="по маржинальности"
            items={byProfit}
            expanded={showAllProfit}
            onToggle={() => setShowAllProfit((v) => !v)}
            totalCount={items.length}
            columns={[
              { key: "name", label: "Товар", render: (r) => r.name },
              { key: "marginPct", label: "Маржа", metricId: "catalog.margin", num: true, render: (r) => r.marginPct === null ? (r.cost === null ? "Нет стоимости" : "Не определена") : `${formatDecimal(r.marginPct, 1)}%` },
              { key: "revenue", label: "Чистая выручка", metricId: "catalog.revenue", num: true, render: (r) => formatMoney(r.revenue) },
              { key: "grossProfit", label: "Оценённая прибыль", metricId: "catalog.gross-profit", num: true, render: (r) => r.grossProfit === null ? "Нет стоимости" : formatMoney(r.grossProfit) },
              { key: "cost", label: "Оценённая себест-ть", metricId: "catalog.cost", num: true, render: (r) => r.cost === null ? "Нет стоимости" : formatMoney(r.cost) }
            ]}
          />
          ) : null}

          {view === "no-sales" ? (
          <ExpandableTable
            title="Дни без продаж"
            subtitle="Дни без продаж не показывают сумму упущенной выручки."
            items={lostSales}
            expanded={showAllLost}
            onToggle={() => setShowAllLost((v) => !v)}
            totalCount={items.filter((i) => i.daysWithoutSales > 0).length}
            columns={[
              { key: "name", label: "Товар", render: (r) => r.name },
              { key: "daysWithoutSales", label: "Дней без чистых продаж", metricId: "catalog.days-without-sales", num: true, render: (r) => formatNumber(r.daysWithoutSales) },
              { key: "daysWithSales", label: "Дней с чистыми продажами", metricId: "catalog.days-with-sales", num: true, render: (r) => formatNumber(r.daysWithSales) },
              { key: "lastSaleDate", label: "Последняя продажа · история", metricId: "catalog.last-sale", num: true, render: (r) => formatDate(r.lastSaleDate) },
              { key: "salesVelocity", label: "Ед/день", metricId: "catalog.velocity", num: true, render: (r) => formatDecimal(r.salesVelocity, 2) }
            ]}
          />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export const nomenclatureColumns: ColumnDef<ItemAnalysis>[] = [
  { key: "name", label: "Товар", render: (r: ItemAnalysis) => r.name },
  { key: "qty", label: "Продано", metricId: "catalog.quantity", num: true, render: (r) => formatDecimal(r.qty, 1) },
  { key: "revenue", label: "Чистая выручка", metricId: "catalog.revenue", num: true, render: (r) => formatMoney(r.revenue) },
  { key: "grossProfit", label: "Оценённая прибыль", metricId: "catalog.gross-profit", num: true, render: (r) => r.grossProfit === null ? "Нет стоимости" : formatMoney(r.grossProfit) },
  { key: "marginPct", label: "Маржа", metricId: "catalog.margin", num: true, render: (r) => r.marginPct === null ? (r.cost === null ? "Нет стоимости" : "Не определена") : `${formatDecimal(r.marginPct, 1)}%` },
  { key: "abcClass", label: "ABC", metricId: "catalog.abc", num: true, render: (r) => r.abcClass },
  { key: "xyzClass", label: "XYZ", metricId: "catalog.xyz", num: true, render: (r) => r.xyzClass }
];

export const exitProductColumns: ColumnDef<ExitProduct>[] = [
  { key: "name", label: "Товар", render: (r: ExitProduct) => r.name },
  { key: "reason", label: "Причина", render: (r: ExitProduct) => exitReasonLabels[r.reason] },
  { key: "stockQty", label: "Остаток", metricId: "catalog.stock-qty", num: true, render: (r) => formatDecimal(r.stockQty, 1) },
  { key: "recentSoldQty", label: "Продано", metricId: "catalog.candidate-quantity", num: true, render: (r) => formatDecimal(r.recentSoldQty, 1) },
  { key: "dailySalesRate", label: "Ед/день", metricId: "catalog.candidate-daily-rate", num: true, render: (r) => formatDecimal(r.dailySalesRate, 3) },
  {
    key: "daysOfStock",
    label: "Дней запаса",
    metricId: "catalog.days-of-stock",
    num: true,
    render: (r: ExitProduct) => (r.daysOfStock === null ? "—" : formatNumber(Math.round(r.daysOfStock)))
  },
  {
    key: "daysSinceLastSale",
    label: "Дней с последней продажи",
    metricId: "catalog.days-last-sale",
    num: true,
    render: (r: ExitProduct) => (r.daysSinceLastSale === null ? "—" : formatNumber(r.daysSinceLastSale))
  },
  {
    key: "daysSinceLastPurchase",
    label: "Дней с поступления",
    metricId: "catalog.days-last-purchase",
    num: true,
    render: (r: ExitProduct) => (r.daysSinceLastPurchase === null ? "—" : formatNumber(r.daysSinceLastPurchase))
  },
  { key: "stockCost", label: "Оценённая себест-ть", metricId: "catalog.candidate-cost", num: true, render: (r) => r.stockCost === null ? "Нет стоимости" : formatMoney(r.stockCost) },
  { key: "frozenStockCost", label: "Заморожено", metricId: "catalog.candidate-frozen", num: true, render: (r) => r.frozenStockCost === null ? "Нет стоимости" : formatMoney(r.frozenStockCost) },
  { key: "lastSaleDate", label: "Последняя продажа · история", metricId: "catalog.last-sale", num: true, render: (r) => formatDate(r.lastSaleDate) }
];
