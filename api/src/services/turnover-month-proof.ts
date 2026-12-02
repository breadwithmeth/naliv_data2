import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { ReportUnavailableError } from "../lib/http.js";
import { MONTH_DATES, MONTH_FROM, MONTH_TO, MONTH_CUTOFF } from "./turnover-month-domain.js";

type TableProof = { rows: number; nullCounts: Record<string, number>; resourceTotals: Record<string, string> };
export type MonthSourceJob = { jobKey: string; parentTable: string; childTables: string[]; rangeStart: string | null; rangeEndExclusive: string | null; balancePeriod: string | null;
  status: string; scheduledAt?: string; sourceEntity?: string; verifiedAt: string | null; sourceSha256: string | null; evidence: { tables: Record<string, TableProof> } | null };
export type PhysicalMonthSources = { receiptNumeric: boolean; snapshots: { date: string; rows: number }[];
  receipts: { date: string; headers: number; rows: number; nullQuantity: number; nullAmount: number; quantity: string; amount: string }[];
  unresolvedCheques: number; unresolvedShifts: number };
export type CertifiedMonthJobs = { generation: string; jobs: MonthSourceJob[]; receiptAppliedAt: string | null };
const referenceTables = ["catalog_nomenklatura", "catalog_bazovye_edinitsy_izmereniya", "catalog_magaziny", "catalog_vidy_tsen", "catalog_sklady", "catalog_tovarnye_gruppy"];
const historicalTables = ["document_ustanovka_sebestoimosti", "information_register_sebestoimost_nomenklatury_record_type", "document_pereschet_tovarov"];
const receiptTable = "document_postuplenie_tovarov", receiptLines = "document_postuplenie_tovarov_tovary", stockTable = "accumulation_register_tovary_na_skladah_balance";
const SourceDecimal = Prisma.Decimal.clone({ precision: 100 });
function relevant(job: MonthSourceJob) {
  const tables = [job.parentTable, ...job.childTables];
  if (referenceTables.some(t => tables.includes(t))) return true;
  if (historicalTables.some(t => tables.includes(t))) return job.rangeStart === null || job.rangeStart < MONTH_TO;
  if (tables.includes("document_ustanovka_tsen_nomenklatury")) return job.rangeStart === null || job.rangeStart < MONTH_CUTOFF.slice(0, 10);
  if (tables.includes(stockTable)) return !!job.balancePeriod && job.balancePeriod.slice(0, 10) >= MONTH_FROM && job.balancePeriod.slice(0, 10) <= MONTH_TO;
  if (tables.includes("document_otchet_o_roznichnyh_prodazhah"))
    return job.rangeStart !== null && job.rangeEndExclusive !== null && job.rangeStart < "2026-12-02" && job.rangeEndExclusive > MONTH_FROM;
  if (tables.includes(receiptTable) || tables.includes("document_chek_kkm"))
    return job.rangeStart !== null && job.rangeEndExclusive !== null && job.rangeStart < MONTH_TO && job.rangeEndExclusive > MONTH_FROM;
  return false;
}
const timestamp = (value: string | null | undefined) => value ? Date.parse(value) : Number.NEGATIVE_INFINITY;
export function certifyMonthJobs(jobs: MonthSourceJob[], receiptAppliedAt: string | null = null): CertifiedMonthJobs {
  const scopes = new Map<string, MonthSourceJob>();
  for (const job of jobs) if (relevant(job)) {
    const scope = JSON.stringify([job.sourceEntity ?? job.parentTable, job.parentTable,
      ...(referenceTables.includes(job.parentTable) ? ["reference"] : job.balancePeriod ? [job.balancePeriod.replace("T", " ").replace(/\.0+$/, "")] : [job.rangeStart, job.rangeEndExclusive])]);
    const previous = scopes.get(scope);
    if (!previous || timestamp(job.scheduledAt ?? job.verifiedAt) > timestamp(previous.scheduledAt ?? previous.verifiedAt)
      || timestamp(job.scheduledAt ?? job.verifiedAt) === timestamp(previous.scheduledAt ?? previous.verifiedAt) && timestamp(job.verifiedAt) > timestamp(previous.verifiedAt)) scopes.set(scope, job);
  }
  const selected = [...scopes.values()].sort((a, b) => a.jobKey.localeCompare(b.jobKey));
  if (selected.some(j => j.status !== "verified" || !j.verifiedAt || !j.sourceSha256 || !j.evidence || [j.parentTable, ...j.childTables].some(t => !j.evidence!.tables[t])))
    throw new ReportUnavailableError("Ноябрь недоступен: не все относящиеся к расчёту задания справочников, цен, себестоимости и движений проверены.");
  for (const table of [...referenceTables, ...historicalTables, "document_ustanovka_tsen_nomenklatury"])
    if (!selected.some(j => [j.parentTable, ...j.childTables].includes(table))) throw new ReportUnavailableError(`Ноябрь недоступен: отсутствует проверенное покрытие источника ${table}.`);
  const generation = createHash("sha256").update(JSON.stringify({ policy: "november-document-price-events-v2", jobs: selected, receiptAppliedAt })).digest("hex");
  return { generation, jobs: selected, receiptAppliedAt };
}
export function certifyMonthPhysicalSources(proofs: CertifiedMonthJobs, physical: PhysicalMonthSources): string[] {
  if (physical.unresolvedCheques) throw new ReportUnavailableError(`Ноябрь недоступен: для ${physical.unresolvedCheques} чеков не подтверждены ${physical.unresolvedShifts} ссылок на розничные отчёты.`);
  const latest = (jobs: MonthSourceJob[]) => jobs.sort((a, b) => timestamp(b.verifiedAt) - timestamp(a.verifiedAt) || b.jobKey.localeCompare(a.jobKey))[0];
  for (const date of MONTH_DATES) {
    const job = latest(proofs.jobs.filter(j => j.parentTable === stockTable && j.balancePeriod?.replace("T", " ").replace(/\.0+$/, "") === `${date} 00:00:00`));
    const actual = physical.snapshots.find(s => s.date === date);
    if (!job || !actual || actual.rows !== job.evidence!.tables[stockTable]?.rows) throw new ReportUnavailableError(`Не подтверждён полный снимок остатков ${date}; отсутствие строки не считается нулём.`);
  }
  if (!physical.receiptNumeric) throw new ReportUnavailableError("Поступления ноября не подтверждены: необходимы исходные дробные количества и суммы без целочисленного усечения.");
  const scopes = new Map<string, MonthSourceJob>();
  for (const date of MONTH_DATES.slice(0, 30)) {
    const job = latest(proofs.jobs.filter(j => j.parentTable === receiptTable && j.rangeStart !== null && j.rangeEndExclusive !== null && j.rangeStart <= date && j.rangeEndExclusive > date));
    if (!job || job.rangeStart! < MONTH_FROM || job.rangeEndExclusive! > MONTH_TO || !job.evidence?.tables[receiptLines]) throw new ReportUnavailableError(`Поступления ${date} не имеют полной проверенной исходной области.`);
    if (proofs.receiptAppliedAt && (!Number.isFinite(Date.parse(proofs.receiptAppliedAt)) || Date.parse(job.verifiedAt!) <= Date.parse(proofs.receiptAppliedAt)))
      throw new ReportUnavailableError(`Поступления ${date} ещё не перечитаны и не проверены после сохранения дробных исходных значений.`);
    scopes.set(job.jobKey, job);
  }
  for (const job of scopes.values()) {
    const rows = physical.receipts.filter(r => r.date >= job.rangeStart! && r.date < job.rangeEndExclusive!);
    const lines = job.evidence!.tables[receiptLines], headers = job.evidence!.tables[receiptTable];
    let quantity = new SourceDecimal(0), amount = new SourceDecimal(0), rowCount = 0, headerCount = 0, nullQuantity = 0, nullAmount = 0;
    for (const row of rows) { quantity = quantity.add(row.quantity); amount = amount.add(row.amount); rowCount += row.rows; headerCount += row.headers; nullQuantity += row.nullQuantity; nullAmount += row.nullAmount; }
    if (rowCount !== lines.rows || headerCount !== headers.rows || nullQuantity !== lines.nullCounts.kolichestvo || nullAmount !== lines.nullCounts.summa
      || lines.resourceTotals.kolichestvo === undefined || lines.resourceTotals.summa === undefined || !quantity.eq(lines.resourceTotals.kolichestvo) || !amount.eq(lines.resourceTotals.summa))
      throw new ReportUnavailableError(`Поступления ноября не совпадают с проверенным исходным покрытием ${job.rangeStart}–${job.rangeEndExclusive}.`);
  }
  return [...MONTH_DATES];
}
