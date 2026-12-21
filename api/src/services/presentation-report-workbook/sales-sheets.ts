import type ExcelJS from "exceljs";
import type { Group, Metrics, SalesContext, StreamingWorksheet } from "./shared.js";
import { body, combineMetrics, difference, header, integerFormat, moneyFormat, numeric, percentFormat, quantityFormat, ratio, unavailable, visibleSum, windowLabel, worksheet, zeroMetrics } from "./shared.js";

const salesHeaders = [
  "Подкатегория / корневая группа", "Количество текущее, учетные ед.", "Выручка текущая, KZT с НДС",
  "Δ количества, учетные ед.", "Δ выручки, KZT", "Сопоставимая сеть: количество, Δ %", "Сопоставимая сеть: выручка, Δ %",
  "ВД текущий, ОЦЕНКА KZT", "ВД / выручка, %", "Δ ВД, KZT", "Δ ВД, %", "Сопоставимая сеть: Δ чеков DISTINCT",
  "Количество предыдущее, учетные ед.", "Выручка предыдущая, KZT с НДС", "ВД предыдущий, ОЦЕНКА KZT", "Выручка всей выборки, Δ %",
  "Чеки текущие DISTINCT", "Чеки предыдущие DISTINCT", "Чеки всей выборки, Δ %",
  "Сеть: количество текущее", "Сеть: количество предыдущее", "Сеть: выручка текущая", "Сеть: выручка предыдущая",
  "Сеть: ВД текущий, ОЦЕНКА", "Сеть: ВД предыдущий, ОЦЕНКА", "Сеть: ВД, Δ %",
  "Сеть: чеки текущие DISTINCT", "Сеть: чеки предыдущие DISTINCT", "Сеть: чеки, Δ %",
  "Известная часть ВД текущего, не полный ВД", "Количество без стоимости, абсолютное", "Доля оцененного абсолютного количества"
];

function salesRow(sheet: StreamingWorksheet, label: string, previous: Metrics | null, current: Metrics | null,
  cohortPrevious: Metrics | null, cohortCurrent: Metrics | null, total = false) {
  const row = sheet.addRow([
    label, current?.quantity ?? unavailable, current?.revenue ?? unavailable, null, null, null, null,
    current?.estimatedGrossIncome ?? unavailable, null, null, null, null,
    previous?.quantity ?? unavailable, previous?.revenue ?? unavailable, previous?.estimatedGrossIncome ?? unavailable, null,
    current?.receiptCount ?? unavailable, previous?.receiptCount ?? unavailable, null,
    cohortCurrent?.quantity ?? unavailable, cohortPrevious?.quantity ?? unavailable,
    cohortCurrent?.revenue ?? unavailable, cohortPrevious?.revenue ?? unavailable,
    cohortCurrent?.estimatedGrossIncome ?? unavailable, cohortPrevious?.estimatedGrossIncome ?? unavailable, null,
    cohortCurrent?.receiptCount ?? unavailable, cohortPrevious?.receiptCount ?? unavailable, null,
    current ? current.valuedRevenue - current.valuedCost : unavailable, current?.unvaluedQuantity ?? unavailable,
    current && current.absoluteQuantity !== 0 ? 1 - current.unvaluedQuantity / current.absoluteQuantity : unavailable
  ]);
  salesFormulas(row);
  body(row, total);
  for (const column of [2, 4, 13, 20, 21, 31]) row.getCell(column).numFmt = quantityFormat;
  for (const column of [3, 5, 8, 10, 14, 15, 22, 23, 24, 25, 30]) row.getCell(column).numFmt = moneyFormat;
  for (const column of [6, 7, 9, 11, 16, 19, 26, 29, 32]) row.getCell(column).numFmt = percentFormat;
  for (const column of [12, 17, 18, 27, 28]) row.getCell(column).numFmt = integerFormat;
  return row;
}

