import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemo } from "../src/services/sales-plan/memo.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("memo: fresh results are reused, stale ones are returned while one reload runs, old ones are loaded again", async () => {
  let clock = 0, calls = 0, fail = false;
  const get = createMemo({ freshMs: 10, staleMs: 100, now: () => clock })(async (key: string) => { calls++; if (fail) throw new Error("db"); return `${key}${calls}`; });
  assert.deepEqual(await Promise.all([get("a"), get("a")]), ["a1", "a1"]);
  clock = 9; assert.equal(await get("a"), "a1");
  clock = 20; assert.deepEqual(await Promise.all([get("a"), get("a")]), ["a1", "a1"]);
  await settle(); assert.equal(calls, 2);
  assert.equal(await get("a"), "a2");
  fail = true; clock = 40; assert.equal(await get("a"), "a2"); await settle();
  assert.equal(await get("a"), "a2"); await settle(); // a failed reload keeps the old result
  assert.equal(calls, 4);
  clock = 200; await assert.rejects(get("a"));
  fail = false; assert.equal(await get("a"), "a6");
});

test("memo: at most `maxEntries` keys are kept, and it can be switched off", async () => {
  let calls = 0;
  const load = async (key: string) => { calls++; return key; };
  const get = createMemo({ maxEntries: 2 })(load);
  for (const key of ["a", "b", "c", "c", "a"]) await get(key);
  assert.equal(calls, 4);
  const off = createMemo({ enabled: false })(load);
  await off("a"); await off("a");
  assert.equal(calls, 6);
});
