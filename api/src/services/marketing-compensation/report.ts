import { ReportUnavailableError } from "../../lib/http.js";
import type { CompensationActivity, MarketingCompensationReport } from "../marketing-compensation-types.js";
import { getHistoryReadiness, historyFor, readHistoryReadiness, sourceTables } from "../legacy-history.js";
import { projectCompensationReport } from "../marketing-compensation-presentation.js";
import { parseCompensationTitlePercentage } from "../marketing-compensation-percentage.js";
import { loadReceiptPrices, type ReceiptPriceSnapshot } from "../marketing-compensation-purchase-price.js";
import { getCertifiedRetailCoverage, RETAIL_REPORT_TABLES } from "../retail-report-coverage.js";
import type { Json, Params, Readiness } from "./common.js";
import { hasPercent, bonusMechanic, names, table, compensationQuerySchema, ref, text, issue, iso, boundary, parseCompensationPercentage, titlePercentageMessages, totals, financialRows, addIssue, availableSources, activityOptions } from "./common.js";
import type { Window, Schedule, Candidate, DiagnosticWindow, BatchContext } from "./loaders.js";
import { loadCompositions, prefetchMemberPage, queueCandidates, unassignedActivities, reportDays } from "./loaders.js";
import { appendBatch } from "./batch.js";

const MEMBER_PAGES_AHEAD = 4;

function refuseUncertifiedWorkbook(): never {
  throw new ReportUnavailableError("Не удалось подтвердить данные за расчётный период. Обновите отчёт перед выгрузкой Excel.");
}