function salesFormulas(row: ExcelJS.Row) {
  for (const [destination, previous, current, relative] of [
    [4, 13, 2, false], [5, 14, 3, false], [6, 21, 20, true], [7, 23, 22, true],
    [10, 15, 8, false], [11, 15, 8, true], [12, 28, 27, false], [16, 14, 3, true],
    [19, 18, 17, true], [26, 25, 24, true], [29, 28, 27, true]
  ] as const) difference(row, destination, previous, current, relative);
  ratio(row, 9, 8, 3);
}

export function addSalesSheet(workbook: ExcelJS.stream.xlsx.WorkbookWriter, name: string, context: SalesContext,
  groups: Group[], caption: string, cityCaption: string, fixedGroups: Group[]) {
  const { sales } = context;
  const sheet = worksheet(workbook, name, [49, ...Array<number>(31).fill(21)], caption,
    `Текущий ${windowLabel(sales.periods.current)}; предыдущий ${windowLabel(sales.periods.previous)}. Города: ${cityCaption}. Количество — смешанные учетные единицы, не штуки. ВД — оценка, не бухгалтерская прибыль.`);
  sheet.mergeCells("A3:AF3");
  sheet.getCell("A3").value = "Итог видимых строк пересчитывает финансовые величины при фильтре; чеки категорий НЕ складываются. Ниже отдельно — фиксированные DISTINCT объединения, не зависящие от фильтра категорий. Сопоставимая сеть определяется независимо для каждого периода отчета.";
  sheet.getCell("A3").alignment = { wrapText: true };
  sheet.getRow(3).height = 44;
  sheet.getRow(4).values = salesHeaders;
  header(sheet.getRow(4));
  const previous: Metrics[] = [];
  const current: Metrics[] = [];
  const cohortPrevious: Metrics[] = [];
  const cohortCurrent: Metrics[] = [];
  for (const group of groups) {
    const p = context.metrics("previous", group);
    const c = context.metrics("current", group);
    const cp = context.metrics("previous", group, true);
    const cc = context.metrics("current", group, true);
    if (p) previous.push(p);
    if (c) current.push(c);
    if (cp) cohortPrevious.push(cp);
    if (cc) cohortCurrent.push(cc);
    salesRow(sheet, group.name, p, c, cp, cc).commit();
  }
  const last = 4 + groups.length;
  sheet.autoFilter = { from: "A4", to: `AF${Math.max(4, last)}` };
  const total = salesRow(sheet, "ИТОГО ВИДИМЫХ СТРОК — без суммы чеков",
    previous.length ? combineMetrics(previous, false) : null, current.length ? combineMetrics(current, false) : null,
    cohortPrevious.length ? combineMetrics(cohortPrevious, false) : null, cohortCurrent.length ? combineMetrics(cohortCurrent, false) : null, true);
  for (const column of [2, 3, 8, 13, 14, 15, 20, 21, 22, 23, 24, 25, 30, 31]) {
    visibleSum(total, column, 5, last, numeric(total.getCell(column)));
  }
  for (const column of [12, 17, 18, 19, 27, 28, 29, 32]) total.getCell(column).value = unavailable;
  salesFormulas(total);
  total.commit();
  sheet.addRow([]).commit();
  for (const group of fixedGroups) {
    salesRow(sheet, `ФИКСИРОВАНО: ${group.name}`, context.metrics("previous", group), context.metrics("current", group),
      context.metrics("previous", group, true), context.metrics("current", group, true), true).commit();
  }
  sheet.commit();
}

