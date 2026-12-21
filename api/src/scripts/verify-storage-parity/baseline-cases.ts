import { WINDOWS, hash, jsonValue, canonicalJson, compareSemanticValues, workbookSemantics, query, object, array, key } from "./core.js";
import type { Json, RequestCase, Sample, Selection } from "./core.js";

export type Http = (entry: RequestCase, timed?: boolean) => Promise<{ value: Json; ms: number; uncached: boolean }>;
export async function login(base: URL): Promise<Http> {
  const email = process.env.APP_ADMIN_EMAIL, password = process.env.APP_ADMIN_PASSWORD;
  if (!email || !password) throw new Error("Environment-held admin credentials are required");
  const response = await fetch(new URL("/api/auth/login", base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }), redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Admin login failed: HTTP ${response.status}`);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  if (!cookie) throw new Error("Admin login did not issue a session cookie");
  return async (entry) => {
    if (!entry.path.startsWith("/api/") || entry.path.includes("\\")) throw new Error("Refusing a parity route outside the authenticated API");
    const start = performance.now();
    const result = await fetch(new URL(entry.path, base), { headers: { Cookie: cookie, "Cache-Control": "no-cache" }, redirect: "error", signal: AbortSignal.timeout(900_000) });
    if (!result.ok) throw new Error(`${entry.path}: HTTP ${result.status}`);
    const bytes = Buffer.from(await result.arrayBuffer());
    const ms = performance.now() - start;
    const cache = result.headers.get("X-Report-Cache");
    if (cache && cache.toUpperCase() === "HIT") throw new Error("Parity timings require REPORT_CACHE_TTL_SECONDS=0 on the API; cached response refused");
    return { value: entry.kind === "xlsx" ? await workbookSemantics(bytes) : jsonValue.parse(JSON.parse(bytes.toString("utf-8"))), ms, uncached: cache?.toUpperCase() !== "HIT" };
  };
}

export async function sample(http: Http, entry: RequestCase): Promise<Sample> {
  await http(entry); // Warm JIT, server and filesystem; not the bounded response cache.
  const calls = [];
  for (let i = 0; i < 3; i++) calls.push(await http(entry));
  for (let i = 1; i < calls.length; i++) if (compareSemanticValues(calls[0].value, calls[i].value).length) throw new Error(`Unstable frozen baseline: ${entry.path}`);
  const samplesMs = calls.map((value) => value.ms);
  return { ...entry, value: calls[0].value, samplesMs, medianMs: [...samplesMs].sort((a, b) => a - b)[1], uncached: calls.every((value) => value.uncached) };
}
export function requiredParityCases(selections: Selection[]): RequestCase[] {
  if (selections.length !== WINDOWS.length || WINDOWS.some((window, index) => selections[index]?.from !== window.from || selections[index]?.to !== window.to)) throw new Error("Parity coverage must contain the exact three fixed windows");
  const leap = selections[2];
  if (!leap.sku || !leap.storeKey || !leap.activityKey) throw new Error("A populated leap-boundary fixture with item, store and activity is required");
  const entries = new Map<string, RequestCase>();
  const add = (path: string, kind: "json" | "xlsx" = "json") => entries.set(`${kind}:${path}`, { path, kind });
  add("/api/reports/turnover/options");
  add("/api/management/settings");
  for (const selection of selections) {
    const window = { from: selection.from, to: selection.to };
    for (const path of ["/api/reports/sales", "/api/reports/income", "/api/reports/year-comparison", "/api/inventory", "/api/nomenclature", "/api/marketing", "/api/marketing/compensations/activities", "/api/marketing/compensations", ...["losses", "acquiring", "cash-articles", "supplier-terms", "store-stock", "store-performance", "money-position", "lost-sales", "purchasing", "source-health"].map((suffix) => `/api/management/${suffix}`)]) add(query(path, window));
    if (selection.activityKey) {
      add(query("/api/marketing/compensations", { ...window, activityKey: selection.activityKey }));
      add(query("/api/marketing/compensations.xlsx", { ...window, activityKey: selection.activityKey }), "xlsx");
    }
    for (const mode of ["quantity", "money"]) for (const profile of ["summary", "full"]) for (const store of [null, ...(selection.storeKey ? [selection.storeKey] : [])]) {
      const params = { ...window, mode, profile, store };
      add(query("/api/reports/turnover", params));
      if (selection.sku) {
        add(query("/api/reports/turnover.xlsx", { ...params, sku: selection.sku }), "xlsx");
        const auditGroup = selection.rowKeys[`${mode}|${profile}|${store ?? "all"}`];
        if (selection === leap && !auditGroup) throw new Error("Populated leap fixture requires every turnover drill-down");
        if (auditGroup) add(query("/api/reports/turnover/row", { ...params, sku: selection.sku, auditGroup }));
      }
    }
    add(query("/api/reports/year-comparison.xlsx", window), "xlsx");
    add(query("/api/reports/presentation.xlsx", { ...window, monthFrom: window.from, monthTo: window.to }), "xlsx");
  }
  return [...entries.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind < b.kind ? -1 : 1);
}

export function validateParityCoverage(samples: RequestCase[], selections: Selection[]) {
  const required = requiredParityCases(selections);
  const actual = samples.map(({ path, kind }) => ({ path, kind })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind < b.kind ? -1 : 1);
  if (compareSemanticValues(required, actual).length) throw new Error("Incomplete or duplicate parity coverage matrix");
  return { success: true, caseCount: required.length, requiredCasesSha256: hash(canonicalJson(required)) };
}

export async function captureSamples(http: Http): Promise<{ samples: Sample[]; selections: Selection[]; coverage: { success: boolean; caseCount: number; requiredCasesSha256: string }; populatedLeapFixture: true }> {
  const options = object((await http({ path: "/api/reports/turnover/options", kind: "json" })).value);
  const selections: Selection[] = [];
  for (const window of WINDOWS) {
    const activities = object((await http({ path: query("/api/marketing/compensations/activities", window), kind: "json" })).value);
    const activityKey = key(object(array(activities.activities)[0] ?? null).key);
    const preview = object((await http({ path: query("/api/reports/turnover", { ...window, mode: "quantity", profile: "summary" }), kind: "json" })).value);
    const first = array(preview.rows).map(object).find((row) => key(row.sku));
    const sku = key(first?.sku);
    const storeKey = key(first?.storeKey) ?? key(object(array(options.stores)[0] ?? null).key);
    const selection: Selection = { ...window, sku, storeKey, activityKey, rowKeys: {} };
    for (const mode of ["quantity", "money"]) for (const profile of ["summary", "full"]) for (const store of [null, ...(storeKey ? [storeKey] : [])]) {
      if (!sku) continue;
      const detail = object((await http({ path: query("/api/reports/turnover", { ...window, mode, profile, store, sku }), kind: "json" })).value);
      const row = array(detail.rows).map(object).find((value) => key(value.key));
      if (row && key(row.key)) selection.rowKeys[`${mode}|${profile}|${store ?? "all"}`] = String(row.key);
    }
    selections.push(selection);
  }
  const entries = requiredParityCases(selections);
  const samples: Sample[] = [];
  for (const entry of entries) samples.push(await sample(http, entry));
  return { samples, selections, coverage: validateParityCoverage(samples, selections), populatedLeapFixture: true };
}
