import { Prisma } from "@prisma/client";
import { z } from "zod";
import { assertReloadReady, evaluateReloadCoverage, getReloadReadiness } from "../reload-readiness.js";
import type { ReloadCoverage, ReloadReadiness } from "../reload-readiness.js";

export const comparisonMembers = [
  "Пивной напиток", "Пиво бут", "Пиво жб", "Пиво розлив", "Разливные напитки", "Энергетический напиток"
] as const;

export type ComparisonPeriod = "current" | "previous";
export type DateWindow = { from: string; to: string };
export const dayMilliseconds = 86_400_000;

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 2) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const dateField = z.string().refine(validDate, "Ожидается существующая дата YYYY-MM-DD (год от 0002)");
export const yearComparisonQuerySchema = z.object({
  from: dateField,
  to: dateField,
  cohort: z.enum(["observed", "custom"]).default("observed"),
  comparableStore: z.union([z.string(), z.array(z.string())]).optional()
    .transform((value) => [...new Set(typeof value === "string" ? [value] : value ?? [])].sort())
}).superRefine((value, context) => {
  const days = (Date.parse(value.to) - Date.parse(value.from)) / dayMilliseconds;
  if (!(days > 0 && days <= 366)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "Период [from,to) должен содержать от 1 до 366 дней" });
  }
  if (value.cohort === "observed" && value.comparableStore.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparableStore"], message: "Ручной список магазинов требует cohort=custom" });
  }
});
export type YearComparisonParams = z.infer<typeof yearComparisonQuerySchema>;

