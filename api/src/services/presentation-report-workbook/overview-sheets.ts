import type ExcelJS from "exceljs";
import type { PresentationReport } from "../presentation-report-types.js";
import type { BlockKey, FormulaValue, Group, SalesContext } from "./shared.js";
import { blockNames, body, difference, header, moneyFormat, nullableSum, percentFormat, periodNames, presentationNames, quantityFormat, unavailable, windowLabel, worksheet } from "./shared.js";

export function addOverview(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport, contexts: Record<BlockKey, SalesContext>, cityCaption: string) {
  const sheet = worksheet(workbook, "Обзор и настройки", [28, 24, 27, 27, 18, 19, 21, 28, 28, 90],
    "Итоги выбранных периодов — отдельный презентационный отчет",
    `Основной ${windowLabel(report.main.sales.periods.current)} против ${windowLabel(report.main.sales.periods.previous)}; дополнительный ${windowLabel(report.detail.sales.periods.current)} против ${windowLabel(report.detail.sales.periods.previous)}. Города: ${cityCaption}. Правая дата исключена.`);
  sheet.mergeCells("A3:J3");
  sheet.getCell("A3").value = `Снимок UTC: ${report.generatedAt}. Параметры: from=${report.params.from}; to=${report.params.to}; monthFrom=${report.params.monthFrom}; monthTo=${report.params.monthTo}; city=${cityCaption}. Для изменения периодов/городов сформируйте новый экспорт; Excel-фильтры меняют только видимые строки.`;
  sheet.getCell("A3").alignment = { wrapText: true };
  sheet.getRow(3).height = 46;
  sheet.getRow(4).values = ["Период отчета", "Окно", "Начало включено", "Конец исключен", "Статус истории", "Дней с чеками", "Дней календаря", "Первая дата чеков", "Последняя дата чеков", "ЯВНОЕ ПРЕДУПРЕЖДЕНИЕ — покрытие всей сети, не доказательство полноты"];
  header(sheet.getRow(4));
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    for (const period of ["current", "previous"] as const) {
      const coverage = block.sales.coverage.find((value) => value.period === period);
      const window = block.sales.periods[period];
      const status = coverage?.status ?? "empty";
      const warning = status === "empty"
        ? "Истории подходящих чеков в этом окне нет. Выручка, количество, ВД и сравнения этого окна — n/a, НЕ ноль. Отчет текущего окна остается доступен."
        : status === "partial"
          ? `Покрытие неполное: ${coverage!.coveredDays}/${coverage!.expectedDays} календарных дней с чеками. Суммы относятся только к наблюдаемым документам; пропущенные даты перечислены в качестве данных.`
          : `Наблюдаются чеки в ${coverage!.coveredDays}/${coverage!.expectedDays} днях. Это НЕ доказательство полноты загрузки документов.`;
      const row = sheet.addRow([blockNames[blockKey], periodNames[period], window.from, window.to, status === "empty" ? "Нет истории" : status === "partial" ? "Неполное" : "Наблюдаемое",
        coverage?.coveredDays ?? 0, coverage?.expectedDays ?? (Date.parse(window.to) - Date.parse(window.from)) / 86_400_000,
        coverage?.dateFrom ?? unavailable, coverage?.dateTo ?? unavailable, warning]);
      row.height = 70;
      body(row);
      row.getCell(10).alignment = { wrapText: true, vertical: "middle" };
      if (status !== "observed") row.getCell(10).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE6B5" } };
      row.commit();
    }
  }
  sheet.addRow([]).commit();
  const headline = sheet.addRow(["Выборка продаж", "Окно", "Количество, учетные ед.", "Выручка, KZT с НДС", "ВД, ОЦЕНКА KZT", "Известная часть ВД", "Чеки DISTINCT", "Сопоставимых точек", "Неоцененное абсолютное количество", "Комментарий"]);
  header(headline);
  const totalGroup: Group = { kind: "presentation", key: "total", name: presentationNames.total };
  for (const blockKey of ["main", "detail"] as const) {
    const context = contexts[blockKey];
    for (const period of ["current", "previous"] as const) {
      const value = context.metrics(period, totalGroup);
      const row = sheet.addRow([blockNames[blockKey], `${periodNames[period]} ${windowLabel(context.sales.periods[period])}`,
        value?.quantity ?? unavailable, value?.revenue ?? unavailable, value?.estimatedGrossIncome ?? unavailable,
        value ? value.valuedRevenue - value.valuedCost : unavailable, value?.receiptCount ?? unavailable, context.cohortStores.length,
        value?.unvaluedQuantity ?? unavailable,
        context.cohortStores.length ? "Автоматическая сеть: положительные продажи в обоих окнах. ВД — оценочный, не историческая себестоимость." : "Сопоставимая сеть пуста: ее показатели и сравнения n/a. Нет оснований объявлять это нулевым ростом или падением."]);
      body(row, true);
      for (const column of [3, 9]) row.getCell(column).numFmt = quantityFormat;
      for (const column of [4, 5, 6]) row.getCell(column).numFmt = moneyFormat;
      row.height = 65;
      row.commit();
    }
  }
  sheet.addRow([]).commit();
  const allocationHeader = sheet.addRow(["Модель поставщиков", "Окно", "Закупки нетто, KZT", "Отнесенная выручка", "Отнесенный ВД, ОЦЕНКА", "Остаток выручки", "Остаток ВД, ОЦЕНКА", "Доля отнесенной выручки", "Известная часть ВД модели", "Ограничение"]);
  header(allocationHeader);
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    for (const period of ["current", "previous"] as const) {
      const suppliers = block.suppliers.filter((value) => value.period === period && (!contexts[blockKey].cities.size || contexts[blockKey].cities.has(value.city)));
      const residual = block.residual.filter((value) => value.period === period && (!contexts[blockKey].cities.size || contexts[blockKey].cities.has(value.city)));
      const salesAvailable = contexts[blockKey].observed(period);
      const purchasesAvailable = block.purchasingQuality.some((value) => value.period === period && value.status !== "empty");
      const assignedRevenue = salesAvailable ? suppliers.reduce((sum, value) => sum + value.salesRevenue, 0) : null;
      const assignedIncome = salesAvailable ? suppliers.length ? nullableSum(suppliers, (value) => value.estimatedGrossIncome) : 0 : null;
      const residualRevenue = salesAvailable ? residual.reduce((sum, value) => sum + value.salesRevenue, 0) : null;
      const residualIncome = salesAvailable ? residual.length ? nullableSum(residual, (value) => value.estimatedGrossIncome) : 0 : null;
      const total = contexts[blockKey].metrics(period, totalGroup);
      const row = sheet.addRow([blockNames[blockKey], `${periodNames[period]} ${windowLabel(block.sales.periods[period])}`,
        purchasesAvailable ? suppliers.length ? nullableSum(suppliers, (value) => value.purchases) ?? unavailable : 0 : unavailable,
        assignedRevenue ?? unavailable, assignedIncome ?? unavailable, residualRevenue ?? unavailable, residualIncome ?? unavailable,
        assignedRevenue !== null && total && total.revenue !== 0 ? assignedRevenue / total.revenue : unavailable,
        salesAvailable ? suppliers.reduce((sum, value) => sum + value.knownEstimatedGrossIncome, 0) + residual.reduce((sum, value) => sum + value.knownEstimatedGrossIncome, 0) : unavailable,
        "Сопоставление: исходный магазин × товар, единственный поставщик закупки в том же окне. Доля относится к нетто ВЫРУЧКЕ, не к покрытию ВД. Текущий основной поставщик каталога не используется."]);
      body(row);
      for (const column of [3, 4, 5, 6, 7, 9]) row.getCell(column).numFmt = moneyFormat;
      row.getCell(8).numFmt = percentFormat;
      row.height = 75;
      row.commit();
    }
  }
  const notes = [
    "n/a — отсутствующая история, неизвестная стоимость или недопустимый знаменатель. Тире в числовой ячейке — настоящий ноль. Не заменяйте n/a нулем.",
    "Неопределенный вид напитка не отбрасывается: он включен в общий DISTINCT итог всех товаров, общие корневые доли, отдельный фиксированный итог и аудит классификации.",
    "Полный ВД агрегата недоступен при неизвестной стоимости любого существенного исходного количества. Известная часть ВД показана отдельно и не является полным результатом.",
    "Основной и дополнительный периоды могут пересекаться: их суммы нельзя складывать. Закупки и ВД имеют разную городскую привязку; одинаковая строка города не доказывает поставку именно проданного товара.",
    "Все поставщики сохранены, без отсечения по доле или топ-10. Совпадение ИНН с внутренними организациями — только флаг, не исключение. Остаток дохода вынесен отдельно и не изображается поставщиком.",
    "Первичные сверки и аудиты содержат ВСЮ СЕТЬ независимо от city. Бизнес-листы ограничены выбранными городами; их суммы могут отличаться от полно-сетевых аудитов.",
    "Числа берутся из SQL-снимка 1С, не из презентации-шаблона. Причины снижения, ответственные и сроки не выдумываются: заполните их в редактируемой таблице задач."
  ];
  for (const text of notes) {
    const row = sheet.addRow([text]);
    sheet.mergeCells(row.number, 1, row.number, 10);
    row.getCell(1).alignment = { wrapText: true, vertical: "middle" };
    row.height = 52;
    row.commit();
  }
  sheet.commit();
}

