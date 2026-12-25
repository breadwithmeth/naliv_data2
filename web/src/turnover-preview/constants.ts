import {
  PROFIT_LABEL, PROFIT_NOTE, PURCHASE_LABEL, PURCHASE_QTY_LABEL, RETAIL_LABEL, RETAIL_NOTE, turnoverStandardColumns
} from "../../../api/src/services/turnover-presentation";
import type { PreviewFilters, TotalsView } from "./types";

export const COEFFICIENT_LABELS = { red: "Плохо", orange: "Средне", green: "Хорошо" } as const;
export const METRIC_FORMAT = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
export const PROFIT_FORMAT = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const IDLE_NOT_CALCULATED = "не рассчитан";
export const IDLE_PRIOR_NOTE = "ТБД за прошлый календарный месяц или квартал перед выбранным периодом. «не рассчитан» — данные того периода загружены не полностью или состояние части товаров не подтверждено.";
export const IDLE_PRIOR_WINDOWS = [["month", "за прошлый месяц"], ["quarter", "за прошлый квартал"]] as const;
export const STOCK_FORMAT = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 20 });
export const INDICATORS_LABEL = "Как считаются показатели";
export const IDLE_COST_LABEL = "Сумма остатков товаров без движения, ₸";
export const PARTIAL_COST_NOTE = "Только по известным стоимостям. Пропуски не считаются нулями.";
export const IDLE_STOCK_NOTE = "Есть остаток на конец периода; за период не зарегистрированы продажи, возвраты покупателей и поступления от поставщиков.";
export const IDLE_SHARE_NOTE = "ТБД — товары без движения: количество товаров без движения / (всего SKU / 100). Без движения: остаток на конец периода есть, а продаж, возвратов покупателей и поступлений за период нет.";
export const IDLE_UNCERTIFIED_NOTE = "ТБД не подтверждён: за выбранный период не подтверждена полная загрузка розничных отчётов, чеков или поступлений, поэтому отсутствие движения доказать нельзя. Значение в заголовке категории ориентировочное.";
// Intl formats decimal strings without first casting them to binary floats.
export const formatMetric = METRIC_FORMAT.format as (value: number | string) => string;
export const formatQuantity = STOCK_FORMAT.format as (value: number | string) => string;
export const VIRTUAL_CELL_LIMIT = 20_000;
export const PRODUCT_BLOCK_SIZE = 32;
export const EMPTY_EXPANSION: ReadonlySet<string> = new Set();
/** Follow the quantity sold: together they are everything the profitability is calculated from. */
export const PROFIT_COLUMNS = [
  { kind: "revenue", label: RETAIL_LABEL, title: RETAIL_NOTE },
  { kind: "purchaseQty", label: PURCHASE_QTY_LABEL, title: "Количество по проведённым поступлениям от поставщиков за период" },
  { kind: "purchaseCost", label: PURCHASE_LABEL, title: "Сумма по проведённым поступлениям от поставщиков за период, цена из строки поступления" },
  { kind: "profit", label: PROFIT_LABEL, title: PROFIT_NOTE }
] as const;
export const COST_COLUMNS = [
  { kind: "average", label: "Средний запас, ₸", title: "Средняя стоимость товарного запаса за период" },
  { kind: "sales", label: "Себестоимость продаж, ₸", title: "Стоимость продаж и возвратов, не розничная выручка" },
  { kind: "excess", label: "Излишек запаса, ₸", title: "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0" }
] as const;
export const FIXED_COLUMNS = turnoverStandardColumns([]).length + PROFIT_COLUMNS.length + COST_COLUMNS.length;
export const EMPTY_FILTERS: PreviewFilters = { search: "", unit: "", minimum: "", idle: false };
export const TOTALS_SHOWN: TotalsView = { category: true, store: true, overall: true, units: true, money: true, idle: true };
