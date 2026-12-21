import { jsonValue, compareSemanticValues, workbookSemantics, query, object, array, key } from "./core.js";
import type { Json, RequestCase, Selection } from "./core.js";
import { isoDay } from "./readiness-identity.js";
import type { ReloadPlan, ReadinessResponse, ReadinessHttp, ReadinessRoute, SkippedCase } from "./readiness-identity.js";

export const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** Warm once, then measure three complete bodies, including explicit pending 503s. */
export async function sampleReadiness(http: ReadinessHttp, entry: RequestCase): Promise<ReadinessRoute> {
  const calls: ReadinessResponse[] = [];
  let warmup: ReadinessResponse | null = null;
  try {
    warmup = await http(entry);
    for (let index = 0; index < 3; index++) calls.push(await http(entry));
  } catch {
    return { ...entry, exercised: warmup !== null, status: "failed", httpStatus: calls.at(-1)?.status ?? warmup?.status ?? null, code: null, warmupHttpStatus: warmup?.status ?? null, warmupCode: warmup ? key(object(warmup.value).code) : null, reason: "HTTP request or response decoding failed", value: null, samplesMs: calls.map((call) => call.ms), medianMs: null, uncached: false };
  }
  const first = calls[0], samplesMs = calls.map((call) => call.ms);
  const uncached = warmup.uncached && calls.every((call) => call.uncached);
  const stable = warmup.status === first.status && calls.every((call) => call.status === first.status && !compareSemanticValues(first.value, call.value).length);
  const body = object(first.value), code = key(body.code);
  const pending = first.status === 503 && code === "ANALYTICS_RELOAD_INCOMPLETE";
  return {
    ...entry, exercised: true, status: !uncached || !stable ? "incomplete" : pending ? "incomplete" : first.status === 200 ? "passed" : "failed",
    httpStatus: first.status, code, value: first.value, samplesMs,
    warmupHttpStatus: warmup.status, warmupCode: key(object(warmup.value).code),
    medianMs: [...samplesMs].sort((a, b) => a - b)[1], uncached,
    reason: !uncached ? "Cached response refused; API REPORT_CACHE_TTL_SECONDS must be 0" : !stable ? "Response changed during warmed measurements" : pending ? key(body.error) ?? "Reload certification is pending" : first.status === 200 ? null : `HTTP ${first.status}`
  };
}
/** Real observed fixtures only: no synthetic return or zero-price substitute. */
export function readinessBusinessFixtures(samples: Array<RequestCase & { value: Json }>): SkippedCase[] {
  const reports = samples.filter((sample) => sample.kind === "json" && sample.path.startsWith("/api/marketing/compensations?"))
    .map(({ value }) => {
      const report = object(value);
      const rows = array(report.activities).map(object).filter((activity) => activity.salesOnly !== true)
        .flatMap((activity) => array(activity.branches).map(object))
        .flatMap((branch) => array(branch.rows).map(object));
      return { purchase: report.calculationMode === "purchase-title", rows };
    });
  const compensationRows = reports.flatMap(({ rows }) => rows);
  const skipped: SkippedCase[] = [];
  if (!compensationRows.length) skipped.push({ path: "activity-row-fixture", reason: "No populated compensation activity rows were observed" });
  if (!compensationRows.some((row) => typeof row.quantity === "number" && row.quantity < 0)) skipped.push({ path: "return-fixture", reason: "No negative compensation quantity/return fixture was observed; return semantics remain unexercised" });
  if (!reports.some(({ purchase, rows }) => purchase && rows.some((row) =>
    row.retailFallback !== true && typeof row.price === "number" && row.price > 0
      && typeof row.compensation === "number")))
    skipped.push({ path: "price-fixture", reason: "No calculated row with a confirmed positive purchase price was observed; a retail replacement does not exercise receipt pricing" });
  return skipped;
}

export function pendingReadinessCases(plan: ReloadPlan, readiness: Json): RequestCase[] {
  const state = object(readiness);
  if (state.status === "ready") return [];
  const sources = array(state.sources).map(object), cases: RequestCase[] = [];
  for (const [tablePrefix, path] of [["document_chek_kkm", "/api/reports/year-comparison"], ["document_otchet_o_roznichnyh_prodazhah", "/api/reports/income"]]) {
    const source = sources.find((source) => typeof source.table === "string" && source.table.startsWith(tablePrefix) && source.status !== "verified");
    if (!source) continue;
    const boundary = typeof source.verifiedThrough === "string" && isoDay.safeParse(source.verifiedThrough).success ? source.verifiedThrough : plan.from;
    const from = boundary < plan.from ? plan.from : boundary;
    if (from < plan.toExclusive) cases.push({ path: query(path, { from, to: dayAfter(from) }), kind: "json" });
  }
  return cases;
}

