import type ExcelJS from "exceljs";
import type { PresentationReportBlock } from "../presentation-report-types.js";
import type { ComparisonAggregate, ComparisonPeriod, DateWindow } from "../year-comparison.js";

export const unavailable = "n/a";
export const moneyFormat = '#,##0.00;[Red](#,##0.00);"–"';
export const quantityFormat = '#,##0.###;[Red](#,##0.###);"–"';
export const percentFormat = '0.0%;[Red](0.0%);"–"';
export const integerFormat = '#,##0;[Red](#,##0);"–"';
export const periodNames: Record<ComparisonPeriod, string> = { current: "Текущий", previous: "Предыдущий" };
export const blockNames: Record<BlockKey, string> = { main: "Основной период", detail: "Дополнительный период" };
export const presentationNames: Record<string, string> = {
  total: "Все товары и услуги — DISTINCT объединение",
  packaged: "Фасованные напитки",
  draught: "Разливные напитки",
  unclassified: "Напитки с неопределенным видом",
  other: "Прочие товары / услуги"
};
export const reasonNames: Record<string, string> = {
  unique: "Единственный поставщик закупок того же окна",
  "multiple-suppliers": "Несколько поставщиков",
  "no-purchase": "Нет закупки в этом окне",
  "unknown-supplier": "Неизвестный поставщик закупки"
};
export const costNames: Record<string, string> = {
  "live-store-register": "Регистр стоимости магазина",
  "store-cost-document": "Документ стоимости магазина",
  "global-cost-document": "Документ стоимости по сети",
  "purchase-90d": "Закупочная цена за 90 дней без записанного НДС",
  unavailable: "Цена отсутствует"
};

export type BlockKey = "main" | "detail";
export type StreamingWorksheet = ExcelJS.Worksheet & { commit(): void };
export type Metrics = Pick<ComparisonAggregate,
  "quantity" | "revenue" | "estimatedGrossIncome" | "valuedCost" | "valuedRevenue" |
  "absoluteQuantity" | "unvaluedQuantity" | "receiptCount">;
export type Group = { kind: ComparisonAggregate["groupKind"]; key: string; name: string };
export type SalesContext = {
  block: PresentationReportBlock;
  sales: PresentationReportBlock["sales"];
  cities: Set<string>;
  metrics: (period: ComparisonPeriod, group: Group, cohort?: boolean) => Metrics | null;
  lookup: (period: ComparisonPeriod, scope: ComparisonAggregate["scope"], scopeKey: string,
    kind: ComparisonAggregate["groupKind"], key: string) => ComparisonAggregate | undefined;
  observed: (period: ComparisonPeriod) => boolean;
  rootGroups: Group[];
  categories: (kind: "packaged" | "draught") => Group[];
  cohortStores: PresentationReportBlock["sales"]["stores"];
};
export type FormulaValue = number | null;

export function windowLabel(window: DateWindow) {
  return `[${window.from}, ${window.to})`;
}

export function worksheet(workbook: ExcelJS.stream.xlsx.WorkbookWriter, name: string, widths: number[], title: string, note: string) {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: "frozen", xSplit: 1, ySplit: 4 }],
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    // Do not set outlineProperties: ExcelJS emits outlinePr after pageSetUpPr,
    // which violates the sheetPr child order accepted by native Excel.
    properties: { defaultRowHeight: 21 }
  }) as StreamingWorksheet;
  sheet.columns = widths.map((width) => ({ width }));
  sheet.pageSetup.printTitlesRow = "1:4";
  sheet.headerFooter.oddFooter = "&LНалив — презентационный отчет&C&P / &N&R&D";
  sheet.mergeCells(1, 1, 1, widths.length);
  sheet.getCell("A1").value = title;
  sheet.getCell("A1").font = { name: "Calibri", size: 14, bold: true };
  sheet.getCell("A1").alignment = { vertical: "middle", wrapText: true };
  sheet.getRow(1).height = 38;
  sheet.mergeCells(2, 1, 2, widths.length);
  sheet.getCell("A2").value = note;
  sheet.getCell("A2").alignment = { vertical: "middle", wrapText: true };
  sheet.getRow(2).height = 48;
  return sheet;
}

export function header(row: ExcelJS.Row) {
  row.height = 60;
  row.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF24475B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
}

export function body(row: ExcelJS.Row, total = false) {
  row.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 11, bold: total };
    cell.alignment = { vertical: "middle", wrapText: typeof cell.value === "string" };
    cell.border = { bottom: { style: "hair", color: { argb: "FFD9E2E8" } } };
    if (total) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE3EDF2" } };
  });
}

export function formula(cell: ExcelJS.Cell, expression: string, result: FormulaValue) {
  cell.value = { formula: expression, result: result ?? unavailable };
}

export function numeric(cell: ExcelJS.Cell): FormulaValue {
  const value = typeof cell.value === "number" ? cell.value : cell.result;
  return typeof value === "number" ? value : null;
}

export function difference(row: ExcelJS.Row, destination: number, previous: number, current: number, relative = false) {
  const p = row.getCell(previous);
  const c = row.getCell(current);
  const old = numeric(p);
  const next = numeric(c);
  const result = old !== null && next !== null && (!relative || old !== 0)
    ? relative ? next / old - 1 : next - old : null;
  formula(row.getCell(destination),
    `IF(AND(ISNUMBER(${p.address}),ISNUMBER(${c.address})${relative ? `,${p.address}<>0` : ""}),${c.address}${relative ? "/" : "-"}${p.address}${relative ? "-1" : ""},"n/a")`, result);
}

