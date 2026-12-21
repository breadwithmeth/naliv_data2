// Usage: tsx dry-run.ts <Entity_Name> <from ISO> <to ISO> <out.jsonl>
// Writes flattened rows to a file and prints which raw_1c columns the old source can fill.
import { createWriteStream } from "node:fs";
import { prisma } from "../../prisma.js";
import { flatten, odataConfig, readDocuments, snake, type Row } from "./odata.js";

const [entity, fromArg, toArg, out] = process.argv.slice(2);
if (!entity || !fromArg || !toArg || !out) throw new Error("usage: dry-run <Entity> <from> <to> <out.jsonl>");
const config = odataConfig();
const stream = createWriteStream(out);
const counts = new Map<string, number>();
const seen = new Map<string, Set<string>>();
const note = (table: string, row: Row) => {
  counts.set(table, (counts.get(table) ?? 0) + 1);
  const set = seen.get(table) ?? new Set<string>(); seen.set(table, set);
  for (const key of Object.keys(row)) set.add(key);
};
const base = snake(entity.replace(/^Document_/, "Document_")).replace(/^document_/, "document_");
for await (const doc of readDocuments(config, entity, new Date(fromArg), new Date(toArg))) {
  const { header, sections } = flatten(doc);
  stream.write(JSON.stringify({ table: base, row: header }) + "\n"); note(base, header);
  for (const [section, rows] of Object.entries(sections)) for (const row of rows) {
    stream.write(JSON.stringify({ table: `${base}_${section}`, row }) + "\n"); note(`${base}_${section}`, row);
  }
}
await new Promise((resolve) => stream.end(resolve));
for (const [table, n] of counts) {
  const columns = (await prisma.$queryRawUnsafe<{ c: string }[]>(`select column_name c from information_schema.columns where table_schema='raw_1c' and table_name='${table}'`)).map((r) => r.c);
  const have = seen.get(table)!;
  const missing = columns.filter((c) => !c.startsWith("_id") && c !== "_loaded_at" && !have.has(c));
  console.log(`${table}: ${n} rows; raw_1c has ${columns.length} columns; not filled by old source: [${missing.join(", ")}]`);
}
process.exit(0);
