import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../src/api";
import type { MonthFilters } from "../../api/src/services/turnover-month-types";

// Preview and Excel must receive the same opt-in; otherwise exported rows differ from the screen.
test("incomplete-row selection reaches compensation and turnover preview and Excel", async () => {
  const originalFetch = globalThis.fetch;
  const urls: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "https://fixture.invalid");
    urls.push(url);
    return new Response(url.pathname.endsWith(".xlsx") ? "fixture workbook transport" : "{}", {
      headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="fixture.xlsx"' }
    });
  }) as typeof fetch;
  try {
    for (const includeIncomplete of [undefined, false, true]) {
      const from = "2026-09-01";
      const to = "2026-09-03";
      const compensation = { from, to, activityKey: "activity-a", includeIncomplete };
      const turnover = { from, to, mode: "quantity" as const, store: ["store-a"], includeIncomplete };
      const start = urls.length;
      await api.marketingCompensationReport(compensation);
      await api.marketingCompensationWorkbook(compensation);
      await api.turnoverReport(turnover);
      await api.turnoverWorkbook(turnover);
      for (const url of urls.slice(start)) {
        assert.equal(url.searchParams.get("includeIncomplete"), includeIncomplete === undefined ? null : String(includeIncomplete));
      }
      assert.equal(urls[start].searchParams.get("activityKey"), "activity-a");
      assert.equal(urls[start + 1].searchParams.get("activityKey"), "activity-a");
      assert.deepEqual(urls[start + 2].searchParams.getAll("store"), ["store-a"]);
      assert.deepEqual(urls[start + 3].searchParams.getAll("store"), ["store-a"]);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("month item requests keep the normalized scope and preserve the exclusive end", async t => {
  const filters: MonthFilters = {
    store: ["address:А", "address:Б"], category: ["parent", "child"], storeScope: "all", excludeZero: false,
    includeIncomplete: true, splitByStore: true, warehouse: "warehouse", brand: "brand", sku: "sku-filter", search: "А & Б"
  };
  const fetch = t.mock.method(globalThis, "fetch", async (_input: Parameters<typeof globalThis.fetch>[0]) => Response.json({}));
  const period = { from: "2026-11-01", to: "2026-12-01", generation: "generation-a", filters };
  await api.turnoverMonthItem(period, "sku-detail");
  await api.turnoverMonthItem({ ...period, generation: "generation-b", filters: { ...filters, store: ["address:В"] } }, "sku-detail");
  const [first, second] = fetch.mock.calls.map(call => new URL(String(call.arguments[0]), "https://fixture.invalid"));
  assert.equal(first.pathname, "/api/reports/turnover/month/item");
  assert.equal(first.searchParams.get("from"), "2026-11-01");
  assert.equal(first.searchParams.get("to"), "2026-12-01");
  assert.equal(first.searchParams.get("sku"), "sku-detail");
  assert.equal(first.searchParams.get("generation"), "generation-a");
  assert.deepEqual(JSON.parse(first.searchParams.get("filters") ?? "null"), filters);
  assert.equal(second.searchParams.get("generation"), "generation-b");
  assert.deepEqual(JSON.parse(second.searchParams.get("filters") ?? "null"), { ...filters, store: ["address:В"] });
});

test("a 503 with no public report reason preserves the status without exposing upstream diagnostics", async t => {
  for (const response of [Response.json({ error: "private database detail" }, { status: 503 }),
    new Response("private proxy detail", { status: 503 })]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => response);
    await assert.rejects(api.turnoverWorkbook({ from: "2026-11-01", to: "2026-12-01", mode: "quantity" }), (error: Error) =>
      error.message.includes("503") && !error.message.includes("private"));
    fetch.mock.restore();
  }
});
