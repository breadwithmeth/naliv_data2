import { salesOnlyLabel } from "../../services/marketing-compensation-presentation.js";
import { canonicalJson, compareSemanticValues, object, array } from "./core.js";
import type { Json } from "./core.js";
import type { ReadinessStatus } from "./readiness-identity.js";

export function compareReadinessWorkbook(actual: Json, expected: Json | null) {
  if (expected === null) return { status: "incomplete" as ReadinessStatus, reason: "No same-parameter JSON/internal report oracle is available", differences: [] as string[], formulaDifferences: [] as string[], cachedResultDifferences: [] as string[] };
  const differences = compareSemanticValues(expected, actual);
  return {
    status: (differences.length ? "failed" : "passed") as ReadinessStatus,
    reason: differences.length ? "Workbook differs from the same-parameter report oracle" : null,
    differences, formulaDifferences: differences.filter((path) => path.endsWith(".formula")),
    cachedResultDifferences: differences.filter((path) => path.endsWith(".result"))
  };
}

/** Independent field projections catch shared-writer mistakes as well as wrong HTTP inputs.
 * Full workbook semantics additionally cover text, diagnostics, formulas and all other sheets. */
export function compareReadinessFields(path: string, workbook: Json, input: Json): string[] {
  const sheets = array(workbook).map(object), report = object(input);
  const cell = (row: Record<string, Json>, column: number): Json => object(array(row.cells).find((value) => object(value).column === column) ?? null).value ?? null;
  const rowsFor = (name: string, firstRow: number, columns: number[]) => sheets.filter((sheet) => sheet.name === name)
    .flatMap((sheet) => array(sheet.rows).map(object).filter((row) => Number(row.number) >= firstRow))
    .map((row) => columns.map((column) => cell(row, column)));
  if (path.startsWith("/api/marketing/compensations.xlsx")) {
    const items: Json[][] = [], sales: Json[][] = [];
    for (const activity of array(report.activities).map(object)) for (const branch of array(activity.branches).map(object)) {
      for (const row of array(branch.rows).map(object)) {
        const identity: Json[] = [branch.name ?? null, row.barcode ?? null, row.name === row.itemKey ? "Товар не определён" : row.name];
        if (activity.salesOnly === true) {
          const movement = object(row.sales ?? null);
          sales.push([...identity, movement.sold ?? null, movement.returned ?? null, row.quantity ?? null, movement.netAmount ?? null]);
        } else items.push([
          ...identity, row.price ?? null, typeof row.discountPct === "number" ? row.discountPct / 100 : null,
          row.unitCompensation ?? null, row.quantity ?? null, row.compensation ?? null
        ]);
      }
    }
    // Columns: 1 shop, 4 barcode, 5 product, then figures. Headings, totals and notes have no figure in every column.
    const itemRows = (name: string, figures: number[]) => sheets.filter((sheet) => sheet.name === name)
      .flatMap((sheet) => array(sheet.rows).map(object))
      .filter((row) => figures.every((column) => typeof cell(row, column) === "number" || cell(row, column) === "Нет данных"))
      .map((row) => [1, 4, 5, ...figures].map((column) => {
        const value = cell(row, column);
        return figures.includes(column) && value === "Нет данных" ? null : value;
      }));
    // The sheets are ordered by shop and activity name, the report by key: compare as multisets.
    const sorted = (rows: Json[][]) => rows.map(canonicalJson).sort();
    return [
      ...compareSemanticValues(sorted(items), sorted(itemRows("Компенсации", [6, 7, 8, 9, 10])), "$.compensation.items"),
      ...compareSemanticValues(sorted(sales), sorted(itemRows(salesOnlyLabel, [6, 7, 8, 9])), "$.compensation.sales")
    ];
  }
  if (path.startsWith("/api/reports/turnover.xlsx")) {
    const fields: Record<string, string> = {
      "Магазин": "storeName", "Склад": "warehouseName", "Категория": "categoryName", "Бренд": "brandName",
      "SKU (ключ 1С)": "sku", "Артикул": "article", "Наименование": "name", "Единица учёта 1С": "unit",
      "Начальный остаток": "openingQty", "Конечный остаток": "closingQty", "Средний остаток": "averageQty",
      "Нетто продажи за период": "periodSales.quantity", "Среднедневные продажи периода": "periodSales.averageDailyQty",
      "Оборачиваемость, раз": "turnoverQty", "Оборачиваемость, дни": "turnoverQtyDays",
      "Стоимость начального остатка, ₸": "openingCost", "Стоимость конечного остатка, ₸": "closingCost", "Средняя стоимость запаса, ₸": "averageCost",
      "Нетто продажи по себестоимости, ₸": "periodSales.cost", "Среднедневная себестоимость продаж периода, ₸": "periodSales.averageDailyCost",
      "Оборачиваемость по себестоимости, раз": "turnoverCost", "Оборачиваемость по себестоимости, дни": "turnoverCostDays",
      "Розничная выручка, ₸ · не числитель оборачиваемости": "periodSales.revenue",
      "Нетто количество периода сравнения": "comparisonSales.quantity", "Себестоимость продаж периода сравнения, ₸": "comparisonSales.cost",
      "Последняя продажа в магазине": "lastSaleDate", "Дни без наличия (наблюдаемые)": "outOfStockDays",
      "Излишек, единица строки": "excessQty", "Дефицит, единица строки": "deficitQty",
      "Открытые заказы за вычетом поступлений": "openOrderQty", "Ближайшая ожидаемая поставка": "nextDeliveryDate",
      "Рекомендовано к заказу, единица строки": "recommendedOrderQty", "Наблюдаемые дни остатков": "observedDays", "Ожидаемые дни остатков": "expectedDays",
      "Стоимость без движения ≥30 дней, ₸": "stagnantCost.d30", "Стоимость без движения ≥60 дней, ₸": "stagnantCost.d60", "Стоимость без движения ≥90 дней, ₸": "stagnantCost.d90"
    };
    const main = sheets.find((sheet) => sheet.name === "Оборачиваемость");
    if (!main) return ["$.turnover.mainSheet"];
    const rows = array(main.rows).map(object), heading = rows.find((row) => row.number === 4);
    const columns = heading ? array(heading.cells).map(object).filter((value) => typeof value.value === "string" && fields[value.value]) : [];
    if (!columns.length) return ["$.turnover.fields"];
    const expected = array(report.rows).map(object).map((row) => columns.map((column) => {
      let value: Json = row;
      for (const part of fields[String(column.value)].split(".")) value = object(value)[part] ?? null;
      return typeof value === "string" ? value.slice(0, 32_767) : value ?? "n/a";
    }));
    const actual = sheets.filter((sheet) => typeof sheet.name === "string" && /^Оборачиваемость(?: \d+)?$/.test(sheet.name))
      .flatMap((sheet) => array(sheet.rows).map(object).filter((row) => Number(row.number) >= 5))
      .map((row) => columns.map((column) => cell(row, Number(column.column))));
    return compareSemanticValues(expected, actual, "$.turnover.rows");
  }
  if (path.startsWith("/api/reports/year-comparison.xlsx") || path.startsWith("/api/reports/presentation.xlsx")) {
    const presentation = path.startsWith("/api/reports/presentation.xlsx"), expected: Json[][] = [];
    const blocks: Array<[string | null, Record<string, Json>]> = presentation
      ? [["Основной период", object(object(report.main ?? null).sales ?? null)], ["Дополнительный период", object(object(report.detail ?? null).sales ?? null)]]
      : [[null, report]];
    for (const [label, sales] of blocks) for (const row of array(object(sales.dataQuality ?? null).valuation).map(object)) {
      const period = String(row.period), to = object(object(sales.periods ?? null)[period] ?? null).to ?? null;
      const identity: Json[] = presentation ? [label, period === "current" ? "Текущий" : "Предыдущий", to] : [period, to];
      expected.push([...identity, row.sourceStoreKey, row.itemKey, row.unitCost ?? "n/a", row.quantity, row.revenue, row.absoluteQuantity, row.valuedCost ?? "n/a"]);
    }
    const actual = rowsFor("Оценка стоимости", presentation ? 5 : 3, presentation ? [1, 2, 3, 4, 5, 6, 8, 9, 10, 11] : [1, 2, 3, 4, 5, 7, 8, 9, 10]);
    return compareSemanticValues(expected, actual, "$.valuation.rows");
  }
  return ["$.oracle.unsupportedExport"];
}
