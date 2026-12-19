import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import ExcelJS from "exceljs";

/** Mirrors naliv_data1 analytics_reload.PAUSE_AT_BYTES; kept local to avoid service side effects. */
export const RELOAD_PAUSE_AT_BYTES = 12_000_000_000;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Target = { name: string; oid: number };
export type RequestCase = { path: string; kind: "json" | "xlsx" };
export type Sample = RequestCase & { value: Json; medianMs: number; samplesMs: number[]; uncached: boolean };
export type Selection = { from: string; to: string; sku: string | null; storeKey: string | null; activityKey: string | null; rowKeys: Record<string, string> };
export type Baseline = {
  proofVersion: 1; kind: string; success: boolean; targetDatabase: Target;
  planSha256: string; contractSha256: string; indexManifestSha256: string;
  sourceSnapshot: Json; capturedAtUtc: string; clockDayUtc: string;
  selections: Selection[]; samples: Sample[]; apiIdentity: z.infer<typeof apiIdentitySchema>;
};
export const WINDOWS = [
  { from: "2025-09-01", to: "2025-10-01" },
  { from: "2026-09-01", to: "2026-10-01" },
  { from: "2024-02-28", to: "2024-03-02" }
];
export const ignoredKeys: Record<string, true | undefined> = { generatedAt: true, generatedAtUtc: true };
export const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const planSchema = z.object({
  planVersion: z.literal(1), migrationId: z.string().uuid(), environment: z.literal("rehearsal"),
  targetDatabase: z.object({ name: z.string(), oid: z.number().int().positive() }),
  sourceSchema: z.object({ name: z.string(), oid: z.number().int().positive() }),
  contractSha256: z.string().regex(/^[a-f0-9]{64}$/),
  indexManifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  retainedTables: z.array(z.string()).min(1)
}).passthrough();

export const jsonValue: z.ZodType<Json> = z.lazy(() => z.union([z.null(), z.boolean(), z.number(), z.string(), z.array(jsonValue), z.record(jsonValue)]));
export const baselineSchema: z.ZodType<Baseline> = z.object({
  proofVersion: z.literal(1), kind: z.literal("storage-http-baseline"), success: z.literal(true),
  targetDatabase: z.object({ name: z.string(), oid: z.number().int().positive() }),
  planSha256: z.string().regex(/^[a-f0-9]{64}$/), contractSha256: z.string().regex(/^[a-f0-9]{64}$/),
  indexManifestSha256: z.string().regex(/^[a-f0-9]{64}$/), sourceSnapshot: jsonValue,
  capturedAtUtc: z.string(), clockDayUtc: z.string(),
  selections: z.array(z.object({ from: z.string(), to: z.string(), sku: z.string().nullable(), storeKey: z.string().nullable(), activityKey: z.string().nullable(), rowKeys: z.record(z.string()) })),
  samples: z.array(z.object({
    path: z.string().refine((value) => value.startsWith("/api/") && !value.includes("\\"), "Only relative API paths are permitted"),
    kind: z.enum(["json", "xlsx"]), value: jsonValue,
    medianMs: z.number().finite().nonnegative(), samplesMs: z.array(z.number().finite().nonnegative()).length(3),
    uncached: z.literal(true)
  })).min(1),
  apiIdentity: z.lazy(() => apiIdentitySchema)
});

export const apiIdentitySchema = z.object({
  proofVersion: z.literal(1), challenge: z.string(),
  targetDatabase: z.object({ name: z.string(), oid: z.number().int().positive() }),
  sourceSchema: z.object({ name: z.string(), oid: z.number().int().positive() }),
  layout: z.object({
    layoutVersion: z.number().int(), contractSha256: z.string(),
    migrationId: z.string(), planSha256: z.string(), compactionActive: z.boolean()
  }).nullable()
});