export function addDeclines(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport, contexts: Record<BlockKey, SalesContext>, cities: Set<string>) {
  const sheet = worksheet(workbook, "Наблюдаемые снижения", [27, 29, 50, 37, 24, 24, 24, 23, 78],
    "Только подтвержденные отрицательные изменения сопоставимой сети",
    "Строки появляются только при существующей ненулевой предыдущей базе и фактическом уменьшении. Причины, владельцы и сроки не назначаются автоматически. Пустая сопоставимая сеть означает n/a, не снижение.");
  sheet.getRow(4).values = ["Период отчета", "Город / выборка", "Группа / поставщик", "Показатель", "Предыдущая база", "Текущее значение", "Δ абсолютная", "Δ относительная", "Комментарий / причина — бизнес-ввод"];
  header(sheet.getRow(4));
  let count = 0;
  const add = (blockKey: BlockKey, city: string, name: string, metric: string, previous: FormulaValue, current: FormulaValue) => {
    if (previous === null || current === null || previous === 0 || current >= previous) return;
    const row = sheet.addRow([blockNames[blockKey], city, name, metric, previous, current, null, null, ""]);
    difference(row, 7, 5, 6);
    difference(row, 8, 5, 6, true);
    for (const column of [5, 6, 7]) row.getCell(column).numFmt = moneyFormat;
    row.getCell(8).numFmt = percentFormat;
    body(row);
    row.commit();
    count++;
  };
  for (const blockKey of ["main", "detail"] as const) {
    const context = contexts[blockKey];
    for (const group of context.rootGroups) {
      const previous = context.metrics("previous", group, true);
      const current = context.metrics("current", group, true);
      add(blockKey, "Выбранная сопоставимая сеть", group.name, "Выручка с НДС, KZT", previous?.revenue ?? null, current?.revenue ?? null);
      add(blockKey, "Выбранная сопоставимая сеть", group.name, "ВД, ОЦЕНКА KZT", previous?.estimatedGrossIncome ?? null, current?.estimatedGrossIncome ?? null);
    }
    if (!context.cohortStores.length) continue;
    const previous = new Map(report[blockKey].suppliers.filter((value) => value.period === "previous").map((value) => [JSON.stringify([value.city, value.supplierKey]), value]));
    for (const current of report[blockKey].suppliers) {
      if (current.period !== "current" || (cities.size && !cities.has(current.city))) continue;
      const old = previous.get(JSON.stringify([current.city, current.supplierKey]));
      add(blockKey, current.city, current.supplierName, "Сеть: закупки нетто, KZT", old?.cohortPurchases ?? null, current.cohortPurchases);
      add(blockKey, current.city, current.supplierName, "Сеть: распределенный ВД, ОЦЕНКА", old?.cohortEstimatedGrossIncome ?? null, current.cohortEstimatedGrossIncome);
    }
  }
  if (!count) {
    const row = sheet.addRow(["Нет подтвержденных снижений с ненулевой базой; это не утверждение о росте. При отсутствии истории/сопоставимой сети сравнение недоступно."]);
    sheet.mergeCells(row.number, 1, row.number, 9);
    row.getCell(1).alignment = { wrapText: true };
    row.height = 48;
    row.commit();
  } else sheet.autoFilter = { from: "A4", to: `I${count + 4}` };
  sheet.commit();
}

