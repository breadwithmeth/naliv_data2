// Usage: tsx load.ts <rows.jsonl> [schema]
import { readFileSync } from "node:fs";
import { loadRows, type Rows } from "./rows-loader.js";

const [file, schema] = process.argv.slice(2);
if (!file) throw new Error("usage: load <rows.jsonl> [schema]");
const byTable: Rows = new Map();
for (const line of readFileSync(file, "utf8").split("\n")) {
  if (!line) continue;
  const { table, row } = JSON.parse(line) as { table: string; row: Record<string, unknown> };
  (byTable.get(table) ?? byTable.set(table, []).get(table)!).push(row);
}
await loadRows(byTable, schema);
process.exit(0);
