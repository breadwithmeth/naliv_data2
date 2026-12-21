export type MetricStatus = "ready" | "partial" | "experimental" | "unavailable";
export type MetricSource = { system: "1C" | "Bank" | "Manual" | "Derived"; entity: string; fields?: string[] };
export type MetricDefinition = {
  title: string; short: string; formula: string; unit: string; howCalculated: string[];
  sources: MetricSource[]; grain: string; periodRule: string; valueRule: string;
  exclusions: string[]; limitations: string[]; differences: string[]; handbook?: string;
  interpretation?: { normal?: string; warning?: string; critical?: string }; owner?: string;
};
export type Profile = Omit<MetricDefinition, "title" | "short" | "formula" | "unit" | "howCalculated" | "interpretation" | "handbook">;
export type Details = Partial<Omit<MetricDefinition, "title" | "short" | "formula" | "unit">> & { howCalculated: string[] };

export const documentPeriod = "Даты «с» и «по» на экране включены. API использует [from,toExclusive): начало включено, полночь после даты «по» исключена. Документы: date >= from AND date < toExclusive. Время 1С сохраняется в его календаре; это не перенос операций в UTC.";
export const sumRule = "Ноль — арифметический результат доступных строк (в том числе пустой суммы), не доказательство полноты загрузки. «Нет данных»/«—» — неопределённое отношение или отсутствующий источник. День без записи нельзя автоматически считать днём без торговли.";
export const quantityRule = "Количество — единицы самой номенклатуры 1С. Штуки, литры и другие единицы не приводятся к общему объёму; суммарное количество разнородных товаров — техническая сумма. Ноль не подтверждает полноту загрузки; возвраты могут сделать чистое количество отрицательным.";
export const vatDifference = "Записанные цены сохраняются с НДС по подтверждению владельца. Компонент НДС из выручки не вычтен; P&L справочника требует выручку без НДС. Нулевое summa_nds не доказывает отсутствие налога в цене.";
export const costDifference = "Цена выбирается до границы оценки, не на дату каждой продажи. Приоритет регистра точки выше документа установки. Общесетевая установка — последняя запись товара среди всех магазинов, не обязательно документ без магазина; поступления не классифицированы как исключительно внешние.";
export const catalogCostDifference = "Товарная оценка Inventory/Номенклатуры использует только последнюю установку среди всех магазинов и поступления за 90 дней до границы оценки. Регистр и установка конкретной точки не участвуют; цена не привязана к каждой дате продажи, внутренние поступления не исключены.";
export const lossDifference = "Разницы пересчёта складываются с окончательными списаниями/оприходованиями. В базе найдены общие ссылки на приказ инвентаризации; расчёт не сверяет события по основанию, товару и дате. Повторный учёт одного события не исключён, поэтому потери и после-потерная прибыль не являются полностью проверенным учётным результатом.";
export const profitDifferences = [vatDifference, costDifference, "Внутренняя наценка между ИП и расходники (стаканы, крышки, лента, CO₂) не исключены: нет подтверждённой политики и классификации."];
export const coverageDifference = "80%/90% и другие пороги покрытия — правила публикации приложения, а не бизнес-нормы справочника. Покрытие дат означает наличие хотя бы одной записи в дате, не полноту всех документов этого дня.";
export const source = (entity: string, fields?: string[], system: MetricSource["system"] = "1C"): MetricSource => ({ system, entity, fields });
export const reportHeaders = [source("document_otchet_o_roznichnyh_prodazhah", ["ref_key", "date", "posted", "deletion_mark", "magazin_key", "summa_dokumenta", "summa_vozvratov"])];
export const reportLines = [
  ...reportHeaders,
  source("document_otchet_o_roznichnyh_prodazhah_tovary", ["_parent_ref_key", "nomenklatura_key", "kolichestvo", "summa", "tsena", "summa_nds"]),
  source("document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary", ["_parent_ref_key", "nomenklatura_key", "kolichestvo", "summa"])
];
export const checkHeaders = [source("document_chek_kkm", ["ref_key", "date", "posted", "deletion_mark", "vid_operatsii", "summa_dokumenta", "magazin_key", "otchet_o_roznichnyh_prodazhah_key"])];
export const checkLines = [...checkHeaders, source("document_chek_kkm_tovary", ["_parent_ref_key", "nomenklatura_key", "kolichestvo", "summa"])];
export const costs = [
  source("information_register_sebestoimost_nomenklatury_record_type", ["nomenklatura_key", "magazin_key", "period", "active", "tsena", "line_number"]),
  source("document_ustanovka_sebestoimosti", ["ref_key", "date", "posted", "deletion_mark", "magazin_key"]),
  source("document_ustanovka_sebestoimosti_tovary", ["_parent_ref_key", "_parent_line_index", "nomenklatura_key", "tsena"]),
  source("document_postuplenie_tovarov", ["ref_key", "date", "posted", "deletion_mark"]),
  source("document_postuplenie_tovarov_tovary", ["_parent_ref_key", "nomenklatura_key", "kolichestvo", "summa", "summa_nds"])
];
export const catalogCosts = costs.slice(1);
export const balanceRows = source("accumulation_register_tovary_na_skladah_balance", ["balance_period", "sklad_key", "nomenklatura_key", "kolichestvo_balance", "rezerv_balance"]);
export const balances = [balanceRows, source("catalog_sklady", ["ref_key", "magazin_key"]), source("catalog_magaziny", ["ref_key", "description"])];
export const lossSources = [
  source("document_spisanie_tovarov / document_spisanie_tovarov_tovary", ["ref_key", "_parent_ref_key", "date", "posted", "deletion_mark", "magazin_key", "summa", "dokument_osnovanie", "dokument_osnovanie_type"]),
  source("document_oprihodovanie_tovarov / document_oprihodovanie_tovarov_tovary", ["ref_key", "_parent_ref_key", "date", "posted", "deletion_mark", "magazin_key", "summa", "dokument_osnovanie"]),
  source("document_pereschet_tovarov / document_pereschet_tovarov_tovary", ["ref_key", "_parent_ref_key", "date", "posted", "deletion_mark", "magazin_key", "uchetnye_dannye_zapolneny", "summa_fakt", "summa", "line_number", "nomenklatura_key", "dokument_osnovanie_key"])
];
export const cashSources = [
  source("document_prihodnyy_kassovyy_order", ["ref_key", "date", "posted", "deletion_mark", "summa_dokumenta", "dokument_osnovanie", "dokument_osnovanie_type"]),
  source("document_prihodnyy_kassovyy_order_rasshifrovka_platezha", ["_parent_ref_key", "summa", "statya_dvizheniya_denezhnyh_sredstv_key"]),
  source("document_rashodnyy_kassovyy_order", ["ref_key", "date", "posted", "deletion_mark", "summa_dokumenta", "kassa_poluchatel_key"]),
  source("document_rashodnyy_kassovyy_order_rasshifrovka_platezha", ["_parent_ref_key", "summa", "statya_dvizheniya_denezhnyh_sredstv_key", "magazin_key"]),
  source("catalog_stati_dvizheniya_denezhnyh_sredstv", ["ref_key", "description"]),
  source("APP_SCHEMA.naliv_cash_article_settings", ["article_key", "flow_type", "approved"], "Manual")
];
export const bankSources = [source("Банковские выписки, остатки и даты зачисления — пока не подключены", undefined, "Bank")];
export const manualSources = [source("APP_SCHEMA.naliv_obligations", ["amount", "active", "due_date", "frequency", "kind"], "Manual")];
export const projectSources = [source("APP_SCHEMA.naliv_projects", ["budget", "actual", "status", "start_date"], "Manual")];
export const base: Profile = { sources: reportHeaders, grain: "Сеть за период; при группировке — магазин/корзина даты.", periodRule: documentPeriod, valueRule: sumRule, exclusions: ["Для документов учитываются только проведённые, без пометки удаления, с датой. Это фильтр источника, а не доказательство полноты синхронизации."], limitations: [], differences: [], owner: "Финансист" };
export const reports: Profile = { ...base, sources: reportHeaders, differences: [vatDifference], owner: "Управляющий точки" };
export const receipts: Profile = {
  ...base, sources: checkHeaders, owner: "Операционный директор",
  exclusions: [...base.exclusions, "В отчёте продаж coalesce(summa_dokumenta,0) <> 0: нулевые/NULL заголовки исключены, отрицательные не исключены. Возврат распознаётся по подстроке «Возврат»/«возврат» в vid_operatsii."],
  limitations: ["Это покупательские чеки, не сменные отчёты розницы. Выручка чеков и отчётов может не совпасть."],
  differences: ["Чековый оборот показывается отдельно; §6.1 задаёт официальную выручку по отчётам розницы.", vatDifference]
};
export const income: Profile = {
  ...base, sources: [...reportLines, ...costs],
  grain: "Товар/точка, затем суммы по точке, сети или дню/неделе/месяцу.",
  periodRule: documentPeriod + " dateFrom/dateTo summary — минимум/максимум дат товарных строк продаж и возвратов; даты отдельных потерь эти границы не расширяют.",
  exclusions: [...base.exclusions, "Товарные строки без nomenklatura_key исключены; пустой magazin_key нормализован в «Без магазина»."],
  differences: profitDifferences, owner: "Операционный директор",
  limitations: ["Неоценённая себестоимость не является фактической нулевой ценой. Пропуск стоимости продажи может завысить прибыль; пропуск стоимости возврата тоже искажает результат.", "Не включены ФОТ, аренда, налоги, проценты и прочие расходы; валовая прибыль не равна чистой."]
};
export const losses: Profile = { ...base, sources: lossSources, grain: "Проведённое движение; сумма по точке/дате/сети.", differences: [lossDifference], owner: "Управляющий точки" };
export const stock: Profile = {
  ...base, sources: [...balances, ...costs], grain: "Магазин × товар; строка исходного снимка — товар × склад.",
  periodRule: "В запасах по точкам выбирается одна общая максимальная balance_period < toExclusive; без «по» — последняя загруженная дата. Это состояние, не сумма снимков. Цена единицы выбирается строго до toExclusive, без него — до current_timestamp.",
  exclusions: ["В запасах по точкам требуется соответствие sklad_key строке catalog_sklady; отсутствующий магазин становится «Без магазина». Строки с нулевыми остатком И резервом исключены. Положительные остатки, резервы и модули отрицательных остатков считаются отдельно на исходных строках снимка."],
  limitations: ["Неизвестная цена даёт техническое 0 в оценке, но положительное количество отражается как неоценённое. Отрицательные остатки могут быть учётной аномалией; исправление 1С не выполняется автоматически."],
  differences: [costDifference], owner: "Закупки"
};
export const performanceStock: Profile = {
  ...stock, grain: "Магазин × товар; итоги эффективности — только активные точки, таблица может содержать и неактивные.",
  periodRule: "Закрытие: одна максимальная balance_period <= toExclusive; открытие: одна максимальная balance_period <= from. Для средней стоимости снимки в [from,toExclusive), для скорости наличия — [toExclusive−28 дней,toExclusive). Все запасы оцениваются одной ценой строго до конца окна.",
  exclusions: ["Склады сопоставляются через catalog_sklady. Положительное количество определяется на исходной строке склада до свёртки в магазин/товар; отрицательные строки не уменьшают положительный запас. Каноническая цена неизвестных позиций заменена техническим 0 в денежной сумме."]
};
export const inventory: Profile = {
  ...stock, sources: [balanceRows, ...reportLines, ...catalogCosts, source("catalog_nomenklatura", ["ref_key", "description"])],
  grain: "Товар по сети; складские количества сначала неттируются внутри SKU, затем итог обрезается на нуле.",
  periodRule: "Снимок — одна максимальная balance_period < toExclusive; без «по» — последняя загруженная дата. Скорость/последняя продажа: фиксированные 28 дней [toExclusive−28 дней,toExclusive), независимо от «с». Поступления, общие продажи, последняя поставка и последняя ненулевая розничная цена используют всю загруженную историю, без ограничений from/to. При отсутствии строки товара в снимке запас = накопленные поступления − накопленные чистые продажи.",
  exclusions: ["Поступления и розничные отчёты: posted=true, deletion_mark IS NOT TRUE, товарный ключ заполнен; исторические суммы не требуют даты и не ограничены отчётным окном. Маппинг складов на магазин в Inventory не выполняется. Цена стоимости берётся только из общесетевой установки/поступлений 90 дней."],
  limitations: [...stock.limitations, "Отсутствие строки снимка и расчётный остаток не равны подтверждённому физическому пересчёту. Последняя продажа ищется только в 28-дневном окне.", "Историческое «по» не реконструирует историю полностью: накопленные движения/последняя поставка/розничная цена могут включать даты позже отчёта."],
  differences: [catalogCostDifference]
};
export const assortment: Profile = {
  ...base, sources: [...reportLines, ...catalogCosts], grain: "Товар по сети; каждый календарный день окна, включая дни без строки.",
  periodRule: documentPeriod + " Без «по» сервис берёт сейчас, без «с» — 28 дней до него; API без обеих дат задаёт текущий месяц. Количество/выручка/XYZ обычных товаров суммируются по daily_grid: generate_series(from::date,to::date−1), пустая дата заполнена 0. totalDays скорости = max(1,UTC-календарная разность дат to/from), не SQL COUNT. При границах с временем эти две календарные базы могут различаться. Первая/последняя положительная продажа — вся история без from/to.",
  exclusions: [...base.exclusions, "Товарный ключ должен быть заполнен. В историю первой/последней продажи входят только продажные строки kolichestvo > 0, не возвратная табличная часть."],
  limitations: ["Нулевая подставленная дата не доказывает отсутствие спроса при неполной загрузке. Единицы товаров не нормализованы.", "Исторические первая/последняя продажи могут быть позже выбранного «по»; календарная давность в коде обрезается на 0, это не полноценная историческая реконструкция."],
  differences: ["ABC/XYZ и их пороги — прикладная классификация; справочник не задаёт их отдельной расчётной методикой.", vatDifference, catalogCostDifference], owner: "Коммерческий директор"
};
export const candidates: Profile = {
  ...assortment, sources: [balanceRows, ...reportLines, ...catalogCosts],
  grain: "Товар по сети с положительной суммой положительных исходных складских строк снимка.",
  periodRule: "Один последний снимок balance_period < toExclusive. Чистое количество кандидата — прямо строки [from,to), а не daily_grid обычного анализа; скорость=max(количество,0)/totalDays, totalDays=max(1,UTC-календарная разность дат to/from). Последняя положительная продажа/поставка — вся история, может быть позже исторического «по». Давность — разность UTC-календарных дат до to−1 день с обрезкой на 0.",
  differences: ["Кандидаты — не автоматическое решение о выводе. Замороженная стоимость здесь использует календарную скорость и цель 30 дней; §6.8 требует скорость по дням наличия.", ...assortment.differences]
};
export const promotionRuleSources = [
  source("document_marketingovaya_aktsiya", ["ref_key", "number", "date", "posted", "deletion_mark", "naimenovanie_aktsii", "data_nachala_deystviya", "data_okonchaniya_deystviya", "dlya_vseh_magazinov"]),
  source("document_marketingovaya_aktsiya_skidki_natsenki", ["_parent_ref_key", "skidka_natsenka_key", "magazin_key", "data_nachala", "data_okonchaniya"]),
  source("document_marketingovaya_aktsiya_magaziny", ["_parent_ref_key", "magazin_key"]),
  source("catalog_skidki_natsenki", ["ref_key", "sposob_predostavleniya", "znachenie_skidki_natsenki", "segment_nomenklatury_predostavleniya_key"]),
  source("catalog_segmenty_nomenklatury", ["ref_key", "shema_komponovki_dannyh_base64_data"]),
  source("catalog_magaziny / catalog_nomenklatura", ["ref_key", "description"])
];
export const promotionSources = [
  ...reportHeaders,
  source("document_otchet_o_roznichnyh_prodazhah_tovary", ["_id", "_parent_ref_key", "nomenklatura_key", "kolichestvo", "summa", "tsena"]),
  ...promotionRuleSources
];
export const promotions: Profile = {
  ...base, sources: promotionSources,
  grain: "Товарная строка с положительными количеством и базовой ценой → не более одной акции; свёртки по акции/точке/товару.",
  periodRule: documentPeriod + " Окно правила — пересечение сроков документа акции и строки скидки: date >= max(starts) AND date < min(ends); правила без обеих пригодных границ пропущены. «Активная» проверяется на текущую UTC-календарную дату, не конец исторического окна.",
  exclusions: ["Отчёты: summa_dokumenta > 0. Только продажная табличная часть, kolichestvo > 0, tsena > 0, summa < kolichestvo×tsena, товарный ключ заполнен; возвратная табличная часть не участвует. Отдельного фильтра summa > 0 у товарной строки нет.", "Акции проведены/неудалены; способ скидки «Процент», значение > 0, округлено до двух знаков. Точка — явная точка правила, иначе все неудалённые магазины либо список документа акции. Товары — явные ключи из base64 XML «ФормированиеСегмента» (при отсутствии варианта — из всего XML); пустой/непрочитанный состав не даёт совпадений.", "Из нескольких совпадений выбирается одно по большей скидке, затем ключу акции. Допуск фактической скидки — 0,25 п.п.; это сопоставление, не подтверждение применения акции в чеке."],
  limitations: ["Это оценка атрибуции, не прирост, причинный эффект, ROI или прибыль. Расходы/себестоимость/контрфактические продажи не учтены.", "Один отчёт с несколькими акциями входит в несколько детальных счётчиков; их нельзя складывать как уникальные документы. Общий summary счётчик уникален."],
  differences: ["Дополнительная маркетинговая аналитика, отдельной формулы в справочнике нет.", vatDifference], owner: "Маркетинг"
};
export const promotionConditions: Profile = {
  ...promotions, sources: promotionRuleSources, grain: "Метаданные документа акции и подходящих процентных правил, независимо от совпавших продаж.",
  periodRule: "Метаданные startsOn/endsOn — даты самого документа акции data_nachala_deystviya/data_okonchaniya_deystviya, обрезанные slice(0,10); они НЕ заменяются сроками строк правил. Пересечение с окном и статус проверяются по этим календарным строкам. «Сегодня» — new Date().toISOString().slice(0,10).",
  exclusions: ["Документ акции posted=true, deletion_mark IS NOT TRUE; способ «Процент», значение >0. Возвратные/продажные строки отчётов не формируют счётчик условий."],
  limitations: ["Наличие условий/явных товарных ключей не подтверждает продажи, расходы или эффект акции. Документ может пройти метаданный счётчик, даже если пересечение сроков конкретных правил пусто или состав товаров не прочитан."]
};
export const orderSources = [
  source("document_zakaz_postavschiku", ["ref_key", "date", "posted", "deletion_mark", "zakryt", "summa_dokumenta", "magazin_key", "kontragent_key"]),
  source("document_zakaz_postavschiku_etapy_oplat", ["_parent_ref_key", "summa", "data_platezha"]),
  source("document_postuplenie_tovarov", ["zakaz_postavschiku_key", "summa_dokumenta", "date", "posted", "deletion_mark"]),
  source("catalog_kontragenty", ["ref_key", "description"])
];
export const orders: Profile = { ...base, sources: orderSources, grain: "Заказ или дата этапа оплаты × поставщик.", limitations: ["Заказ/этап — план, не факт оплаты, не весь долг поставщику. Число отчётов/заказов не равно числу этапов."], differences: [], owner: "Закупки, финансист" };
export const purchase: Profile = {
  ...stock, sources: [...balances, ...costs, ...checkLines, ...orderSources, source("document_zakaz_postavschiku_tovary", ["_parent_ref_key", "nomenklatura_key", "kolichestvo", "summa", "summa_nds"]), source("catalog_nomenklatura", ["normativnyy_zapas_*", "osnovnoy_postavschik_astana_key", "osnovnoy_postavschik_temirtau_key", "osnovnoy_postavschik_karaganda_key", "osnovnoy_postavschik_pavlodar_key"])],
  periodRule: "Дата расчёта — последний balance_period <= requestedTo; без снимка — requestedTo/текущий момент. Спрос — чеки [дата расчёта−28 дней,дата расчёта), прогноз — 7 дней. Исполнение — заказы предшествующих 7 дней против бюджета на начале этих 7 дней. «С» не меняет эти окна. Для каждого бюджета цена строго до своей даты расчёта.",
  grain: "Пара точка × товар из остатков/чеков/открытых заказов, с распознанным положительным нормативом и положительной недельной потребностью; затем суммы.",
  exclusions: ["Норматив сам по себе не создаёт пару без остатка, спроса или открытого заказа. Склад должен сопоставиться с catalog_sklady; сырые количества складов складываются со знаками, резерв не вычитается.", "Чеки проведены/неудалены; ограничения ненулевого заголовка отчёта продаж здесь нет. Заказы и связанные поступления — проведённые/неудалённые с date < дата расчёта."],
  differences: ["Код трактует normativnyy_zapas_* как целевое количество. Полная бизнес-семантика единиц и все соответствия точек полям не подтверждены.", "Групповые запасные нормы §5.3 (7/14/30/14/14 дней) для пропущенных пар не реализованы. Потребность обрезается на нуле по каждому товару, затем суммируется; сезонный множитель равен 1.", coverageDifference, costDifference], owner: "Закупки, финансист"
};
export const lost: Profile = {
  ...base, sources: [...checkLines, ...balances], grain: "Точка × товар × момент снимка; только локальные A/B по положительной чистой чековой выручке.",
  periodRule: "Эффективный to = более ранняя из requestedTo и последнего balance_period <= requestedTo; без снимка — requestedTo. Чеки в [from,to); снимки balance_period в [from+1 день,to], включая to. Без «с» сервис берёт 28 дней до эффективного to.",
  exclusions: ["Чеки проведены/неудалены, товарный ключ заполнен; фильтра ненулевого заголовка отчёта продаж здесь нет. Только пары с положительной чистой выручкой и хотя бы одним неположительным остатком входят в результат.", "Склад должен сопоставиться с catalog_sklady. Количество складов одной точки/товара неттируется со знаками. Дата снимка без строки этой пары считается нулевым запасом; дата без самого снимка не создаётся."],
  limitations: ["Оценка несостоявшегося оборота, не наблюдаемая продажа и не прибыль. Счётчик снимков — разные значения balance_period, не DISTINCT календарных дат; при нескольких снимках в день возможен повторный вклад.", "ABC здесь использует накопленную долю ДО текущего товара; пересекающий порог товар остаётся в предыдущем классе. Это не сетевой ABC «Номенклатуры»."],
  differences: ["Средняя выручка делится на календарную длину эффективного окна, не дни наличия. Источник спроса — чековые строки.", "Доля упущенных продаж к выручке и её норматив ≤1%/>3% пока не опубликованы отдельным показателем.", coverageDifference], owner: "Управляющий точки, закупки"
};
export const cash: Profile = {
  ...base, sources: cashSources, grain: "Строки ПКО/РКО сначала суммируются по статье, затем по подтверждённому виду потока; сеть за окно.",
  limitations: ["Банк не подключён; это только кассовая часть ОДДС. Название статьи не подтверждает финансовую классификацию.", "Все три statement-потока NULL, если нет ни одной подтверждённой внешней статьи с ненулевым оборотом. Если такая статья есть, отдельный поток без движений может быть техническим 0; общий статус остаётся partial.", "Оборот классификации = abs(приход статьи)+abs(расход статьи) после исключений; встречные строки внутри одной стороны статьи уже могут погаситься."],
  exclusions: ["Выемки ККМ и переводы своих касс по структурным реквизитам исключаются автоматически. Остальные касса↔банк/размен/свои перемещения — только при approved=true и flow_type=internal."],
  differences: ["§4 требует кассу И банк и сверку начала/конца; полного ОДДС сейчас нет."], owner: "Финансист"
};
export const cashBalance: Profile = {
  ...base,
  sources: [source("accumulation_register_denezhnye_sredstva_nalichnye_balance", ["balance_period", "magazin_key", "summa_balance"]), source("accumulation_register_denezhnye_sredstva_kkm_balance", ["balance_period", "kassa_kkm_key", "summa_balance"]), source("catalog_kassy_kkm", ["ref_key", "magazin_key"])],
  grain: "Кассы/ККМ одной последней даты своего регистра; суммы по юридическим ключам магазинов и сети.",
  periodRule: "Каждый регистр выбирает свою максимальную balance_period <= toExclusive/текущий момент, не оборот за выбранные даты. Даты двух источников могут различаться.",
  exclusions: [], limitations: ["Юридические старые/активные ключи одной физической точки не объединены автоматически. Остаток регистра не доказывает физическую наличность без сверки/утверждённого начального баланса.", "Отсутствующая строка источника даёт техническое 0 в API, а дата снимка NULL; это не доказанный нулевой остаток."],
  differences: ["Банк и эквайринг в пути отсутствуют, полная денежная позиция не рассчитана."], owner: "Финансист"
};
export const acquiring: Profile = {
  ...base,
  sources: [source("accumulation_register_prodazhi_po_platezhnym_kartam_record_type", ["period", "active", "magazin_key", "summa_operatsiy_prodazhi", "summa_operatsiy_vozvrata", "nachislennaya_summa_komissii", "otmenennaya_summa_komissii", "vozvraschaemaya_summa_komissii"])],
  grain: "Запись регистра → магазин; сетевой итог до ограничения таблицы limit.",
  periodRule: "period не NULL, period >= from AND period < toExclusive. Это оборот регистра, не его снимок и не даты зачисления банком.",
  exclusions: ["active IS NOT FALSE: NULL тоже проходит. Фильтры posted/deletion_mark документов здесь не применяются. Пустой магазин нормализован в «Без магазина»."],
  limitations: ["Банк не подключён; карточный оборот/записанная комиссия не подтверждают зачисления и деньги в пути."],
  differences: ["Карточный оборот не заменяет эквайринг в пути §3.2."]
};
export const manual: Profile = { ...base, sources: manualSources, grain: "Ручная запись реестра, затем сумма активных записей.", periodRule: "Реестр не фильтруется общими датами продаж. Дата/частота введены вручную; будущие платежи автоматически не разворачиваются.", exclusions: [], limitations: ["Неполный ручной реестр не означает отсутствия реальных обязательств. Суммы разных периодичностей не нормализуются."], differences: ["Реестр не является подтверждёнными обязательствами на 30 дней или полной кредиторкой."], owner: "Финансист" };
export const projects: Profile = { ...manual, sources: projectSources, grain: "Ручной проект; итог всех строк, включая отменённые/завершённые.", periodRule: "Проекты не фильтруются общими from/to отчётов; дата старта вводится вручную и не ограничивает сводные суммы.", limitations: ["Ручной «факт» не сверен с банком. Сводные бюджеты не являются денежным лимитом для открытия."], differences: ["Не рассчитаны полная цена открытия, зрелый вклад точки и денежные ограничения §§8–9."], owner: "Собственник" };
export const unavailable: Profile = { ...base, sources: [...bankSources, ...manualSources], grain: "Определение справочника; достоверного рассчитанного значения пока нет.", valueRule: "Показатель недоступен, а не равен нулю. Формула объясняет требуемый расчёт, но не означает, что он выполнен. Нельзя подставить отсутствующие источники, параметры владельца или пример справочника.", exclusions: [], limitations: ["Нет полного банковского источника, расходов/ФОТ по точкам, площадей/смен, налогов, долговых графиков и/или утверждённых параметров, перечисленных в расчёте."], differences: ["Формула справочника документирована; требуемые входы не получены, числовая публикация отсутствует."], owner: "Финансист" };
export const admin: Profile = { ...base, sources: [source("pg_class / pg_stat_user_tables / information_schema.columns", undefined, "Derived")], grain: "Таблица/представление схемы PGSCHEMA, обычно raw_1c; затем итог схемы.", periodRule: "Состояние базы сейчас, без общего фильтра дат продаж.", exclusions: [], limitations: ["Технические сведения о хранилище, не финансовые показатели и не подтверждение качества/полноты данных."], differences: [], owner: "Администратор данных" };