export function previousCalendarYear(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  date.setUTCMonth(month + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export type ComparisonStore = {
  key: string; name: string; city: string; sourceStoreKeys: string[]; comparableByActivity: boolean;
};
export type ComparisonCoverage = {
  period: ComparisonPeriod; coveredDays: number; expectedDays: number; receiptCount: number;
  status: "observed" | "partial" | "empty"; dateFrom: string | null; dateTo: string | null;
  missingDays: string[];
  reloadCoverage: ReloadCoverage;
};
export type ComparisonAggregate = {
  period: ComparisonPeriod; scope: "store" | "city" | "all" | "cohort"; scopeKey: string;
  groupKind: "comparison" | "root" | "within" | "presentation"; groupKey: string;
  quantity: number; revenue: number; estimatedCost: number | null; estimatedGrossIncome: number | null;
  valuedCost: number; valuedRevenue: number; unvaluedRevenue: number;
  absoluteQuantity: number; unvaluedQuantity: number; lineCount: number; receiptCount: number;
  avgQuantityPerReceipt: number | null; avgAmountPerReceipt: number | null;
};
export type PeriodQuality = {
  period: ComparisonPeriod; headerRevenue: number | null; lineRevenue: number | null;
  difference: number | null; headerCount: number; positiveSaleReceiptCount: number;
  returnReceiptCount: number; receiptsWithoutLines: number; lineCount: number;
  absoluteQuantity: number; unvaluedQuantity: number; valuedCost: number | null;
  unvaluedRevenue: number | null; estimatedGrossIncome: number | null;
};
export type TaxonomyAudit = {
  itemKey: string; name: string; rootKey: string; rootName: string; member: string | null;
  issue: string | null; path: string[]; currentQuantity: number; currentRevenue: number;
  previousQuantity: number; previousRevenue: number;
  presentationKind?: "packaged" | "draught" | "unclassified" | "other";
  presentationCategoryKey?: string;
  presentationCategoryName?: string;
  presentationReason?: string;
};
export type YearComparisonReport = {
  periods: { current: DateWindow; previous: DateWindow };
  stores: ComparisonStore[];
  coverage: ComparisonCoverage[];
  cohort: { mode: "observed" | "custom"; selectedStoreKeys: string[] };
  aggregates: ComparisonAggregate[];
  dataQuality: {
    periods: PeriodQuality[];
    global: { dateFrom: string | null; dateTo: string | null; coveredDays: number };
    sourceStores: { key: string; name: string; physicalKey: string; city: string }[];
    taxonomy: TaxonomyAudit[];
    valuation: {
      period: ComparisonPeriod; sourceStoreKey: string; itemKey: string; unitCost: number | null;
      source: string; quantity: number; revenue: number; absoluteQuantity: number; valuedCost: number | null;
      unvaluedRevenue?: number;
    }[];
  };
  generatedAt: string;
  methodology: string[];
};
export type YearComparisonOptions = {
  presentationGroups?: boolean;
  client?: Prisma.TransactionClient;
  reloadReader?: {
    evaluateReloadCoverage: typeof evaluateReloadCoverage;
    assertReloadReady: typeof assertReloadReady;
    getReloadReadiness: () => Promise<ReloadReadiness>;
  };
};
export type YearComparisonPayload = Omit<YearComparisonReport, "periods" | "cohort" | "methodology" | "coverage"> & {
  coverage: Array<Omit<ComparisonCoverage, "reloadCoverage">>;
};
export const reloadReader = { assertReloadReady, evaluateReloadCoverage, getReloadReadiness };

export const comparisonMethodology = [
  "Даты запроса: [from,to), правая граница исключена. Это сохранённый календарь 1С (timestamp без часового пояса; синхронизация Asia/Qyzylorda), без переноса чеков в UTC. Интерфейс включает обе выбранные даты и передаёт to как следующий день. Предыдущее окно получается независимым сдвигом обеих API-границ на год назад; граница 29 февраля становится 28 февраля. Поэтому длины окон могут отличаться: выбор только 28.02.2024 даёт предыдущее [28.02.2023,28.02.2023), без дней; только 29.02.2024 сопоставляется с 28.02.2023. UTC используется для календарной арифметики и времени создания файла.",
  "Источник количества и выручки — строки проведенных, неудаленных Чеков ККМ с ненулевой суммой документа; не отчеты о розничных продажах. Возвраты уменьшают количество, выручку и оценочную стоимость; знак возврата нормализуется один раз.",
  "Количество сохраняет исходные единицы 1С, включая услуги. Смешанные количества не являются нормализованными физическими штуками или литрами; пересчет единиц не выполняется.",
  "Выручка содержит НДС, записанный в розничных суммах 1С. НДС из чеков отдельно не выделен. Эти суммы нельзя интерпретировать как выручку без НДС.",
  "ВД — оценочный валовой доход, не исторический COGS, прибыль или P&L. Каждое окно оценивается отдельно на его исключенную конечную границу. Иерархия цены: последний активный регистр магазина; последний документ стоимости магазина; последний общий документ стоимости; взвешенная закупочная цена за 90 дней (сумма минус НДС). Все источники строго до границы окна.",
  "Равные моменты и номера записей разрешаются детерминированно: для документов — по ключу документа, затем цене; для регистра — по цене. Порядок чтения строк или выбор индекса не меняет оценку.",
  "При неизвестной стоимости материального количества ВД всего агрегата недоступен; известная часть стоимости и покрытие показаны отдельно. Отсутствующие данные — n/a, не реальный ноль; нулевой знаменатель — n/a, не выдуманный рост.",
  "Используется текущая иерархия catalog_nomenklatura, а не историческая классификация. Дубли ссылок каталогов устранены. Ближайшая подходящая папка определяет член группы; корневая папка определяет общую долю. Циклы, отсутствующие предки и глубина свыше 64 отмечены как несопоставленные.",
  "Объединенная категория содержит шесть листовых категорий сравнения. Мульти пак исключен из нее, как в исходной книге, но включен в доли внутри группы. Прочие позиции корней группы и несопоставленные товары доступны в аудите/долях, не отбрасываются.",
  "Физическая точка — часть адреса от г., с нормализацией регистра и пробелов, без нечеткого объединения адресов. При отсутствии распознаваемого адреса используется исходный ключ. Стоимость рассчитывается по исходному ключу магазина до объединения юридических лиц.",
  "Автоматическая сопоставимая сеть — точки с положительными продажными чеками в обоих окнах по всем товарам. Это признак активности, не доказательство даты открытия. Ручная сеть — явно выбранные ключи; разрешен пустой список. Разрешенный состав зафиксирован на листе Магазины.",
  "Чеки — DISTINCT положительные продажные документы, без возвратов. Объединенные категории/итоги считают уникальные чеки напрямую, а не складывают чеки категорий. Средние = нетто количество или сумма / положительные продажные чеки; городские и сетевые средние пересчитаны, не суммируются.",
  "Покрытие наблюдения — дни с подходящими чеками, а не доказательство полноты загрузки. Отдельная сертификация reloadCoverage читается из журнала перезагрузки Чеков ККМ независимо для каждого окна: verified — все дни проверены, partial — проверена только часть, unavailable — окно недоступно для подтверждения. verifiedThrough — исключенная граница проверенного покрытия; before_horizon — история до горизонта, reloading — незавершенная загрузка, open_period — текущие/будущие незакрытые дни. Наличие чеков не повышает сертификацию. Финансовые итоги и оценка unavailable-окна недоступны (n/a), даже если часть чеков наблюдается; исходные календарные границы не обрезаются. Открытые дни могут содержать наблюдаемые суммы, но не считаются полностью проверенными. Пропущенные дни, глобальная история, сверка заголовков со строками и стоимость показаны в Качество данных. Все финансовые агрегаты и метаданные наблюдения прочитаны одним SQL-снимком; сертификация журнала показана отдельно."
];
