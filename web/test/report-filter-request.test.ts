import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../src/api";
import { emptyZip } from "./workbook-fixture";

// Preview and Excel must receive the same opt-in; otherwise exported rows differ from the screen.
test("incomplete-row selection reaches compensation and turnover preview and Excel", async () => {
  const originalFetch = globalThis.fetch;
  const urls: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "https://fixture.invalid");
    urls.push(url);
    return new Response(url.pathname.endsWith(".xlsx") ? emptyZip : "{}", {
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

test("a 503 with no public report reason preserves the status without exposing upstream diagnostics", async t => {
  for (const response of [Response.json({ error: "private database detail" }, { status: 503 }),
    new Response("private proxy detail", { status: 503 })]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => response);
    await assert.rejects(api.turnoverWorkbook({ from: "2026-11-01", to: "2026-12-01", mode: "quantity" }), (error: Error) =>
      error.message.includes("503") && !error.message.includes("private"));
    fetch.mock.restore();
  }
});

test("a workbook with a maximum-length ZIP archive comment is accepted", async t => {
  const body = new Uint8Array(emptyZip.length + 0xffff);
  body.set(emptyZip);
  body[20] = body[21] = 0xff;
  t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: {
    "Content-Disposition": 'attachment; filename="commented.xlsx"'
  } }));
  const { blob, filename } = await api.turnoverWorkbook({ from: "2026-11-01", to: "2026-12-01", mode: "quantity" });
  assert.equal(filename, "commented.xlsx");
  assert.equal(blob.size, body.length);
});

test("a decoded workbook is accepted when the gzip response advertises the encoded length", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(emptyZip, { headers: {
    "Content-Disposition": 'attachment; filename="fixture.xlsx"',
    "Content-Encoding": "gzip",
    "Content-Length": "26"
  } }));
  const { blob } = await api.turnoverWorkbook({ from: "2026-11-01", to: "2026-12-01", mode: "quantity" });
  assert.equal(blob.size, emptyZip.length);
});