export function requiredReadinessCases(selection: Selection): { cases: RequestCase[]; skipped: SkippedCase[] } {
  const cases: RequestCase[] = [], skipped: SkippedCase[] = [];
  const add = (path: string, kind: RequestCase["kind"] = "json") => cases.push({ path, kind });
  const window = { from: selection.from, to: selection.to };
  for (const path of ["/api/reports/sales", "/api/reports/income", "/api/reports/year-comparison", "/api/inventory", "/api/nomenclature", "/api/marketing", "/api/marketing/compensations/activities", "/api/marketing/compensations", ...["losses", "acquiring", "cash-articles", "supplier-terms", "store-stock", "store-performance", "money-position", "lost-sales", "purchasing", "source-health"].map((suffix) => `/api/management/${suffix}`)]) add(query(path, window));
  add("/api/management/settings");
  add("/api/reports/turnover/options");
  if (selection.activityKey) {
    add(query("/api/marketing/compensations", { ...window, activityKey: selection.activityKey }));
    add(query("/api/marketing/compensations.xlsx", { ...window, activityKey: selection.activityKey }), "xlsx");
  } else {
    for (const path of ["/api/marketing/compensations", "/api/marketing/compensations.xlsx"]) skipped.push({ path, reason: "No populated activity fixture was discovered in the selected window" });
  }
  for (const mode of ["quantity", "money"]) for (const profile of ["summary", "full"]) for (const store of [null, ...(selection.storeKey ? [selection.storeKey] : [])]) {
    const params = { ...window, mode, profile, store, sku: selection.sku };
    add(query("/api/reports/turnover", params));
    const auditGroup = selection.rowKeys[`${mode}|${profile}|${store ?? "all"}`];
    if (selection.sku) add(query("/api/reports/turnover.xlsx", params), "xlsx");
    else skipped.push({ path: query("/api/reports/turnover.xlsx", params), reason: "No populated SKU fixture was discovered" });
    if (selection.sku && auditGroup) add(query("/api/reports/turnover/row", { ...params, auditGroup }));
    else skipped.push({ path: query("/api/reports/turnover/row", params), reason: "No actual returned auditGroup for the selected SKU" });
  }
  if (!selection.storeKey) skipped.push({ path: "/api/reports/turnover", reason: "No real store fixture; one-store preview/row/XLSX variants were not exercised" });
  add(query("/api/reports/year-comparison.xlsx", window), "xlsx");
  add(query("/api/reports/presentation.xlsx", { ...window, monthFrom: window.from, monthTo: window.to }), "xlsx");
  return { cases, skipped };
}

/** Only single-day requests are used, never a speculative annual fixture query. */
export async function discoverReadinessSelection(http: ReadinessHttp, plan: ReloadPlan) {
  const discovery: ReadinessRoute[] = [];
  const read = async (path: string) => {
    const result = await sampleReadiness(http, { path, kind: "json" });
    discovery.push(result);
    return result.status === "passed" ? object(result.value) : {};
  };
  let selection: Selection = { from: plan.from, to: dayAfter(plan.from), sku: null, storeKey: null, activityKey: null, rowKeys: {} };
  let populated = false;
  let firstPopulated: Selection | null = null;
  for (let day = plan.from; day < plan.toExclusive; day = dayAfter(day)) {
    const window = { from: day, to: dayAfter(day) };
    const sales = await read(query("/api/reports/sales", window));
    const summary = object(sales.summary ?? null);
    if (!(Number(summary.orderCount) > 0 || Number(summary.reportCount) > 0)) continue;
    const activities = await read(query("/api/marketing/compensations/activities", window));
    selection = {
      ...window, sku: key(object(array(sales.composition)[0] ?? null).itemKey),
      storeKey: key(array(object(sales.heatmap ?? null).cells).map(object).find((cell) => Number(cell.orderCount) > 0)?.storeKey),
      activityKey: key(object(array(activities.activities)[0] ?? null).key), rowKeys: {}
    };
    populated = true;
    firstPopulated ??= selection;
    if (selection.activityKey) break;
  }
  if (!selection.activityKey && firstPopulated) selection = firstPopulated;
  const window = { from: selection.from, to: selection.to };
  const preview = await read(query("/api/reports/turnover", { ...window, mode: "quantity", profile: "summary", sku: selection.sku }));
  const rows = array(preview.rows).map(object);
  const first = rows.find((row) => key(row.sku) && [object(row.periodSales ?? null).quantity, object(row.periodSales ?? null).revenue].some((value) => typeof value === "number" && value !== 0)) ?? rows.find((row) => key(row.sku));
  selection.sku = key(first?.sku) ?? selection.sku;
  selection.storeKey = key(first?.storeKey) ?? selection.storeKey;
  if (!populated) {
    const activities = await read(query("/api/marketing/compensations/activities", window));
    selection.activityKey = key(object(array(activities.activities)[0] ?? null).key);
  }
  for (const mode of ["quantity", "money"]) for (const profile of ["summary", "full"]) for (const store of [null, ...(selection.storeKey ? [selection.storeKey] : [])]) {
    if (!selection.sku) continue;
    const report = await read(query("/api/reports/turnover", { ...window, mode, profile, store, sku: selection.sku }));
    const row = array(report.rows).map(object).find((row) => row.sku === selection.sku && key(row.key));
    if (row) selection.rowKeys[`${mode}|${profile}|${store ?? "all"}`] = String(row.key);
  }
  return { selection, populated, discovery };
}

export async function readinessLogin(base: URL): Promise<ReadinessHttp> {
  const email = process.env.APP_ADMIN_EMAIL, password = process.env.APP_ADMIN_PASSWORD;
  if (!email || !password) throw new Error("Environment-held admin credentials are required");
  const response = await fetch(new URL("/api/auth/login", base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }), redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Admin login failed: HTTP ${response.status}`);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  if (!cookie) throw new Error("Admin login did not issue a session cookie");
  return async (entry) => {
    if (!entry.path.startsWith("/api/") || entry.path.includes("\\")) throw new Error("Refusing a readiness route outside the authenticated API");
    const start = performance.now();
    const result = await fetch(new URL(entry.path, base), { headers: { Cookie: cookie, "Cache-Control": "no-cache" }, redirect: "error", signal: AbortSignal.timeout(120_000) });
    const bytes = Buffer.from(await result.arrayBuffer());
    const ms = performance.now() - start;
    return {
      status: result.status, ms, uncached: result.headers.get("X-Report-Cache")?.toUpperCase() !== "HIT",
      value: result.ok && entry.kind === "xlsx" ? await workbookSemantics(bytes) : jsonValue.parse(JSON.parse(bytes.toString("utf8")))
    };
  };
}
