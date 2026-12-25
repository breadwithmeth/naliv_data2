import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { writeReportJson } from "../src/lib/report-json.js";
import { packTurnoverPreview, unpackTurnoverPreview } from "../src/services/turnover-preview-wire.js";
import type { TurnoverPreview } from "../src/services/turnover-types.js";
import { consumeLanesInOrder, type BatchRunner } from "../src/services/turnover/batches.js";
import type { SourceClient } from "../src/services/turnover/types.js";

test("a preview survives the compact daily transport unchanged", async () => {
  const day = (date: string, values: object) => ({ date, unit: "шт", unitKey: "u", quantity: 1, stockCost: 0, salesQty: 0, salesCost: 0, revenue: 0, weight: 1, ...values });
  const report = { params: { from: "2026-02-27", to: "2026-03-02" }, rows: [
    { key: "varied", daily: [
      day("2026-02-27", { quantity: 0.1, stockCost: null, weight: 0.5, stockCostEstimated: true }),
      day("2026-02-28", { quantity: null, stockCost: 1e16, exact: { stockCost: "10000000000000001" }, salesCostEstimated: true }),
      day("2026-03-01", { quantity: -3, weight: 0.5 })] },
    { key: "constant", daily: ["2026-02-27", "2026-02-28", "2026-03-01"].map((date, index) => day(date, { weight: index === 1 ? 1 : 0.5 })) },
    { key: "without-days", daily: [] }
  ] } as unknown as TurnoverPreview;
  const expected = structuredClone(report);
  const output = new PassThrough(), chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(chunk));
  await writeReportJson(packTurnoverPreview(report), output);
  const received = unpackTurnoverPreview(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  // Undefined properties do not exist on the wire.
  assert.deepEqual(JSON.parse(JSON.stringify(received)), JSON.parse(JSON.stringify(expected)));
});

function runner(): BatchRunner {
  return { primary: {} as SourceClient, concurrency: 3, exportSnapshot: async () => "0-1", openWorker: async (_snapshot, work) => work({} as SourceClient) };
}
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

test("lanes are joined per batch in order while no lane runs far ahead", async () => {
  let consumed = 0, ahead = 0;
  const seen: string[] = [];
  await consumeLanesInOrder<[string, string]>(30, [
    async () => async index => { await wait(index % 3); return `a${index}`; },
    async () => async index => { ahead = Math.max(ahead, index - consumed); return `b${index}`; }
  ], (parts, index) => { seen.push(parts.join()); consumed = index + 1; }, runner());
  assert.deepEqual(seen, Array.from({ length: 30 }, (_, index) => `a${index},b${index}`));
  assert.ok(ahead <= 6, `read ${ahead} batches ahead`);
});

test("a failed lane stops the others and reports its own error", async () => {
  let reads = 0;
  await assert.rejects(consumeLanesInOrder<[number, number]>(1000, [
    async () => async index => { if (index === 3) throw new Error("source failed"); return index; },
    async () => async index => { reads++; await wait(1); return index; }
  ], () => undefined, runner()), /source failed/);
  assert.ok(reads < 20);
});