export function validateApiIdentity(value: unknown, binding: {
  targetDatabase: Target; sourceSchema: Target; migrationId: string; contractSha256: string; planSha256: string;
}, challenge: string, activated: boolean) {
  const identity = apiIdentitySchema.parse(value);
  if (identity.challenge !== challenge) throw new Error("API identity challenge mismatch");
  if (identity.targetDatabase.name !== binding.targetDatabase.name || identity.targetDatabase.oid !== binding.targetDatabase.oid) throw new Error("HTTP API database target does not match the rehearsal plan");
  if (identity.sourceSchema.name !== binding.sourceSchema.name || identity.sourceSchema.oid !== binding.sourceSchema.oid) throw new Error("HTTP API source schema does not match the rehearsal plan");
  if (activated && (!identity.layout || identity.layout.layoutVersion !== 1 || identity.layout.contractSha256 !== binding.contractSha256 || identity.layout.migrationId !== binding.migrationId || identity.layout.planSha256 !== binding.planSha256)) throw new Error("HTTP API layout is not activated for this migration/plan");
  if (!activated && identity.layout?.migrationId === binding.migrationId) throw new Error("Capture must precede activation of this migration");
  return identity;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row).sort().map((name) => `${JSON.stringify(name)}:${canonicalJson(row[name])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Arrays, missing keys, NULLs, integer counts and diagnostics remain exact. */
export function compareSemanticValues(before: unknown, after: unknown, path = "$", differences: string[] = []): string[] {
  if (before === after) return differences;
  if (typeof before === "number" && typeof after === "number" && Number.isFinite(before) && Number.isFinite(after)) {
    if (!Number.isInteger(before) && !Number.isInteger(after) && Math.abs(before - after) <= 1e-6) return differences;
  } else if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) differences.push(`${path}.length`);
    for (let index = 0; index < Math.min(before.length, after.length); index++) compareSemanticValues(before[index], after[index], `${path}[${index}]`, differences);
    return differences;
  } else if (before !== null && after !== null && typeof before === "object" && typeof after === "object" && !Array.isArray(before) && !Array.isArray(after)) {
    const left = before as Record<string, unknown>, right = after as Record<string, unknown>;
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
      if (ignoredKeys[key]) continue;
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) differences.push(`${path}.${key}`);
      else compareSemanticValues(left[key], right[key], `${path}.${key}`, differences);
    }
    return differences;
  }
  differences.push(path);
  return differences;
}

export function cellValue(value: ExcelJS.CellValue): Json {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return { date: value.toISOString() };
  if (typeof value !== "object") return value;
  // Preserve formula/results, hyperlinks, rich text and errors, not ZIP metadata.
  return JSON.parse(JSON.stringify(value)) as Json;
}

export async function workbookSemantics(buffer: Buffer): Promise<Json> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  return workbook.worksheets.map((sheet) => {
    const rows: Json[] = [];
    sheet.eachRow((row, number) => {
      const cells: Json[] = [];
      row.eachCell((cell, column) => {
        // These are exactly the exported generatedAt fields, not business dates.
        const previous = column > 1 ? row.getCell(column - 1).value : null;
        let value = cellValue(cell.value);
        if ((previous === "Снимок UTC" || previous === "Сформировано UTC") && typeof value === "string") value = { generatedAt: true };
        if (typeof value === "string") value = value.replace(/(Снимок UTC:? )\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "$1<generatedAt>");
        if (value !== null) cells.push({ column, value });
      });
      if (cells.length) rows.push({ number, cells });
    });
    return { name: sheet.name, rows };
  });
}

export function performanceGate(beforeMedianMs: number, afterMedianMs: number): boolean {
  return Number.isFinite(beforeMedianMs) && beforeMedianMs >= 0 && Number.isFinite(afterMedianMs) && afterMedianMs <= beforeMedianMs + Math.max(beforeMedianMs * 0.25, 500);
}
export async function atomicJson(path: string, value: unknown) {
  if (!isAbsolute(path)) throw new Error("Proof artifacts require absolute paths outside the source repositories");
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const normalized = resolve(path).toLowerCase();
  for (const checkout of [root, resolve(root, "../naliv_data1")]) {
    const prefix = resolve(checkout).toLowerCase();
    if (normalized === prefix || normalized.startsWith(prefix + "/") || normalized.startsWith(prefix + "\\")) throw new Error("Proof artifacts must be stored outside both source checkouts");
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, path);
}
export function query(path: string, params: Record<string, string | null | undefined>) {
  const values = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined) values.set(key, value);
  return path + (values.size ? `?${values}` : "");
}
export const object = (value: Json) => value && !Array.isArray(value) && typeof value === "object" ? value : {};
export const array = (value: Json | undefined) => Array.isArray(value) ? value : [];
export const key = (value: Json | undefined): string | null => typeof value === "string" && value.length > 0 ? value : null;