/** Segments come from the materialized 1C membership register, not guessed XML conditions. */
export async function getMarketingCompensationReport(
  input: Params & { acceptedPeriod?: Window },
  reloadReader: () => Promise<Readiness> = getHistoryReadiness,
  receiptPrices?: ReceiptPriceSnapshot
): Promise<MarketingCompensationReport> {
  const params = compensationQuerySchema.parse(input);
  const purchaseTitle = params.calculationMode === "purchase-title";
  const readiness = await reloadReader();
  const accepted = input.acceptedPeriod;
  const scope = accepted ? { from: new Date(accepted.from), to: new Date(accepted.to) } : params;
  const certified = getCertifiedRetailCoverage(readiness, scope);
  if (accepted && certified.status !== "verified") refuseUncertifiedWorkbook();
  const available = certified.status === "unavailable" ? new Set<string>() : await availableSources(purchaseTitle);
  let coverage: MarketingCompensationReport["coverage"] = certified;
  if (!Object.values(RETAIL_REPORT_TABLES).every(name => available.has(name))) {
    if (accepted) refuseUncertifiedWorkbook();
    coverage = { ...certified, status: "unavailable", from: null, toExclusive: null };
  } else if (accepted && certified.status === "verified") {
    const requestedFrom = iso(params.from), requestedToExclusive = iso(params.to);
    coverage = { ...certified, requestedFrom, requestedToExclusive,
      status: requestedFrom === accepted.from && requestedToExclusive === accepted.to ? "verified" : "partial" };
  }
  const report: MarketingCompensationReport = {
    from: coverage.from ?? coverage.requestedFrom, to: coverage.toExclusive ?? coverage.requestedToExclusive,
    coverage, activityKey: params.activityKey ?? null, includeIncomplete: params.includeIncomplete,
    calculationMode: params.calculationMode,
    activities: [], totals: { compensation: null, knownCompensation: null, incompleteRows: 0 }, issues: []
  };
  if (coverage.status === "unavailable") {
    report.issues.push(issue("retail_coverage_unavailable", "В запрошенном периоде нет подтверждённых закрытых дней розничных продаж и возвратов."));
    return projectCompensationReport(report);
  }
  const history = historyFor(readiness, report.from);
  if (history) coverage = report.coverage = { ...coverage, legacyBefore: history.liveFrom };
  const source = sourceTables(history);
  const effective = accepted ? scope : { from: new Date(coverage.from), to: new Date(coverage.toExclusive) };
  const finish = async () => {
    if (readiness.binding !== undefined) {
      // Bypass the short-lived metadata cache: a reload during the last batch must invalidate the result.
      const latest = await (reloadReader === getHistoryReadiness ? readHistoryReadiness() : reloadReader());
      if (latest.binding !== readiness.binding) throw Object.assign(new Error("Данные изменились во время расчёта. Обновите отчёт."), { statusCode: 503 });
    }
    return projectCompensationReport(report);
  };
  const required = [names.activities, names.rules, names.activityStores, names.discounts, names.segments, names.membership, names.stores];
  // An unavailable optional refresh does not invalidate the retained current membership snapshot.
  const retainedMembership = readiness.coverageSources.some(({ source }) =>
    source.kind === "membership" && !source.required && source.tables.includes(names.membership));
  const missing = required.filter(name => !available.has(name) || readiness.sources?.some(source =>
    source.table === name && source.status !== "verified" && source.status !== "empty"
    && !(name === names.membership && source.status === "unavailable" && retainedMembership)));
  if (accepted && missing.length) refuseUncertifiedWorkbook();
  for (const name of missing) {
    report.issues.push(issue("missing_source", `Источник 1С не загружен или не подтверждён: ${name}.`));
  }
  const options = await activityOptions(effective, available, params.activityKey);
  if (params.activityKey && !options.length) report.issues.push(issue("activity_not_found", "Активность не найдена в расчётном периоде."));
  if (missing.length) {
    report.activities = options.map(a => ({ ...a, from: report.from, to: report.to, branches: [], totals: totals([], true), issues: [issue("missing_source", "Расчёт недоступен: состав активности или сегмента не загружен.")] }));
    report.totals = totals([], true);
    return finish();
  }
  if (!options.length) {
    report.totals = totals([], report.issues.length > 0);
    return finish();
  }
  const orphanWindows: DiagnosticWindow[] = [];
  // Keep activity resolution separate, but share the expensive history scan across small scopes.
  // Pending candidates retain their output branch, not the activity's composition or membership pages.
  const batch: Candidate[] = [];
  let batchContext: BatchContext | undefined;
  const flush = async () => {
    batchContext ??= {
      readiness, purchaseTitle, available, source,
      daysByBranch: await reportDays(report, source)
    };
    if (purchaseTitle && !batchContext.receiptPrices && batch.some(c => !c.salesOnly)) {
      batchContext.receiptPrices = receiptPrices ?? await loadReceiptPrices(readiness.binding);
    }
    await appendBatch(batch, batchContext);
    batch.length = 0;
  };
  const queued: Array<{ schedules: Map<string, Schedule[]>; activity: CompensationActivity; storeByKey: Map<string | null, Json> }> = [];
  const compositions = await loadCompositions(options.map(option => option.key));
  for (const option of options) {
    const { activity: raw, rules: activityRules, activityStores, storeByKey, discountByKey, segmentByKey, membershipStats } = compositions.get(option.key)!;
    const allStoreKeys = [...storeByKey.keys()].filter((k): k is string => k !== null);
    const start = boundary(option.startsOn);
    const end = boundary(option.endsOn, true);
    const from = Math.max(effective.from.getTime(), start ?? effective.from.getTime());
    const to = Math.min(effective.to.getTime(), end ?? effective.to.getTime());
    const activity: CompensationActivity = { ...option, from: iso(new Date(from)), to: iso(new Date(to)), branches: [], totals: totals([]), issues: [] };
    report.activities.push(activity);
    if (start === null || end === null) activity.issues.push(issue("missing_activity_dates", "Не определён период действия активности."));
    if (from >= to) continue;
    const rawTitle = text(raw.naimenovanie_aktsii);
    if (!hasPercent.test(rawTitle ?? "")) {
      let hasPercentRule = false;
      let hasBonusRule = false;
      let hasOtherRule = false;
      for (const rule of activityRules) {
        if (Math.max(from, boundary(rule.data_nachala) ?? from) >= Math.min(to, boundary(rule.data_okonchaniya, true) ?? to)) continue;
        const discount = discountByKey.get(ref(rule.skidka_natsenka_key));
        if (discount?.deletion_mark === true) continue;
        const description = text(discount?.description) ?? "";
        if (hasPercent.test(description)) {
          hasPercentRule = true;
          break;
        }
        if (bonusMechanic.test(description)) hasBonusRule = true;
        else hasOtherRule = true;
      }
      if (!hasPercentRule && (bonusMechanic.test(rawTitle ?? "") || (hasBonusRule && !hasOtherRule))) activity.salesOnly = true;
    }
    const titlePercentage = purchaseTitle && !activity.salesOnly ? parseCompensationTitlePercentage(rawTitle) : null;
    if (titlePercentage?.issue) activity.issues.push(issue(titlePercentage.issue, titlePercentageMessages[titlePercentage.issue]));
    const listedStores = [...new Set(activityStores.map(r => ref(r.magazin_key)).filter((k): k is string => k !== null))];
    if (!activityRules.length) activity.issues.push(issue("missing_rule", "У активности нет правил скидки."));
    const schedules = new Map<string, Schedule[]>();
    for (const rule of activityRules) {
      const windowFrom = Math.max(from, boundary(rule.data_nachala) ?? from);
      const windowTo = Math.min(to, boundary(rule.data_okonchaniya, true) ?? to);
      if (windowFrom >= windowTo) continue;
      const discount = discountByKey.get(ref(rule.skidka_natsenka_key));
      if (!discount || discount.deletion_mark === true) { activity.issues.push(issue("missing_rule", "Не найдено действующее правило скидки.")); continue; }
      const ruleRate = activity.salesOnly ? null : parseCompensationPercentage(discount.description);
      const rate = titlePercentage ? titlePercentage.rate : ruleRate;
      if (!activity.salesOnly && !purchaseTitle && rate === null) activity.issues.push(issue("missing_percentage", "В начале названия правила 1С нет корректного процента компенсации."));
      const segmentKey = ref(discount.segment_nomenklatury_predostavleniya_key);
      const segment = segmentByKey.get(segmentKey);
      if (!segment || segment.deletion_mark === true) { activity.issues.push(issue("missing_segment", "Не найден сегмент номенклатуры правила скидки.")); continue; }
      if (!segmentKey || !membershipStats.has(segmentKey)) { activity.issues.push(issue("empty_segment", `В сегменте «${text(segment.description) ?? segmentKey}» нет загруженной номенклатуры.`)); continue; }
      const explicitStore = ref(rule.magazin_key);
      const branchKeys = explicitStore ? [explicitStore] : raw.dlya_vseh_magazinov === true
        ? allStoreKeys : listedStores;
      if (!branchKeys.length) activity.issues.push(issue("missing_branch", "Не определён филиал активности."));
      const fromDay = iso(new Date(windowFrom)), toDay = iso(new Date(windowTo));
      const discountPct = rate?.toString() ?? null;
      if (membershipStats.get(segmentKey)) addIssue(activity.issues, "missing_item", "В составе сегмента отсутствует ссылка на номенклатуру.");
      const schedule = { branchKeys: branchKeys.length ? branchKeys : [null], from: fromDay, to: toDay, discountPct,
        conflict: titlePercentage?.issue === "conflicting_percentage",
        fallbackRate: purchaseTitle && !activity.salesOnly ? ruleRate?.toString() ?? null : undefined };
      const existing = schedules.get(segmentKey);
      if (existing) existing.push(schedule);
      else schedules.set(segmentKey, [schedule]);
      orphanWindows.push({ activityKey: option.key, segmentKey, from: fromDay, to: toDay, branchKeys });
    }
    queued.push({ schedules, activity, storeByKey });
    activity.issues = [...new Map(activity.issues.map(i => [i.code + i.message, i])).values()];
  }
  // Member pages are read a few activities ahead; candidates are still queued in activity order.
  const ahead = new Map<number, ReturnType<typeof prefetchMemberPage>>();
  const prefetchFrom = (index: number) => {
    for (let next = index; next < Math.min(queued.length, index + MEMBER_PAGES_AHEAD); next++) {
      if (!ahead.has(next)) ahead.set(next, prefetchMemberPage([...queued[next]!.schedules.keys()]));
    }
  };
  for (let index = 0; index < queued.length; index++) {
    prefetchFrom(index);
    const { schedules, activity, storeByKey } = queued[index]!;
    await queueCandidates(schedules, activity, storeByKey, batch, flush, ahead.get(index));
    ahead.delete(index);
  }
  if (batch.length) await flush();
  const unassigned = await unassignedActivities(orphanWindows, report, source);
  for (const activity of report.activities) if (unassigned.has(activity.key)) {
    activity.issues.push(issue("missing_branch", "Есть движения товаров активности с неопределённым филиалом за её расчётный интервал."));
  }
  if (report.activities.some(a => !a.salesOnly && unassigned.has(a.key))) {
    report.issues.push(issue("missing_branch", "Есть движения товаров отчёта с неопределённым филиалом; полный общий итог недоступен."));
  }
  for (const a of report.activities) {
    a.branches.sort((x, y) => x.name.localeCompare(y.name, "ru") || (x.key ?? "").localeCompare(y.key ?? ""));
    for (const b of a.branches) {
      b.rows.sort((x, y) => x.name.localeCompare(y.name, "ru") || x.itemKey.localeCompare(y.itemKey)
        || (x.characteristicKey ?? "").localeCompare(y.characteristicKey ?? "") || x.from.localeCompare(y.from) || x.to.localeCompare(y.to)
        || (x.price === null ? y.price === null ? 0 : 1 : y.price === null ? -1 : x.price - y.price)
        || Number(!!x.retailFallback) - Number(!!y.retailFallback));
      b.totals = totals(a.salesOnly ? [] : b.rows, b.issues.length > 0);
    }
    if (purchaseTitle && a.issues.some(i => i.code === "missing_percentage" || i.code === "conflicting_percentage")
        && a.branches.some(b => b.rows.length > 0) && a.branches.every(b => b.rows.every(r => r.retailFallback))) {
      a.issues = a.issues.filter(i => i.code !== "missing_percentage" && i.code !== "conflicting_percentage");
    }
    const blockingIssue = a.issues.some(i => i.code !== "missing_percentage" && (!purchaseTitle || i.code !== "conflicting_percentage"));
    a.totals = totals(financialRows([a]), blockingIssue || a.branches.some(b => b.totals.compensation === null));
  }
  report.totals = totals(financialRows(report.activities), report.issues.length > 0 || report.activities.some(a => !a.salesOnly && a.totals.compensation === null));
  return finish();
}