export function addShareSheet(workbook: ExcelJS.stream.xlsx.WorkbookWriter, name: string, context: SalesContext, cityCaption: string) {
  const sheet = worksheet(workbook, name, [26, 49, 22, 24, 24, 20, 20, 20, 24, 24, 24, 24],
    `Доли всех корневых групп — ${windowLabel(context.sales.periods.current)}`,
    `Города: ${cityCaption}. Все корни, включая прочие и несопоставленные. Доли числовые, доступны числовые фильтры. Знаменатель фиксирован: все корни соответствующего города; фильтр строк его не меняет. ВД — оценка.`);
  sheet.mergeCells("A3:L3");
  sheet.getCell("A3").value = "Итог видимых долей — сумма долей выбранных строк с фиксированными городскими знаменателями; между городами это не единая доля сети. Неизвестный ВД любой видимой строки делает видимый итог ВД n/a. Чеки категорий не складываются.";
  sheet.getCell("A3").alignment = { wrapText: true };
  sheet.getRow(3).height = 42;
  sheet.getRow(4).values = ["Город", "Корневая группа", "Количество, учетные ед.", "Выручка, KZT с НДС", "ВД, ОЦЕНКА KZT", "Доля количества", "Доля выручки", "Доля ВД", "Известная часть ВД, не полный ВД", "Знаменатель количества города", "Знаменатель выручки города", "Знаменатель ВД города, ОЦЕНКА"];
  header(sheet.getRow(4));
  const cities = [...new Set(context.sales.stores.map((store) => store.city))].sort((a, b) => a.localeCompare(b, "ru"));
  const totals = { quantity: 0, revenue: 0, income: 0 as number | null, knownIncome: 0, quantityShare: 0 as number | null, revenueShare: 0 as number | null, incomeShare: 0 as number | null };
  let rows = 0;
  for (const city of cities) {
    if (context.cities.size && !context.cities.has(city)) continue;
    const cityValues = context.rootGroups.map((group) => context.lookup("current", "city", city, group.kind, group.key) ?? zeroMetrics());
    const cityTotal = context.observed("current") ? context.lookup("current", "city", city, "presentation", "total") ?? zeroMetrics() : null;
    for (const [index, group] of context.rootGroups.entries()) {
      const value = context.observed("current") ? cityValues[index] : null;
      const row = sheet.addRow([city, group.name, value?.quantity ?? unavailable, value?.revenue ?? unavailable,
        value?.estimatedGrossIncome ?? unavailable, null, null, null,
        value ? value.valuedRevenue - value.valuedCost : unavailable,
        cityTotal?.quantity ?? unavailable, cityTotal?.revenue ?? unavailable, cityTotal?.estimatedGrossIncome ?? unavailable]);
      for (const [destination, numerator, denominator] of [[6, 3, 10], [7, 4, 11], [8, 5, 12]] as const) ratio(row, destination, numerator, denominator);
      body(row);
      for (const column of [3, 10]) row.getCell(column).numFmt = quantityFormat;
      for (const column of [4, 5, 9, 11, 12]) row.getCell(column).numFmt = moneyFormat;
      for (const column of [6, 7, 8]) row.getCell(column).numFmt = percentFormat;
      totals.quantity += value?.quantity ?? 0;
      totals.revenue += value?.revenue ?? 0;
      totals.knownIncome += value ? value.valuedRevenue - value.valuedCost : 0;
      if (!value || value.estimatedGrossIncome === null) totals.income = null;
      else if (totals.income !== null) totals.income += value.estimatedGrossIncome;
      for (const [key, column] of [["quantityShare", 6], ["revenueShare", 7], ["incomeShare", 8]] as const) {
        const share = numeric(row.getCell(column));
        if (share === null) totals[key] = null;
        else if (totals[key] !== null) totals[key] += share;
      }
      row.commit();
      rows++;
    }
  }
  const last = 4 + rows;
  sheet.autoFilter = { from: "A4", to: `L${Math.max(4, last)}` };
  const total = sheet.addRow(["ИТОГО ВИДИМЫХ", "Доли = сумма городских долей, НЕ доля сети"]);
  for (const [column, result] of [[3, totals.quantity], [4, totals.revenue], [5, totals.income], [6, totals.quantityShare], [7, totals.revenueShare], [8, totals.incomeShare], [9, totals.knownIncome]] as const) {
    visibleSum(total, column, 5, last, context.observed("current") ? result : null);
    total.getCell(column).numFmt = column >= 6 && column <= 8 ? percentFormat : column === 3 ? quantityFormat : moneyFormat;
  }
  body(total, true);
  total.commit();
  sheet.commit();
}