export function ratio(row: ExcelJS.Row, destination: number, numerator: number, denominator: number) {
  const n = row.getCell(numerator);
  const d = row.getCell(denominator);
  const value = numeric(n);
  const base = numeric(d);
  formula(row.getCell(destination), `IF(AND(ISNUMBER(${n.address}),ISNUMBER(${d.address}),${d.address}<>0),${n.address}/${d.address},"n/a")`,
    value !== null && base !== null && base !== 0 ? value / base : null);
}

export function visibleSum(row: ExcelJS.Row, column: number, first: number, last: number, result: FormulaValue) {
  if (last < first) {
    row.getCell(column).value = unavailable;
    return;
  }
  const letter = row.getCell(column).address.replace(/\d+$/, "");
  const range = `${letter}${first}:${letter}${last}`;
  // COUNTA includes the explicit n/a text; COUNT does not. A visible unknown
  // must invalidate the total, rather than silently contributing zero to SUM.
  formula(row.getCell(column),
    `IF(AND(SUBTOTAL(103,${range})>0,SUBTOTAL(102,${range})=SUBTOTAL(103,${range})),SUBTOTAL(109,${range}),"n/a")`, result);
}

export function nullableSum<T>(values: T[], value: (item: T) => number | null): FormulaValue {
  let sum = 0;
  for (const item of values) {
    const amount = value(item);
    if (amount === null) return null;
    sum += amount;
  }
  return values.length ? sum : null;
}

export function zeroMetrics(): Metrics {
  return { quantity: 0, revenue: 0, estimatedGrossIncome: 0, valuedCost: 0, valuedRevenue: 0,
    absoluteQuantity: 0, unvaluedQuantity: 0, receiptCount: 0 };
}

export function combineMetrics(values: Metrics[], disjointReceipts = true): Metrics {
  const result = zeroMetrics();
  for (const value of values) {
    result.quantity += value.quantity;
    result.revenue += value.revenue;
    result.valuedCost += value.valuedCost;
    result.valuedRevenue += value.valuedRevenue;
    result.absoluteQuantity += value.absoluteQuantity;
    result.unvaluedQuantity += value.unvaluedQuantity;
    if (disjointReceipts) result.receiptCount += value.receiptCount;
    if (result.estimatedGrossIncome !== null) {
      result.estimatedGrossIncome = value.estimatedGrossIncome === null ? null : result.estimatedGrossIncome + value.estimatedGrossIncome;
    }
  }
  if (result.unvaluedQuantity > 0.000000001) result.estimatedGrossIncome = null;
  return result;
}

export function salesContext(block: PresentationReportBlock, cities: Set<string>): SalesContext {
  const sales = block.sales;
  const aggregates = new Map<string, ComparisonAggregate>();
  for (const value of sales.aggregates) {
    aggregates.set(JSON.stringify([value.period, value.scope, value.scopeKey, value.groupKind, value.groupKey]), value);
  }
  const lookup = (period: ComparisonPeriod, scope: ComparisonAggregate["scope"], scopeKey: string, kind: ComparisonAggregate["groupKind"], key: string) =>
    aggregates.get(JSON.stringify([period, scope, scopeKey, kind, key]));
  const selected = new Set(sales.cohort.selectedStoreKeys);
  const stores = sales.stores.filter((store) => (!cities.size || cities.has(store.city)) && selected.has(store.key));
  const observed = (period: ComparisonPeriod) => sales.coverage.some((value) => value.period === period && value.status !== "empty");
  const metrics = (period: ComparisonPeriod, group: Group, cohort = false): Metrics | null => {
    if (!observed(period) || (cohort && !stores.length)) return null;
    if (cohort) {
      // Physical stores are disjoint receipt sets; categories are not.
      return combineMetrics(stores.map((store) => lookup(period, "store", store.key, group.kind, group.key) ?? zeroMetrics()));
    }
    if (!cities.size) return lookup(period, "all", "all", group.kind, group.key) ?? zeroMetrics();
    return combineMetrics([...cities].map((city) => lookup(period, "city", city, group.kind, group.key) ?? zeroMetrics()));
  };
  const roots = new Map<string, string>();
  for (const item of sales.dataQuality.taxonomy) roots.set(item.rootKey, item.rootName);
  for (const value of sales.aggregates) if (value.groupKind === "root" && !roots.has(value.groupKey)) roots.set(value.groupKey, value.groupKey);
  const rootGroups: Group[] = [...roots].map<Group>(([key, name]) => ({ kind: "root", key, name })).sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const categories = (kind: "packaged" | "draught"): Group[] => {
    const names = new Map<string, string>();
    for (const item of sales.dataQuality.taxonomy) {
      if (item.presentationKind === kind && item.presentationCategoryKey) {
        names.set(`${kind}:category:${item.presentationCategoryKey}`, item.presentationCategoryName ?? item.rootName);
      }
    }
    for (const value of sales.aggregates) {
      if (value.groupKind === "presentation" && value.groupKey.startsWith(`${kind}:category:`) && !names.has(value.groupKey)) names.set(value.groupKey, value.groupKey);
    }
    return [...names].map<Group>(([key, name]) => ({ kind: "presentation", key, name })).sort((a, b) => a.name.localeCompare(b.name, "ru"));
  };
  return { block, sales, cities, metrics, lookup, observed, rootGroups, categories, cohortStores: stores };
}
