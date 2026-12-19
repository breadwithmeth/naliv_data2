import type ExcelJS from "exceljs";
import type { PresentationReport, PresentationReportBlock, PresentationSupplier, SupplierIncomeResidual } from "../presentation-report-types.js";
import type { ComparisonPeriod } from "../year-comparison.js";
import type { BlockKey } from "./shared.js";
import { blockNames, body, difference, header, integerFormat, moneyFormat, nullableSum, numeric, percentFormat, periodNames, quantityFormat, ratio, reasonNames, unavailable, visibleSum, windowLabel, worksheet } from "./shared.js";

export function addSupplierSheet(workbook: ExcelJS.stream.xlsx.WorkbookWriter, name: string, block: PresentationReportBlock, cities: Set<string>, cityCaption: string) {
  const sheet = worksheet(workbook, name, [26, 49, 42, 20, ...Array<number>(25).fill(23)],
    `Все поставщики — ${windowLabel(block.sales.periods.current)} против ${windowLabel(block.sales.periods.previous)}`,
    `Города: ${cityCaption}. Закупки фактические: суммы заголовков поступлений минус возвраты поставщику. Город закупок — приемный магазин/склад; город моделируемого ВД — магазин продажи. ВД — только распределенная часть модели, НЕ весь ВД поставщика.`);
  sheet.mergeCells("A3:AC3");
  sheet.getCell("A3").value = "Фильтруйте город и числовую долю закупок. Доля = нетто закупки поставщика / фиксированные нетто закупки ВСЕХ поставщиков того же города и окна (при возвратах возможны отрицательные доли). Итог ниже — только видимые строки. Неизвестный видимый ВД НЕ становится нулем. Внутренний ИНН только помечен, не исключен.";
  sheet.getCell("A3").alignment = { wrapText: true };
  sheet.getRow(3).height = 48;
  sheet.getRow(4).values = [
    "Город", "Поставщик", "Ключ поставщика", "Внутренний по ИНН: флаг", "Поступления текущие, KZT", "Возвраты текущие, KZT", "Закупки нетто текущие, KZT", "Доля закупок города, %",
    "Закупки нетто предыдущие, KZT", "Δ закупок, KZT", "Δ закупок, %", "Распределенный ВД текущий, ОЦЕНКА", "Распределенный ВД предыдущий, ОЦЕНКА", "Δ распределенного ВД, KZT", "Δ распределенного ВД, %",
    "Сеть: закупки текущие", "Сеть: закупки предыдущие", "Сеть: закупки, Δ %", "Сеть: распределенный ВД текущий", "Сеть: распределенный ВД предыдущий", "Сеть: распределенный ВД, Δ %",
    "Выручка продаж, отнесенная моделью", "Известная часть распределенного ВД, не полный ВД", "Неоцененное абсолютное количество продаж", "Поступлений документов", "Возвратов документов",
    "Фиксированный знаменатель закупок города", "Поступления предыдущие, KZT", "Возвраты предыдущие, KZT"
  ];
  header(sheet.getRow(4));
  const current = new Map<string, PresentationSupplier>();
  const previous = new Map<string, PresentationSupplier>();
  const pairs = new Map<string, PresentationSupplier>();
  const denominators = new Map<string, number | null>();
  for (const supplier of block.suppliers) {
    if (cities.size && !cities.has(supplier.city)) continue;
    const key = JSON.stringify([supplier.city, supplier.supplierKey]);
    (supplier.period === "current" ? current : previous).set(key, supplier);
    pairs.set(key, supplier);
    if (supplier.period === "current") {
      const existing = denominators.get(supplier.city);
      denominators.set(supplier.city, supplier.purchases === null || existing === null ? null : (existing ?? 0) + supplier.purchases);
    }
  }
  const purchaseCurrent = block.purchasingQuality.some((value) => value.period === "current" && value.status !== "empty");
  const purchasePrevious = block.purchasingQuality.some((value) => value.period === "previous" && value.status !== "empty");
  const salesCurrent = block.sales.coverage.some((value) => value.period === "current" && value.status !== "empty");
  const salesPrevious = block.sales.coverage.some((value) => value.period === "previous" && value.status !== "empty");
  const cohort = block.sales.stores.some((store) => block.sales.cohort.selectedStoreKeys.includes(store.key) && (!cities.size || cities.has(store.city)));
  const cache: (number | null)[] = Array<number | null>(30).fill(0);
  let rows = 0;
  for (const [key, supplier] of [...pairs].sort((a, b) => a[1].city.localeCompare(b[1].city, "ru") || a[1].supplierName.localeCompare(b[1].supplierName, "ru") || a[1].supplierKey.localeCompare(b[1].supplierKey))) {
    const c = current.get(key);
    const p = previous.get(key);
    const purchasing = (value: PresentationSupplier | undefined, period: ComparisonPeriod, field: "receiptAmount" | "returnAmount" | "purchases" | "receiptDocuments" | "returnDocuments") =>
      (period === "current" ? purchaseCurrent : purchasePrevious) ? value ? value[field] ?? unavailable : 0 : unavailable;
    const income = (value: PresentationSupplier | undefined, observed: boolean, field: "estimatedGrossIncome" | "salesRevenue" | "knownEstimatedGrossIncome" | "unvaluedQuantity") =>
      observed ? value ? value[field] ?? unavailable : 0 : unavailable;
    const cohortValue = (value: PresentationSupplier | undefined, observed: boolean, field: "cohortPurchases" | "cohortEstimatedGrossIncome") =>
      cohort && observed ? value ? value[field] ?? unavailable : 0 : unavailable;
    const row = sheet.addRow([
      supplier.city, supplier.supplierName, supplier.supplierKey, supplier.internalByTaxId ? "Да — не исключен" : "Нет",
      purchasing(c, "current", "receiptAmount"), purchasing(c, "current", "returnAmount"), purchasing(c, "current", "purchases"), null,
      purchasing(p, "previous", "purchases"), null, null,
      income(c, salesCurrent, "estimatedGrossIncome"), income(p, salesPrevious, "estimatedGrossIncome"), null, null,
      cohortValue(c, purchaseCurrent, "cohortPurchases"), cohortValue(p, purchasePrevious, "cohortPurchases"), null,
      cohortValue(c, salesCurrent, "cohortEstimatedGrossIncome"), cohortValue(p, salesPrevious, "cohortEstimatedGrossIncome"), null,
      income(c, salesCurrent, "salesRevenue"), income(c, salesCurrent, "knownEstimatedGrossIncome"), income(c, salesCurrent, "unvaluedQuantity"),
      purchasing(c, "current", "receiptDocuments"), purchasing(c, "current", "returnDocuments"),
      purchaseCurrent ? denominators.has(supplier.city) ? denominators.get(supplier.city) ?? unavailable : 0 : unavailable,
      purchasing(p, "previous", "receiptAmount"), purchasing(p, "previous", "returnAmount")
    ]);
    // Amounts remain factual snapshot values; ratio/change formulas retain cached results.
    ratio(row, 8, 7, 27);
    for (const [destination, old, next, relative] of [[10, 9, 7, false], [11, 9, 7, true], [14, 13, 12, false], [15, 13, 12, true], [18, 17, 16, true], [21, 20, 19, true]] as const) difference(row, destination, old, next, relative);
    body(row);
    for (let column = 5; column <= 29; column++) {
      row.getCell(column).numFmt = [8, 11, 15, 18, 21].includes(column) ? percentFormat : [25, 26].includes(column) ? integerFormat : column === 24 ? quantityFormat : moneyFormat;
      const value = numeric(row.getCell(column));
      const cached = cache[column];
      if (value === null) cache[column] = null;
      else if (cached !== null) cache[column] = cached + value;
    }
    row.commit();
    rows++;
  }
  const last = 4 + rows;
  sheet.autoFilter = { from: "A4", to: `AC${Math.max(4, last)}` };
  const total = sheet.addRow(["ИТОГО ВИДИМЫХ", "Доля: сумма долей с фиксированными городскими знаменателями, НЕ доля сети"]);
  for (const column of [5, 6, 7, 8, 9, 12, 13, 16, 17, 19, 20, 22, 23, 24, 25, 26, 28, 29]) visibleSum(total, column, 5, last, cache[column]);
  for (const [destination, old, next, relative] of [[10, 9, 7, false], [11, 9, 7, true], [14, 13, 12, false], [15, 13, 12, true], [18, 17, 16, true], [21, 20, 19, true]] as const) difference(total, destination, old, next, relative);
  for (let column = 5; column <= 29; column++) total.getCell(column).numFmt = [8, 11, 15, 18, 21].includes(column) ? percentFormat : [25, 26].includes(column) ? integerFormat : column === 24 ? quantityFormat : moneyFormat;
  body(total, true);
  total.commit();
  sheet.commit();
}

