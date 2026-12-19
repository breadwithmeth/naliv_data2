import { Boxes, Database, LayoutDashboard, Receipt, Table2 } from "lucide-react";
import type { DataGroup, Overview } from "../api";
import { formatCompact, formatNumber } from "../format";

export const dataGroupCopy: Record<
  DataGroup["key"],
  { title: string; description: string; reportUse: string }
> = {
  documents: {
    title: "Документы 1С",
    description:
      "Поддерживаемые аналитикой заказы поставщикам, поступления, списания, кассовые ордера, установки цен и себестоимости, инвентаризация.",
    reportUse:
      "Операционные отчеты по движениям, суммам документов, активности магазинов и проведенным операциям."
  },
  documentLines: {
    title: "Табличные части",
    description:
      "Строки товаров, оплат, цен, инвентаризации и других документов, связанные через _parent_ref_key и _parent_line_index.",
    reportUse:
      "Детализация отчетов до товара, склада, характеристики, цены, количества и суммы строки."
  },
  catalogs: {
    title: "Справочники",
    description:
      "Номенклатура, магазины, склады, скидки, наценки, информационные карты и другие справочники аналитического контракта.",
    reportUse:
      "Расшифровка ссылок 1С, группировки по товарам, магазинам, складам и маркетинговым признакам."
  },
  balances: {
    title: "Срезы остатков",
    description:
      "Остатки товаров по дням, складам, номенклатуре, характеристикам, количеству и резерву.",
    reportUse:
      "Отчеты по запасам, доступности товара, резервам, динамике остатков и стоимости склада."
  },
  other: {
    title: "Прочие таблицы",
    description: "Регистры и другие аналитические сущности вне основных групп.",
    reportUse: "Профилирование, контроль полноты загрузки и дополнительные аналитические срезы."
  }
};

export function DataCatalogOverview({
  overview,
  onSelectTable
}: {
  overview: Overview;
  onSelectTable: (tableName: string) => void;
}) {
  const visibleServiceFields = overview.serviceFieldCoverage.filter(
    (field) => field.tableCount > 0
  );

  return (
    <section className="data-catalog" aria-label={`Описание данных ${overview.schema}`}>
      <div className="section-heading">
        <div>
          <h2>Состав данных {overview.schema}</h2>
          <span>доступные аналитические таблицы; не полное зеркало 1С</span>
        </div>
      </div>
      <details className="report-disclosure">
        <summary>Что означают числовые сведения о составе базы</summary>
        <p className="context-note">Группы формируются по имени и структуре живых таблиц схемы {overview.schema}. «Таблиц» — число объектов; «Строк» — сумма пригодных оценок PostgreSQL, не точный COUNT. Предпочитается неотрицательное reltuples; нулевой сброшенный n_live_tup не доказывает пустую таблицу. Если у любого объекта нет оценки, итог группы/схемы — «Нет оценки». «Колонок», «числовых» и «дат» — числа SQL-столбцов, не заполненных записей. Число рядом со служебным полем — количество таблиц с такой колонкой. _loaded_at означает последнее изменение содержимого, не успешное чтение источника. Происхождение хранится на уровне ресурса в ops.analytics_sources, не в URL каждой строки. Состав хранилища не подтверждает готовность бизнес-метрики или полноту источников.</p>
      </details>

      <div className="data-group-grid">
        {overview.dataGroups.map((group) => {
          const copy = dataGroupCopy[group.key];

          return (
            <article key={group.key} className="data-group-card">
              <div className="data-group-title">
                <div className="metric-icon">
                  <DataGroupIcon group={group.key} />
                </div>
                <div>
                  <h3>{copy.title}</h3>
                  <span>
                    {formatNumber(group.tableCount)} таблиц ·{" "}
                    {group.estimatedRows === null ? "Нет оценки строк" : `${formatCompact(group.estimatedRows)} строк`}
                  </span>
                </div>
              </div>
              <p>{copy.description}</p>
              <p className="muted">{copy.reportUse}</p>
              <div className="data-group-stats">
                <span>{formatNumber(group.columnCount)} колонок</span>
                <span>{formatNumber(group.numericColumnCount)} числовых</span>
                <span>{formatNumber(group.temporalColumnCount)} дат</span>
              </div>
              {group.sampleTables.length > 0 ? (
                <div className="table-chip-list">
                  {group.sampleTables.map((table) => (
                    <button
                      key={table}
                      type="button"
                      onClick={() => onSelectTable(table)}
                      title={table}
                    >
                      {table}
                    </button>
                  ))}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {visibleServiceFields.length > 0 ? (
        <div className="service-field-strip">
          <strong>Служебные поля</strong>
          <div>
            {visibleServiceFields.map((field) => (
              <span key={field.name}>
                {field.name}: {formatNumber(field.tableCount)}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <p className="context-note">
        {overview.provenance.available
          ? `Каталог происхождения ops.analytics_sources: ${formatNumber(overview.provenance.relationCount)} таблиц, ${formatNumber(overview.provenance.resourceCount)} ресурсов.`
          : "Каталог происхождения ops.analytics_sources недоступен; происхождение не подтверждено."}
        {" "}Ссылки документов, родительские поля и номера строк остаются в данных для детализации.
      </p>
    </section>
  );
}

export function DataGroupIcon({ group }: { group: DataGroup["key"] }) {
  if (group === "documents") {
    return <Receipt size={18} />;
  }

  if (group === "documentLines") {
    return <Table2 size={18} />;
  }

  if (group === "catalogs") {
    return <Database size={18} />;
  }

  if (group === "balances") {
    return <Boxes size={18} />;
  }

  return <LayoutDashboard size={18} />;
}
