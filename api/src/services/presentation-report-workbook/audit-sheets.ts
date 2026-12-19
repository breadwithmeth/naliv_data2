import type ExcelJS from "exceljs";
import type { PresentationReport } from "../presentation-report-types.js";
import { blockNames, costNames, header, moneyFormat, integerFormat, periodNames, presentationNames, quantityFormat, reasonNames, unavailable, worksheet } from "./shared.js";

export async function addAudits(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport, checkpoint: (row: number) => Promise<void>) {
  const stores = worksheet(workbook, "Магазины и исходные ключи", [28, 43, 64, 29, 21, 23, 43, 66], "Физические магазины, исходные ключи и состав сети — ВСЯ СЕТЬ",
    "Независимый состав основного/дополнительного окон. Не ограничено city. Стоимость и поставщик выбираются по исходному магазину ДО физического объединения. Активность в обоих окнах не доказывает дату открытия.");
  stores.getRow(4).values = ["Период отчета", "Физический ключ", "Название / адрес", "Город", "Положительные продажи в обоих", "В сопоставимой сети", "Исходный ключ 1С", "Исходное название"];
  header(stores.getRow(4));
  for (const blockKey of ["main", "detail"] as const) {
    const sales = report[blockKey].sales;
    const selected = new Set(sales.cohort.selectedStoreKeys);
    const physical = new Map(sales.stores.map((value) => [value.key, value]));
    for (const source of sales.dataQuality.sourceStores) {
      const store = physical.get(source.physicalKey);
      const row = stores.addRow([blockNames[blockKey], source.physicalKey, store?.name ?? source.name, source.city,
        store?.comparableByActivity ? "Да" : "Нет", selected.has(source.physicalKey) ? "Да" : "Нет", source.key, source.name]);
      row.commit();
      await checkpoint(row.number);
    }
  }
  stores.autoFilter = { from: "A4", to: `H${4 + report.main.sales.dataQuality.sourceStores.length + report.detail.sales.dataQuality.sourceStores.length}` };
  stores.commit();
  const taxonomy = worksheet(workbook, "Классификация", [28, 43, 64, 43, 43, 29, 43, 64, 79, 44, 43, 86, 24, 24, 24, 24],
    "Текущая классификация товаров и причины — ВСЯ СЕТЬ",
    "Это текущий каталог, НЕ историческая классификация. Все товары сохранены: прочие, услуги, отсутствующие корни и неопределенные виды напитков. Подкатегория — первая дочерняя папка под корнем (fallback корень). Не ограничено city.");
  taxonomy.getRow(4).values = ["Период отчета", "Ключ товара", "Название", "Ключ корня", "Корневая группа", "Вид презентации", "Ключ подкатегории", "Подкатегория презентации", "Основание вида", "Член старой группы", "Проблема иерархии", "Путь ключей товар → корень", "Количество текущее", "Выручка текущая с НДС", "Количество предыдущее", "Выручка предыдущая с НДС"];
  header(taxonomy.getRow(4));
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    const currentObserved = block.sales.coverage.some((value) => value.period === "current" && value.status !== "empty");
    const previousObserved = block.sales.coverage.some((value) => value.period === "previous" && value.status !== "empty");
    for (const item of block.sales.dataQuality.taxonomy) {
      const row = taxonomy.addRow([blockNames[blockKey], item.itemKey, item.name, item.rootKey, item.rootName,
        item.presentationKind ? `${item.presentationKind}: ${presentationNames[item.presentationKind]}` : unavailable,
        item.presentationCategoryKey ?? unavailable, item.presentationCategoryName ?? unavailable, item.presentationReason ?? unavailable,
        item.member ?? unavailable, item.issue ?? "", item.path.join(" → "),
        currentObserved ? item.currentQuantity : unavailable, currentObserved ? item.currentRevenue : unavailable,
        previousObserved ? item.previousQuantity : unavailable, previousObserved ? item.previousRevenue : unavailable]);
      for (const column of [13, 15]) row.getCell(column).numFmt = quantityFormat;
      for (const column of [14, 16]) row.getCell(column).numFmt = moneyFormat;
      row.commit();
      await checkpoint(row.number);
    }
  }
  taxonomy.autoFilter = { from: "A4", to: `P${4 + report.main.sales.dataQuality.taxonomy.length + report.detail.sales.dataQuality.taxonomy.length}` };
  taxonomy.commit();
  const valuation = worksheet(workbook, "Оценка стоимости", [28, 25, 28, 43, 43, 25, 66, 24, 25, 25, 25, 25],
    "Каноническая оценка стоимости по исходным парам — ВСЯ СЕТЬ",
    "Не ограничено city. Цена строго до исключенной границы окна; выбирается существующей иерархией стоимости, не исторической партией. Неизвестная цена/стоимость/ВД — n/a, не ноль. Абсолютное количество сохраняет пробелы при возвратах.");
  valuation.getRow(4).values = ["Период отчета", "Окно", "Граница исключена", "Исходный магазин", "Ключ товара", "Цена, ОЦЕНКА", "Источник цены", "Количество нетто", "Выручка с НДС", "Количество абсолютное", "Оценочная стоимость", "ВД пары, ОЦЕНКА"];
  header(valuation.getRow(4));
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    for (const value of block.sales.dataQuality.valuation) {
      const row = valuation.addRow([blockNames[blockKey], periodNames[value.period], block.sales.periods[value.period].to, value.sourceStoreKey, value.itemKey,
        value.unitCost ?? unavailable, `${value.source}: ${costNames[value.source] ?? value.source}`, value.quantity, value.revenue,
        value.absoluteQuantity, value.valuedCost ?? unavailable, value.valuedCost !== null ? value.revenue - value.valuedCost : unavailable]);
      for (const column of [6, 9, 11, 12]) row.getCell(column).numFmt = moneyFormat;
      for (const column of [8, 10]) row.getCell(column).numFmt = quantityFormat;
      row.commit();
      await checkpoint(row.number);
    }
  }
  valuation.autoFilter = { from: "A4", to: `L${4 + report.main.sales.dataQuality.valuation.length + report.detail.sales.dataQuality.valuation.length}` };
  valuation.commit();
  const attribution = worksheet(workbook, "Атрибуция поставщиков", [28, 25, 28, 28, 43, 43, 29, 43, 24, 25, 25, 25, 40, 25, 43, 55, 75, 25, 48, 25],
    "Пары магазин × товар и уникальный поставщик — МОДЕЛЬ, ВСЯ СЕТЬ",
    "Не ограничено city. Список кандидатов — поставщики закупок того же окна по ИСХОДНОМУ магазину и товару. Это не подтверждение проданной партии. Все причины остатка сохранены. Основной поставщик текущего каталога не применяется.");
  attribution.getRow(4).values = ["Период отчета", "Окно", "Начало включено", "Конец исключен", "Исходный магазин", "Физический магазин", "Город продажи", "Ключ товара", "Количество нетто", "Выручка с НДС", "Количество абсолютное", "Цена, ОЦЕНКА", "Код источника цены", "Оценочная стоимость", "Отнесенный ключ поставщика", "Отнесенное имя поставщика", "Все ключи кандидатов", "Строки закупки с неизвестным поставщиком", "Причина атрибуции / остатка", "ВД пары, ОЦЕНКА"];
  header(attribution.getRow(4));
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    for (const value of block.attribution) {
      const row = attribution.addRow([blockNames[blockKey], periodNames[value.period], block.sales.periods[value.period].from, block.sales.periods[value.period].to,
        value.sourceStoreKey, value.physicalStoreKey, value.city, value.itemKey, value.quantity, value.revenue, value.absoluteQuantity,
        value.unitCost ?? unavailable, value.costSource, value.valuedCost ?? unavailable, value.supplierKey ?? unavailable, value.supplierName ?? unavailable,
        value.supplierCandidates.join("; "), value.unknownSupplierLines, `${value.reason}: ${reasonNames[value.reason]}`,
        value.valuedCost !== null ? value.revenue - value.valuedCost : unavailable]);
      for (const column of [9, 11]) row.getCell(column).numFmt = quantityFormat;
      for (const column of [10, 12, 14, 20]) row.getCell(column).numFmt = moneyFormat;
      row.getCell(18).numFmt = integerFormat;
      row.commit();
      await checkpoint(row.number);
    }
  }
  attribution.autoFilter = { from: "A4", to: `T${4 + report.main.attribution.length + report.detail.attribution.length}` };
  attribution.commit();
}
