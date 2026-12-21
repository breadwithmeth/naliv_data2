import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { queryDefinitions, retiredDefinitions, toSpec } from "./definitions.js";
import type { IndexManifest, IndexSpec, StorageContract } from "./definitions.js";

export function readContract(contractPath?: string): StorageContract {
  // Source and dist scripts have the same depth relative to the sibling repo.
  // Standalone deployments mount the SAME canonical file at this explicit path.
  const configuredPath = contractPath ?? process.env.ANALYTICS_STORAGE_CONTRACT;
  const path = configuredPath
    ? resolve(configuredPath)
    : fileURLToPath(new URL("../../../../../naliv_data1/analytics_storage_contract.json", import.meta.url));
  const contract = JSON.parse(readFileSync(path, "utf8")) as StorageContract;
  if (contract.layoutVersion !== 1 || contract.targetDatabaseBytes !== 10_000_000_000 || !contract.tables || Array.isArray(contract.tables)) {
    throw new Error("Unsupported analytics storage contract");
  }
  for (const [table, value] of Object.entries(contract.tables)) {
    const identity = value.identity;
    if (!/^[a-z_][a-z0-9_]*$/.test(table) || !Array.isArray(value.columns) || new Set(value.columns).size !== value.columns.length ||
        !identity || !["reference", "child-expression", "dimensions"].includes(identity.kind) ||
        !Array.isArray(identity.columns) || !identity.columns.length || new Set(identity.columns).size !== identity.columns.length ||
        identity.columns.some((column) => !value.columns.includes(column))) {
      throw new Error(`Invalid analytics storage identity: ${table}`);
    }
  }
  return contract;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function getIndexManifest(contractPath?: string): IndexManifest {
  return indexManifestFor(readContract(contractPath));
}

export function indexManifestFor(contract: StorageContract): IndexManifest {
  const indexes = queryDefinitions.map(toSpec);
  for (const index of indexes) {
    if (!contract.tables[index.table]) throw new Error(`Query index is outside storage contract: ${index.name}`);
  }
  return {
    manifestVersion: 1,
    indexes,
    retiredNames: retiredDefinitions.map(([name]) => name),
    retiredIndexes: retiredDefinitions.map(toSpec),
    requiredIngestIndexes: Object.entries(contract.tables).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([table, value]) => ({
      table,
      name: `ingest_${table.slice(0, 36)}_${createHash("sha256").update(table).digest("hex").slice(0, 12)}_uidx`,
      identityKind: value.identity.kind,
      columns: [...value.identity.columns],
      nullsNotDistinct: value.identity.kind === "dimensions"
    }))
  };
}

export function selectQueryIndexes(manifest: IndexManifest, turnoverOnly: boolean): IndexSpec[] {
  return manifest.indexes.filter((index) => !turnoverOnly || index.name.startsWith("turnover_"));
}
