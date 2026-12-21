import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { getIndexManifest, selectQueryIndexes } from "./optimize-db/contract.js";
import { applyIndexManifest, createSql } from "./optimize-db/apply.js";

export type { IndexManifest, IndexSnapshot, IndexSpec, RequiredIngestIndex } from "./optimize-db/definitions.js";
export { getIndexManifest, selectQueryIndexes } from "./optimize-db/contract.js";
export {
  assertCompactLayout, indexDefinitionMatches, ingestIndexDefinitionMatches,
  planIndexReconciliation, retirementCandidates
} from "./optimize-db/matching.js";
export { applyIndexManifest, readIndexSnapshots, reconcileQueryIndex } from "./optimize-db/apply.js";

export async function runOptimizer(args = process.argv.slice(2)): Promise<void> {
  let contractPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--contract") {
      if (contractPath || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error("--contract requires one canonical JSON file path");
      contractPath = args[++i];
    } else if (!["--json", "--apply", "--turnover-only"].includes(args[i])) {
      throw new Error(`Unknown argument: ${args[i]}`);
    }
  }
  if (!args.includes("--json")) dotenv.config();
  const manifest = getIndexManifest(contractPath);
  if (args.includes("--json")) {
    if (args.includes("--apply")) throw new Error("--json cannot be combined with --apply");
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }
  const schema = process.env.PGSCHEMA || "raw_1c";
  if (!args.includes("--apply")) {
    console.log("-- Dry run only. Apply requires compact layout v1, no DDL freeze, valid canonical ingest identities and exact catalogue reconciliation.");
    for (const spec of selectQueryIndexes(manifest, args.includes("--turnover-only"))) console.log(createSql(schema, spec) + ";");
    console.log(`-- Retire only captured matching predecessor indexes after canonical identity validation: ${manifest.retiredNames.join(", ")}`);
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for --apply");
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set("connection_limit", "1");
  // JSON must also work before `prisma generate`; loading the generated client
  // statically would make that database-independent artifact depend on it.
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  try {
    await applyIndexManifest(db, schema, args.includes("--turnover-only"), console.log, contractPath);
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runOptimizer().catch((error: unknown) => {
    // Never print connection strings or Prisma's verbose query/connection errors.
    console.error(error instanceof Error && !error.constructor.name.startsWith("Prisma") ? error.message : "Index optimization failed; inspect the protected database logs");
    process.exitCode = 1;
  });
}