export function addTasks(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport) {
  const sheet = worksheet(workbook, "Задачи и комментарии", [65, 105, 35, 25], "Редактируемые задачи и бизнес-комментарии",
    "Автоматически предложены только проверки подтвержденного качества данных всей сети. Причины, ответственный и срок — пустые бизнес-вводы. Дополните свободные строки; файл не назначает владельцев и не меняет 1С.");
  sheet.getRow(4).values = ["Задача", "Комментарий", "Ответственный", "Срок"];
  header(sheet.getRow(4));
  const tasks: [string, string][] = [];
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    for (const period of ["current", "previous"] as const) {
      const coverage = block.sales.coverage.find((value) => value.period === period);
      if (!coverage || coverage.status === "empty") tasks.push(["Проверить доступность истории чеков", `${blockNames[blockKey]}, ${periodNames[period].toLowerCase()} ${windowLabel(block.sales.periods[period])}: история не наблюдается; сравнения n/a.`]);
      else if (coverage.status === "partial") tasks.push(["Проверить пропущенные дни загрузки", `${blockNames[blockKey]}, ${periodNames[period].toLowerCase()}: ${coverage.coveredDays}/${coverage.expectedDays} дней; перечень дат на листе «Качество данных».`]);
      const quality = block.sales.dataQuality.periods.find((value) => value.period === period);
      if (quality && quality.unvaluedQuantity > 0.000000001) tasks.push(["Проверить стоимость неоцененных товаров", `${blockNames[blockKey]}, ${periodNames[period].toLowerCase()}: абсолютное количество без цены ${quality.unvaluedQuantity}; полный ВД n/a. Исходные пары на листе «Оценка стоимости».`]);
      if (quality && quality.difference !== null && quality.difference !== 0) tasks.push(["Проверить сверку заголовков и товарных строк", `${blockNames[blockKey]}, ${periodNames[period].toLowerCase()}: строки минус заголовки ${quality.difference} KZT; не распределять разницу по категориям без первичных оснований.`]);
      const purchases = block.purchasingQuality.find((value) => value.period === period);
      if (purchases && (purchases.missingReceiptAmounts || purchases.missingReturnAmounts || purchases.receiptsWithoutLines)) tasks.push(["Проверить первичные документы закупок", `${blockNames[blockKey]}, ${periodNames[period].toLowerCase()}: поступления без суммы ${purchases.missingReceiptAmounts}, возвраты без суммы ${purchases.missingReturnAmounts}, поступления без строк ${purchases.receiptsWithoutLines}.`]);
    }
    const uncertain = block.sales.dataQuality.taxonomy.filter((item) => item.presentationKind === "unclassified" || item.issue);
    if (uncertain.length) tasks.push(["Проверить текущую классификацию товаров", `${blockNames[blockKey]}: ${uncertain.length} товаров с неопределенным видом напитка или проблемой иерархии. Не назначать вид по выручке; смотрите причины в «Классификация».`]);
    if (block.residual.length) tasks.push(["Разобрать нераспределенный компонент модели", `${blockNames[blockKey]}: причины и пары на листах «Нераспределенный доход» и «Атрибуция поставщиков». Несколько поставщиков/нет закупки не дают фактическую партию; остаток не присваивать произвольно.`]);
  }
  for (const [task, comment] of tasks) {
    const row = sheet.addRow([task, comment, "", ""]);
    body(row);
    row.height = 66;
    row.commit();
  }
  for (let index = 0; index < 12; index++) {
    const row = sheet.addRow(["", "", "", ""]);
    body(row);
    row.commit();
  }
  sheet.autoFilter = { from: "A4", to: `D${4 + tasks.length + 12}` };
  sheet.commit();
}
