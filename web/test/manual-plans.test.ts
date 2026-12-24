import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeManualPlans } from "../src/dashboard/manual-plans";

test("manual plans: a new amount keeps the others, an emptied field removes its own", () => {
  const applied = { a: 100, b: 200 };
  assert.deepEqual(mergeManualPlans(applied, { c: "6 500 000" }), { a: 100, b: 200, c: 6_500_000 });
  assert.deepEqual(mergeManualPlans(applied, { a: "", b: "12,5" }), { b: 12.5 });
  assert.deepEqual(mergeManualPlans(applied, { a: "abc", b: "-1" }), applied);
  assert.deepEqual(applied, { a: 100, b: 200 });
});