export function metric(title: string, short: string, formula: string, unit: string, profile: Profile, details: Details): MetricDefinition {
  return { ...profile, title, short, formula, unit, ...details };
}

export const netLineSteps = ["По строкам проведённых розничных отчётов складывается сумма продажи и вычитается записанная сумма возвращённой табличной части.", "Сначала считаются денежные/количественные суммы, затем отношение; среднее процентов товаров/магазинов не заменяет процент сети."];
export const costSteps = [
  "Для пары товар/точка берётся первое не-NULL значение: регистр точки → установка точки → последняя установка товара среди всех точек → средневзвешенные поступления 90 дней.",
  "Регистр: active IS NOT FALSE, period < граница оценки, magazin_key не пустой, nomenklatura_key не NULL, tsena > 0; последняя строка по period DESC, line_number DESC, tsena DESC.",
  "Установки: posted=true, deletion_mark IS NOT TRUE, date < граница, товарный ключ заполнен, tsena > 0. Последняя по date DESC, _parent_line_index DESC, ref_key DESC, tsena DESC; для установки точки нужен непустой магазин.",
  "Поступления: posted=true, deletion_mark IS NOT TRUE, date в [граница−90 дней,граница), kolichestvo > 0, summa > 0. Цена = Σ(coalesce(summa,0)−coalesce(summa_nds,0))/Σkolichestvo; результат отдельно на положительность не фильтруется. Внутренние поставщики автоматически не исключены.",
  "Если граница не передана, стоимость ограничена current_timestamp. NULL цены означает отсутствующую оценку, не доверенный 0."
];
export const catalogCostSteps = [
  "Для товара по сети используется только latest_global_costs, затем purchase_costs_90d. Канонический CTE содержит регистр/установки точки, но эти два источника к товарной оценке не присоединяются.",
  ...costSteps.slice(2)
];
export const lossSteps = ["Суммируются summa товарных строк списания и оприходования: posted=true, deletion_mark IS NOT TRUE, date не NULL и в [from,to).", "Пересчёт с теми же фильтрами: uchetnye_dannye_zapolneny=true, summa_fakt не NULL; разница = summa_fakt − coalesce(summa,0). Выбирается последняя line_number для документа/товара, не сумма повторных строк разных измерений.", "Отрицательная денежная разница увеличивает списания, положительная увеличивает излишки. Пустой магазин нормализован в «Без магазина». UNION ALL складывает семьи событий; по основанию документы не дедуплицируются."];
export const attributionSteps = ["Продажная товарная строка с положительными количеством/базовой ценой и скидкой сравнивается с правилами по точке, явному товарному составу сегмента и пересечению полуоткрытых сроков документа/правила.", "Фактический процент = (1 − summa/(kolichestvo×tsena))×100; допуск ±0,25 п.п. Из совпадений одной _id выбирается одно по discount_pct DESC, promo_key."];
export const abcSteps = ["Вес = max(чистая выручка товара,0); сортировка по убыванию веса, затем ключу. Доля = вес/Σвесов×100; при нулевой общей сумме доля 0, накопленная доля техническое 100.", "Накопленная доля включает текущий товар: ≤80% → A, ≤95% → B, иначе C. Пересекающий границу товар попадает в следующий класс; при нулевой базе все товары C. 80/15/5 не гарантирует ровно такие размеры классов."];
export const lostAbcSteps = ["Только товары с чистой чековой выручкой > 0; ранжирование внутри точки по выручке DESC, затем nomenklatura_key.", "share_before = (накопленная сумма включая товар − его выручка)/положительная выручка точки. A: share_before < 0,80; B: 0,80 ≤ share_before < 0,95; остальные исключены. Пересекающий порог товар включён в предшествующий класс — не алгоритм ABC «Номенклатуры»."];
export const xyzSteps = ["На каждый календарный день создаётся запись: чистое количество продаж минус возвраты, отсутствующая строка заполнена 0.", "CV = stddev_samp(дневных количеств)/avg(дневных количеств)×100, выборочный знаменатель N−1. NULL отклонения код заменяет 0; единственный день не доказывает стабильность.", "При среднем ≤0 SQL подставляет техническое 999, класс Z; экран не печатает его как реальный процент. X ≤10%, Y ≤25%, иначе Z."];
export const candidateSteps = ["В одном последнем снимке сначала суммируются положительные исходные количества товара; отрицательные строки не уменьшают запас. Чистое количество строк [from,to) делится на totalDays=max(1,разность UTC-календарных дат to/from), только для скорости количество обрезается на 0.", "Нет положительных чистых продаж: dead_stock, если последняя положительная продажа за историю отсутствует/старше 30 UTC-календарных дней, иначе no_sales. При положительной скорости: >45 дней overstock, >30 дней slow_moving."];
export const budgetSteps = ["Пары поступают из запаса/28-дневных чеков/открытых заказов; карточка товара должна содержать распознанное положительное normativnyy_zapas_* для точки.", "Остаток — знаковая сумма последнего снимка <= даты расчёта, без вычета резерва; открытый заказ — проведённый незакрытый заказ минус связанные поступления по заказу/товару, с date < даты расчёта.", "Прогноз = max(чистое количество чеков за 28 дней,0)/28×7. Бюджетное количество = max(норматив + прогноз − остаток − открытые заказы,0); в результат входят только положительные бюджетные пары.", "Деньги = количество×каноническая стоимость до своей даты расчёта; отсутствующая цена остаётся NULL, headline защищён количественным покрытием. Сезонный множитель сейчас 1."];
export const missingSteps = ["Это требуемая формула справочника, не выполненный расчёт. Достоверный результат публикуется только после получения перечисленных входных данных."];
