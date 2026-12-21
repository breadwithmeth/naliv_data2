import type ExcelJS from "exceljs";
import type { PresentationReport } from "../presentation-report-types.js";
import { blockNames, body, header, integerFormat, moneyFormat, percentFormat, periodNames, quantityFormat, unavailable, windowLabel, worksheet } from "./shared.js";

export function addMethodology(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport, cityCaption: string) {
  const sheet = worksheet(workbook, "Методология", [9, 47, 133], "Как читать показатели, формулы и ограничения",
    `Выбранные города бизнес-листов: ${cityCaption}. Аудиты — вся сеть. Снимок UTC ${report.generatedAt}. Полные исходные значения сохранены; форматы округляют только отображение.`);
  sheet.getRow(4).values = ["№", "Тема", "Метод и ограничения"];
  header(sheet.getRow(4));
  const guide: [string, string][] = [
    ["Периоды", `Основной текущий ${windowLabel(report.main.sales.periods.current)}, предыдущий ${windowLabel(report.main.sales.periods.previous)}. Дополнительный текущий ${windowLabel(report.detail.sales.periods.current)}, предыдущий ${windowLabel(report.detail.sales.periods.previous)}. Правая граница исключена; окна не обязаны совпадать с годом или месяцем.`],
    ["Шаблон продаж", "B/C — текущее количество/выручка; D/E — абсолютное изменение; F/G — процент изменения только автоматической сопоставимой сети; H — текущий оценочный ВД; I — ВД / выручка, НЕ изменение ВД; J/K — абсолютное/относительное изменение ВД; L — абсолютное изменение DISTINCT чеков сети. M:AF сохраняют предыдущую базу, полную выручку/чеки, исходные метрики сети и известную часть ВД."],
    ["Формулы и n/a", "Разность доступна только для двух чисел. Относительное изменение = текущее / предыдущее − 1, только при ненулевой числовой базе. Маржа = оценочный ВД / выручка, только при ненулевой числовой выручке. Формулы сохраняют кеш результата и пересчитываются Excel при изменении исходных ячеек/фильтра в автоматическом режиме расчета. n/a — текст, а не скрытый ноль."],
    ["Видимые итоги", "SUBTOTAL(109) суммирует только видимые строки. Перед суммой SUBTOTAL(102) (COUNT) сравнивается с SUBTOTAL(103) (COUNTA): наличие видимого n/a делает итог n/a. Все скрытые фильтром и вручную строки исключены. Производные показатели итогов рассчитываются из видимых исходных сумм, не суммой процентов."],
    ["Доли и фильтры", "Знаменатели долей — фиксированные суммы всех корневых групп/всех поставщиков города. Фильтр города или числовой доли скрывает строки, но не сокращает городской знаменатель. Сумма видимых долей нескольких городов не является долей сети и может превысить 100%. Нетто знаменатели допускают отрицательные доли после возвратов."],
    ["Чеки DISTINCT", "Итоги presentation:total, packaged, draught и unclassified получены прямым DISTINCT объединением исходных чеков. Total включает ВСЕ товары, услуги, прочие и несопоставленные. Ни чеки корней, ни чеки подкатегорий НЕ суммируются. Складывать разрешено один и тот же DISTINCT итог только между непересекающимися городами/физическими точками. Видимый итог категорий не заявляет число уникальных чеков; фиксированный DISTINCT итог подписан отдельно."],
    ["Количество", "Количество — нетто исходные учетные единицы 1С, включая услуги. Это не единые штуки/литры. Абсолютное количество — сумма модулей исходных количеств: возвраты не погашают пробел стоимости. Доля оцененного количества не равна покрытию выручки или ВД."],
    ["Оценочный ВД", "ВД = нетто розничная сумма строк с записанным НДС − оценочная стоимость нетто количества. НДС розничной выручки не вычитается. Закупочный fallback цены исключает записанный НДС закупочных строк. Это не исторический COGS, не бухгалтерская прибыль и не отчет P&L. При неизвестной цене существенного количества полный ВД агрегата n/a даже при нулевой выручке неоцененных строк."],
    ["Известная часть ВД", "Известная часть = выручка оцененных строк − их оценочная стоимость. Она сохраняется отдельно при неизвестном полном ВД. Нельзя выдавать ее за весь ВД или трактовать долю отнесенной выручки как доказанное покрытие ВД."],
    ["Уникальный поставщик — МОДЕЛЬ", "Для исходного магазина × товара ищутся поставщики проведенных/неудаленных поступлений ТОГО ЖЕ окна. Только единственный известный поставщик получает модельную выручку/ВД пары. Несколько поставщиков, нет закупки либо неизвестная ссылка дают отдельный остаток. В строках ККМ нет подтвержденной партии/поставщика. Основной поставщик текущего каталога не используется."],
    ["Закупки и возвраты", "Headline закупок = сумма заголовков поступлений − сумма заголовков возвратов поставщику. Строки закупок показаны в сверке, не подменяют документную сумму. Неизвестные суммы не обнуляются. Закупка без отнесенных продаж дает нулевой РАСПРЕДЕЛЕННЫЙ модельный ВД, не доказанный фактический доход поставщика."],
    ["Два города поставщика", "Закупки относятся к городу приемного магазина/склада. Модельный ВД — к городу исходной розничной продажи. Склад может не входить в наблюдаемую розничную сопоставимую сеть; закупки сети ограничены ее физическими точками. Совпадение ИНН с внутренней организацией — только флаг, все суммы сохранены."],
    ["Классификация", "Используется текущая иерархия каталога, не историческая. Подкатегория презентации — первая дочерняя папка под корнем, иначе корень. Вид напитка и основание сохранены в аудите; неизвестный вид не выдумывается и не отбрасывается. Все корни доступны в общих продажах/долях."],
    ["Сравнимая сеть", "Автоматическая сеть определяется отдельно в основном и дополнительном окнах: физическая точка должна иметь положительные продажи по всем товарам и в текущем, и в предыдущем окне. Нет положительных продаж предыдущего окна — точка исключена. Это не доказательство даты открытия. При пустой сети все ее метрики и изменения n/a."],
    ["Аудиты и редактирование", "Качество, магазины, классификация, стоимость и атрибуция содержат всю сеть независимо от city. Автофильтр аудит-листа не удаляет исходные ключи/периоды. Ручная правка ячеек не пересчитывает DISTINCT состав чеков, классификацию, стоимость или принадлежность сети: для новых исходных данных сформируйте файл заново."],
    ["Снижения и задачи", "Лист снижений содержит только наблюдаемое отрицательное абсолютное изменение сопоставимой сети с существующей ненулевой базой. Причины не выводятся из корреляций. Задачи предлагают проверку подтвержденных пробелов данных; комментарий, ответственный и срок — редактируемые бизнес-вводы."]
  ];
  let index = 0;
  for (const [topic, text] of guide) {
    const row = sheet.addRow([++index, topic, text]);
    body(row);
    row.height = 85;
    row.getCell(3).alignment = { wrapText: true, vertical: "middle" };
    row.commit();
  }
  const sourceMethods = new Set([...report.methodology, ...report.main.sales.methodology, ...report.detail.sales.methodology]);
  for (const text of sourceMethods) {
    const row = sheet.addRow([++index, "Метод SQL-снимка", text]);
    body(row);
    row.height = 85;
    row.getCell(3).alignment = { wrapText: true, vertical: "middle" };
    row.commit();
  }
  sheet.commit();
}