export function addResidualSheet(workbook: ExcelJS.stream.xlsx.WorkbookWriter, report: PresentationReport, cities: Set<string>, cityCaption: string) {
  const sheet = worksheet(workbook, "Нераспределенный доход", [26, 34, 31, 47, 24, 24, 26, 24, 24, 20], "Остаток дохода без поставщика — отдельный компонент модели",
    `Города: ${cityCaption}. Это НЕ закупочный поставщик и НЕ фиктивные закупки. Причина относится к паре исходный магазин × товар в том же окне. Неизвестная стоимость остается n/a; известная часть показана отдельно.`);
  sheet.mergeCells("A3:J3");
  sheet.getCell("A3").value = "Ниже четыре независимых видимых итога: основной/дополнительный × текущий/предыдущий. Пересекающиеся окна НЕ складываются. При наблюдаемых продажах отсутствие остатка означает настоящий ноль; отсутствие истории — n/a.";
  sheet.getCell("A3").alignment = { wrapText: true };
  sheet.getRow(3).height = 42;
  sheet.getRow(4).values = ["Период отчета", "Окно", "Город продажи", "Причина нераспределения", "Нетто выручка с НДС", "ВД, ОЦЕНКА KZT", "Известная часть ВД, не полный ВД", "Абсолютное количество", "Количество без стоимости", "Пар магазин × товар"];
  header(sheet.getRow(4));
  const totals: { blockKey: BlockKey; period: ComparisonPeriod; first: number; last: number; values: SupplierIncomeResidual[] }[] = [];
  let rowNumber = 4;
  for (const blockKey of ["main", "detail"] as const) {
    const block = report[blockKey];
    for (const period of ["current", "previous"] as const) {
      const values = block.residual.filter((value) => value.period === period && (!cities.size || cities.has(value.city)));
      const first = rowNumber + 1;
      for (const value of values) {
        const row = sheet.addRow([blockNames[blockKey], `${periodNames[period]} ${windowLabel(block.sales.periods[period])}`, value.city,
          reasonNames[value.reason], value.salesRevenue, value.estimatedGrossIncome ?? unavailable, value.knownEstimatedGrossIncome,
          value.absoluteQuantity, value.unvaluedQuantity, value.pairCount]);
        body(row);
        for (const column of [5, 6, 7]) row.getCell(column).numFmt = moneyFormat;
        for (const column of [8, 9]) row.getCell(column).numFmt = quantityFormat;
        row.getCell(10).numFmt = integerFormat;
        row.commit();
        rowNumber++;
      }
      totals.push({ blockKey, period, first, last: rowNumber, values });
    }
  }
  sheet.autoFilter = { from: "A4", to: `J${Math.max(4, rowNumber)}` };
  for (const value of totals) {
    const block = report[value.blockKey];
    const observed = block.sales.coverage.some((coverage) => coverage.period === value.period && coverage.status !== "empty");
    const total = sheet.addRow([`ВИДИМЫЙ ИТОГ: ${blockNames[value.blockKey]}`, `${periodNames[value.period]} ${windowLabel(block.sales.periods[value.period])}`]);
    for (const [column, getter] of [
      [5, (item: SupplierIncomeResidual) => item.salesRevenue], [6, (item: SupplierIncomeResidual) => item.estimatedGrossIncome],
      [7, (item: SupplierIncomeResidual) => item.knownEstimatedGrossIncome], [8, (item: SupplierIncomeResidual) => item.absoluteQuantity],
      [9, (item: SupplierIncomeResidual) => item.unvaluedQuantity], [10, (item: SupplierIncomeResidual) => item.pairCount]
    ] as const) {
      if (value.values.length) visibleSum(total, column, value.first, value.last, nullableSum(value.values, getter));
      else total.getCell(column).value = observed ? 0 : unavailable;
      total.getCell(column).numFmt = column === 10 ? integerFormat : column >= 8 ? quantityFormat : moneyFormat;
    }
    body(total, true);
    total.commit();
  }
  sheet.commit();
}
