// Usage: tsx run.ts <from ISO> <to ISO> <Entity> [<Entity> ...]
// Loads whole months of each document type into raw_1c_legacy. Safe to repeat: a month is reloaded by
// document key. Progress is printed per month; pass a later <from> to resume.
import { prisma } from "../../prisma.js";
import { flatten, odataConfig, readDocuments } from "./odata.js";
import { loadRows, type Rows } from "./rows-loader.js";
import { snake } from "./odata.js";

const [fromArg, toArg, ...entities] = process.argv.slice(2);
if (!fromArg || !toArg || !entities.length) throw new Error("usage: run <from> <to> <Entity>...");
const config = odataConfig();
// IMPORT_WINDOW=day reads one day at a time: 1C pages with $skip get slower the deeper they go, so big months
// are much faster in small windows. The default is a month.
const daily = process.env.IMPORT_WINDOW === "day";
const months: [Date, Date][] = [];
for (let d = new Date(fromArg); d < new Date(toArg); ) {
  const next = daily ? new Date(d.getTime() + 86_400_000) : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  months.push([d, next < new Date(toArg) ? next : new Date(toArg)]);
  d = next;
}
for (const entity of entities) {
  const base = snake(entity);
  for (const [from, to] of months) {
    const started = performance.now();
    const byTable: Rows = new Map();
    const push = (table: string, row: Record<string, unknown>) => (byTable.get(table) ?? byTable.set(table, []).get(table)!).push(row);
    let documents = 0;
    for await (const doc of readDocuments(config, entity, from, to)) {
      const { header, sections } = flatten(doc);
      push(base, header); documents++;
      for (const [section, rows] of Object.entries(sections)) for (const row of rows) push(`${base}_${section}`, row);
    }
    for (let attempt = 1; documents; attempt++) {
      try { await loadRows(byTable, "raw_1c_legacy", () => undefined); break; }
      catch (error) { if (attempt >= 4) throw error; console.log(`retry ${attempt}: ${String(error).slice(0, 120)}`); await new Promise((r) => setTimeout(r, 5000 * attempt)); }
    }
    console.log(`${entity} ${from.toISOString().slice(0, daily ? 10 : 7)}: ${documents} documents, ${Math.round((performance.now() - started) / 1000)}s`);
  }
}
await prisma.$disconnect();
process.exit(0);
