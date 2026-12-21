import assert from "node:assert/strict";
import { test } from "node:test";
import { consumeBatchesInOrder, type BatchRunner } from "../src/services/turnover/batches.js";
import type { SourceClient } from "../src/services/turnover/types.js";

const client = (name: string) => ({ name }) as unknown as SourceClient;
const batches = Array.from({ length: 12 }, (_, index) => [`sku-${index}`]);

function runner(concurrency: number, calls: string[] = []): BatchRunner {
  return {
    primary: client("primary"),
    concurrency,
    exportSnapshot: async () => { calls.push("export"); return "0000-1"; },
    openWorker: async (snapshot, work) => { calls.push(`worker:${snapshot}`); await work(client("worker")); }
  };
}

test("batches are consumed in order whatever the fetch timing", async () => {
  const seen: string[] = [];
  await consumeBatchesInOrder(
    batches,
    // Early batches are the slowest, so later ones finish first.
    async (_client, keys) => { await new Promise(done => setTimeout(done, 40 - Number(keys[0]!.slice(4)) * 3)); return keys[0]!; },
    (value, index) => { seen.push(`${index}:${value}`); },
    runner(3)
  );
  assert.deepEqual(seen, batches.map((keys, index) => `${index}:${keys[0]}`));
});

test("concurrency 1 stays sequential on the report connection and takes no snapshot", async () => {
  const calls: string[] = [];
  const used = new Set<string>();
  await consumeBatchesInOrder(batches, async (fetchClient) => { used.add((fetchClient as unknown as { name: string }).name); return 1; }, () => undefined, runner(1, calls));
  assert.deepEqual([...used], ["primary"]);
  assert.deepEqual(calls, []);
});

test("parallel fetch never exceeds the concurrency and uses one shared snapshot", async () => {
  const calls: string[] = [];
  let active = 0, peak = 0;
  await consumeBatchesInOrder(batches, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(done => setTimeout(done, 5));
    active--;
    return 1;
  }, () => undefined, runner(3, calls));
  assert.equal(peak, 3);
  assert.deepEqual(calls, ["export", "worker:0000-1", "worker:0000-1"]);
});

test("a failed batch rejects the report and waits for every worker", async () => {
  let finished = 0;
  const failing: BatchRunner = {
    ...runner(3),
    openWorker: async (_snapshot, work) => { await work(client("worker")); finished++; }
  };
  await assert.rejects(consumeBatchesInOrder(
    batches,
    async (_client, keys) => { if (keys[0] === "sku-4") throw new Error("batch failed"); await new Promise(done => setTimeout(done, 3)); return 1; },
    () => undefined,
    failing
  ), /batch failed/);
  assert.equal(finished, 2);
});