export function addQuality(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport) {
  const sheet = worksheet(workbook, "Качество данных", [64, 41, 41, 41, 41], "Покрытие, сверки и пробелы — ВСЯ СЕТЬ",
    "НЕ ограничено выбранными городами: это аудит первоисточников. Наблюдение дней не доказывает полноту. Отсутствующие суммы и ВД — n/a; документные количества/дни могут быть настоящим нулем. Закупочные строки не подменяют суммы заголовков.");
  const windows = [
    { block: report.main, key: "main" as const, period: "current" as const },
    { block: report.main, key: "main" as const, period: "previous" as const },
    { block: report.detail, key: "detail" as const, period: "current" as const },
    { block: report.detail, key: "detail" as const, period: "previous" as const }
  ];
  sheet.getRow(4).values = ["Показатель", ...windows.map((value) => `${blockNames[value.key]}: ${periodNames[value.period].toLowerCase()} ${windowLabel(value.block.sales.periods[value.period])}`)];
  header(sheet.getRow(4));
  const add = (label: string, getter: (value: typeof windows[number]) => string | number | null | undefined, format?: string) => {
    const row = sheet.addRow([label, ...windows.map((value) => getter(value) ?? unavailable)]);
    body(row);
    if (format) for (let column = 2; column <= 5; column++) row.getCell(column).numFmt = format;
    row.commit();
  };
  add("Статус наблюдения чеков", ({ block, period }) => {
    const status = block.sales.coverage.find((value) => value.period === period)?.status;
    return status === "empty" ? "Нет истории — сравнение n/a" : status === "partial" ? "Неполное наблюдение" : status === "observed" ? "Наблюдаемое, не гарантия полноты" : unavailable;
  });
  add("Дней с подходящими чеками", ({ block, period }) => block.sales.coverage.find((value) => value.period === period)?.coveredDays, integerFormat);
  add("Ожидается календарных дней", ({ block, period }) => block.sales.coverage.find((value) => value.period === period)?.expectedDays, integerFormat);
  add("Первый наблюдаемый чек", ({ block, period }) => block.sales.coverage.find((value) => value.period === period)?.dateFrom);
  add("Последний наблюдаемый чек", ({ block, period }) => block.sales.coverage.find((value) => value.period === period)?.dateTo);
  add("Документов подходящих чеков", ({ block, period }) => block.sales.coverage.find((value) => value.period === period)?.receiptCount, integerFormat);
  const salesFields = [
    ["Нетто заголовки чеков с НДС, KZT", "headerRevenue", moneyFormat], ["Нетто строки чеков с НДС, KZT", "lineRevenue", moneyFormat],
    ["Строки минус заголовки, KZT", "difference", moneyFormat], ["Положительные продажные документы DISTINCT", "positiveSaleReceiptCount", integerFormat],
    ["Возвратные документы", "returnReceiptCount", integerFormat], ["Чеки без товарных строк", "receiptsWithoutLines", integerFormat],
    ["Строки чеков", "lineCount", integerFormat], ["Абсолютное количество, смешанные учетные ед.", "absoluteQuantity", quantityFormat],
    ["Количество без цены, абсолютное", "unvaluedQuantity", quantityFormat], ["Известная часть оценочной стоимости, KZT", "valuedCost", moneyFormat],
    ["Нетто выручка неоцененных строк, KZT", "unvaluedRevenue", moneyFormat], ["Полный ВД, ОЦЕНКА KZT", "estimatedGrossIncome", moneyFormat]
  ] as const;
  for (const [label, field, format] of salesFields) add(label, ({ block, period }) => block.sales.dataQuality.periods.find((value) => value.period === period)?.[field], format);
  add("Известная часть ВД — не полный ВД, KZT", ({ block, period }) => {
    const total = block.sales.aggregates.find((value) => value.period === period && value.scope === "all" && value.groupKind === "presentation" && value.groupKey === "total");
    return total ? total.valuedRevenue - total.valuedCost : null;
  }, moneyFormat);
  add("Доля оцененного абсолютного количества — НЕ покрытие ВД", ({ block, period }) => {
    const value = block.sales.dataQuality.periods.find((item) => item.period === period);
    return value && value.absoluteQuantity !== 0 ? 1 - value.unvaluedQuantity / value.absoluteQuantity : null;
  }, percentFormat);
  add("Физических точек в независимой сопоставимой сети", ({ block }) => block.sales.cohort.selectedStoreKeys.length, integerFormat);
  add("Глобальная история чеков: первая дата", ({ block }) => block.sales.dataQuality.global.dateFrom);
  add("Глобальная история чеков: последняя дата", ({ block }) => block.sales.dataQuality.global.dateTo);
  add("Глобальная история: дней с чеками", ({ block }) => block.sales.dataQuality.global.coveredDays, integerFormat);
  sheet.addRow([]).commit();
  const purchasingHeader = sheet.addRow(["Закупки: проведенные, неудаленные поступления / возвраты поставщику — ВСЯ СЕТЬ"]);
  sheet.mergeCells(purchasingHeader.number, 1, purchasingHeader.number, 5);
  header(purchasingHeader);
  for (const [label, field] of [
    ["Первая дата закупок окна", "dateFrom"], ["Последняя дата закупок окна", "dateTo"],
    ["Глобально первая дата поступления", "sourceDateFrom"], ["Глобально последняя дата поступления", "sourceDateTo"]
  ] as const) add(label, ({ block, period }) => block.purchasingQuality.find((value) => value.period === period)?.[field]);
  add("Статус наблюдения закупок", ({ block, period }) => {
    const status = block.purchasingQuality.find((value) => value.period === period)?.status;
    return status === "empty" ? "Нет истории — суммы n/a" : status === "partial" ? "Частичная история — вне наблюдения не восстановлено" : status === "observed" ? "Наблюдаемое, не гарантия полноты" : unavailable;
  });
  for (const [label, field, format] of [
    ["Поступлений документов", "receiptDocuments", integerFormat], ["Возвратов поставщику документов", "returnDocuments", integerFormat],
    ["Поставщиков в окне", "supplierCount", integerFormat], ["Поступлений с неизвестной суммой", "missingReceiptAmounts", integerFormat],
    ["Возвратов с неизвестной суммой", "missingReturnAmounts", integerFormat], ["Поступлений без строк", "receiptsWithoutLines", integerFormat],
    ["Суммы заголовков поступлений, KZT", "receiptAmount", moneyFormat], ["Суммы заголовков возвратов, KZT", "returnAmount", moneyFormat],
    ["Суммы строк поступлений, KZT", "purchaseLineAmount", moneyFormat], ["Заголовки поступлений минус строки, KZT", "documentLineDifference", moneyFormat]
  ] as const) add(label, ({ block, period }) => block.purchasingQuality.find((value) => value.period === period)?.[field], format);
  add("Закупки нетто по заголовкам, KZT", ({ block, period }) => {
    const value = block.purchasingQuality.find((item) => item.period === period);
    return value && value.receiptAmount !== null && value.returnAmount !== null ? value.receiptAmount - value.returnAmount : null;
  }, moneyFormat);
  sheet.addRow([]).commit();
  const missing = sheet.addRow(["Даты без подходящих чеков — по всем четырем окнам, ВСЯ СЕТЬ"]);
  sheet.mergeCells(missing.number, 1, missing.number, 5);
  header(missing);
  const dates = windows.map(({ block, period }) => block.sales.coverage.find((value) => value.period === period)?.missingDays ?? []);
  for (let index = 0; index < Math.max(...dates.map((value) => value.length)); index++) {
    sheet.addRow([index + 1, ...dates.map((value) => value[index] ?? "")]).commit();
  }
  sheet.commit();
}
