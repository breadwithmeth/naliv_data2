import { z } from "zod";
import type { TurnoverNorms } from "../turnover-types.js";

export const DAY = 86_400_000;
export const DEFAULT_NORMS: TurnoverNorms = {
  minDays: 3, staleDays: 30, criticalStaleDays: 60, excessDays: 45, stopDays: 60,
  changePct: 20, targetDays: 30, highStockCost: null, leadTimeDays: null
};
export const daysField = z.number().finite().min(0).max(3650);
export const normShape = {
  minDays: daysField, staleDays: daysField, criticalStaleDays: daysField,
  excessDays: daysField, stopDays: daysField, changePct: z.number().finite().min(0).max(1000),
  targetDays: daysField.positive(), highStockCost: z.number().finite().min(0).max(1e15).nullable(),
  leadTimeDays: daysField.nullable()
};
export const normsSchema = z.object(normShape).strict();
export const policySchema = z.object({
  defaults: normsSchema,
  categories: z.record(z.object(normShape).partial().strict())
}).strict().superRefine((policy, context) => {
  if (Object.keys(policy.categories).length > 2000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["categories"], message: "Слишком много нормативов категорий" });
  }
  for (const [key, norms] of [["defaults", policy.defaults], ...Object.entries(policy.categories)] as [string, Partial<TurnoverNorms>][]) {
    if ((norms.staleDays !== undefined && norms.criticalStaleDays !== undefined && norms.staleDays > norms.criticalStaleDays)
      || (norms.excessDays !== undefined && norms.stopDays !== undefined && norms.excessDays > norms.stopDays)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: key === "defaults" ? ["defaults"] : ["categories", key],
        message: "Порог критического отсутствия движения и остановки закупок не может быть ниже обычного порога" });
    }
  }
});
export const jsonPolicySchema = z.string().max(250_000).transform((value, context) => {
  try { return JSON.parse(value) as unknown; }
  catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Нормативы должны быть корректным JSON" });
    return z.NEVER;
  }
}).pipe(policySchema);
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 2) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function dayNumber(value: string) { return Date.parse(`${value}T00:00:00Z`); }
export function shiftDate(value: string, days: number) { return new Date(dayNumber(value) + days * DAY).toISOString().slice(0, 10); }
export function dayCount(from: string, to: string) { return (dayNumber(to) - dayNumber(from)) / DAY; }
export function datesBetween(from: string, to: string) {
  const dates: string[] = [];
  for (let at = dayNumber(from), end = dayNumber(to); at < end; at += DAY) dates.push(new Date(at).toISOString().slice(0, 10));
  return dates;
}
export const dateField = z.string().refine(validDate, "Ожидается существующая дата YYYY-MM-DD (год от 0002)");
export const keyField = z.string().trim().min(1).max(256);
export const turnoverQuerySchema = z.object({
  from: dateField, to: dateField, comparisonFrom: dateField.optional(), comparisonTo: dateField.optional(),
  store: z.union([keyField, z.array(keyField).max(1000)]).optional()
    .transform((value) => [...new Set(typeof value === "string" ? [value] : value ?? [])].sort()),
  storeScope: z.enum(["retail", "all"]).default("retail"),
  excludeZero: z.union([z.boolean(), z.enum(["true", "false"])]).default(false)
    .transform((value) => value === true || value === "true"),
  includeIncomplete: z.union([z.boolean(), z.enum(["true", "false"])]).default(false)
    .transform((value) => value === true || value === "true"),
  category: z.union([keyField, z.array(keyField).max(1000)]).optional()
    .transform((value) => [...new Set(typeof value === "string" ? [value] : value ?? [])].sort()),
  warehouse: keyField.optional(), brand: keyField.optional(), sku: keyField.optional(),
  search: z.string().trim().max(200).optional(), mode: z.enum(["quantity", "money", "both"]).default("both"),
  groupBy: z.enum(["sku", "store", "category", "brand", "day"]).default("sku"),
  horizon: z.coerce.number().pipe(z.union([z.literal(7), z.literal(14), z.literal(30)])).default(14),
  risk: z.enum(["all", "no-sales", "overstock", "deficit", "stagnant"]).default("all"),
  sort: z.enum(["turnover", "stock-cost", "no-movement", "sales-decline", "name"]).default("turnover"),
  profile: z.enum(["summary", "full", "sample"]).default("full"),
  auditGroup: z.string().min(1).max(1000).optional(),
  generation: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  norms: z.union([jsonPolicySchema, policySchema]).optional()
}).superRefine((value, context) => {
  if (value.profile === "sample" && value.groupBy !== "sku") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["groupBy"], message: "Сводный отчёт формируется по товарам (SKU)" });
  }
  if ((value.profile === "sample" || (value.profile === "summary" && value.groupBy === "sku" && value.sort === "name"))
    && dayCount(value.from, value.to) < 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "Сводный отчёт требует период не менее 2 календарных дней" });
  }
  const days = dayCount(value.from, value.to);
  if (!(days >= 1 && days <= 366)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "Период [from,to) должен содержать от 1 до 366 дней" });
  if (Boolean(value.comparisonFrom) !== Boolean(value.comparisonTo)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparisonFrom"], message: "Укажите обе границы периода сравнения" });
  }
  if (value.comparisonFrom && value.comparisonTo) {
    if (dayCount(value.comparisonFrom, value.comparisonTo) !== days) context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparisonTo"], message: "Продолжительность сравниваемых периодов должна совпадать" });
    if (value.from < value.comparisonTo && value.comparisonFrom < value.to) context.addIssue({ code: z.ZodIssueCode.custom, path: ["comparisonFrom"], message: "Периоды сравнения не должны пересекаться" });
  }
}).transform((value) => ({
  ...value,
  sort: value.profile === "sample" ? "name" as const : value.sort,
  norms: value.norms ? {
    defaults: value.norms.defaults,
    categories: Object.fromEntries(Object.entries(value.norms.categories).sort(([a], [b]) => a.localeCompare(b)))
  } : { defaults: { ...DEFAULT_NORMS }, categories: {} }
}));
