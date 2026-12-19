import { STOCK_ENTRY_EFFECTIVE_CONTRACT_SHA256, parseStockEntryReceiptProofs, reloadContractBinding, stockEntryEvidenceBinding } from "../../services/stock-entry-upgrade.js";
import { z } from "zod";
import { apiIdentitySchema, validateApiIdentity, canonicalJson } from "./core.js";
import type { Json, RequestCase } from "./core.js";

export const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}, "An existing calendar date is required");
export const reloadPlanSchema = z.object({
  planVersion: z.literal(1), operation: z.literal("post-cleanup-reload-v1"), migrationId: z.string().uuid(),
  targetDatabase: z.object({ name: z.literal("nalivdata"), oid: z.number().int().positive() }),
  sourceSchema: z.object({ name: z.literal("raw_1c"), oid: z.number().int().positive() }),
  contractSha256: z.string().regex(/^[a-f0-9]{64}$/), indexManifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  from: isoDay, toExclusive: isoDay
}).passthrough().refine((plan) => plan.from < plan.toExclusive, "Reload horizon must be nonempty");
export type ReloadPlan = z.infer<typeof reloadPlanSchema>;
export type ReadinessBinding = ReloadPlan & { planSha256: string };
export type LedgerBinding = {
  planSha256: string; contractSha256: string; indexManifestSha256: string;
  sourceSha256?: string; revision?: string;
  manifest?: unknown; returnPriceUpgrade?: unknown; stockEntryCostUpgrade?: unknown; stockEntryCostBackfill?: unknown;
  stockEntryReceiptProofs?: unknown; lowLoadWorkerUpgrade?: unknown;
};
export type ReadinessResponse = { status: number; value: Json; ms: number; uncached: boolean };
export type ReadinessHttp = (entry: RequestCase) => Promise<ReadinessResponse>;
export type ReadinessStatus = "passed" | "incomplete" | "failed";
export type ReadinessRoute = RequestCase & {
  exercised: boolean; status: ReadinessStatus; httpStatus: number | null; code: string | null;
  warmupHttpStatus: number | null; warmupCode: string | null;
  reason: string | null; value: Json; samplesMs: number[]; medianMs: number | null; uncached: boolean;
};
export type SkippedCase = { path: string; reason: string };
export type WorkbookOracle = { value: Json; source: string; input: Json };
export function parseReloadPlan(value: unknown): ReloadPlan { return reloadPlanSchema.parse(value); }

export const upgradeIdentitySchema = z.object({
  reloadId: z.string(), planSha256: z.string(), targetDatabase: z.unknown(), sourceSchema: z.unknown(),
  returnPriceUpgrade: z.unknown(), stockEntryCostUpgrade: z.unknown(), stockEntryCostBackfill: z.unknown(),
  stockEntryReceiptProofs: z.unknown(), lowLoadWorkerUpgrade: z.unknown()
});

/** Only reviewed additive edges may change the effective contract.
 * Immutable plan/contract/index hashes and challenged physical identity stay exact. */
export function bindReadinessIdentity(value: unknown, binding: ReadinessBinding, challenge: string, ledger: LedgerBinding | null) {
  if (!ledger || ledger.planSha256 !== binding.planSha256 || ledger.contractSha256 !== binding.contractSha256 || ledger.indexManifestSha256 !== binding.indexManifestSha256) throw new Error("Reload ledger plan/contract/index manifest binding mismatch");
  const candidate = apiIdentitySchema.parse(value);
  const effectiveHash = candidate.layout?.contractSha256 ?? "";
  const contractBinding = reloadContractBinding(ledger.manifest, binding.contractSha256, effectiveHash, ledger.sourceSha256);
  if (!contractBinding) throw new Error("Invalid reload contract upgrade transition binding");
  const receiptProofs = parseStockEntryReceiptProofs(ledger.manifest, contractBinding, binding.from);
  if (receiptProofs === null) throw new Error("Invalid historical stock entry receipt proof binding");
  if (effectiveHash !== binding.contractSha256 || effectiveHash === STOCK_ENTRY_EFFECTIVE_CONTRACT_SHA256 ||
      ledger.returnPriceUpgrade != null || ledger.stockEntryCostUpgrade != null || ledger.stockEntryCostBackfill != null ||
      ledger.stockEntryReceiptProofs != null || ledger.lowLoadWorkerUpgrade != null) {
    const manifest = upgradeIdentitySchema.parse(ledger.manifest);
    if (manifest.reloadId !== binding.migrationId || manifest.planSha256 !== binding.planSha256 ||
        canonicalJson(manifest.targetDatabase) !== canonicalJson(binding.targetDatabase) ||
        canonicalJson(manifest.sourceSchema) !== canonicalJson(binding.sourceSchema) ||
        canonicalJson(manifest.returnPriceUpgrade ?? null) !== canonicalJson(ledger.returnPriceUpgrade ?? null) ||
        canonicalJson(manifest.stockEntryCostUpgrade ?? null) !== canonicalJson(ledger.stockEntryCostUpgrade ?? null) ||
        canonicalJson(manifest.stockEntryCostBackfill ?? null) !== canonicalJson(ledger.stockEntryCostBackfill ?? null) ||
        canonicalJson(manifest.stockEntryReceiptProofs ?? null) !== canonicalJson(ledger.stockEntryReceiptProofs ?? null) ||
        canonicalJson(manifest.lowLoadWorkerUpgrade ?? null) !== canonicalJson(ledger.lowLoadWorkerUpgrade ?? null)) throw new Error("Reload contract upgrade parent identity binding mismatch");
  }
  const identity = validateApiIdentity(value, { ...binding, contractSha256: effectiveHash }, challenge, true);
  if (identity.layout?.compactionActive) throw new Error("HTTP API layout is frozen/compaction active");
  return { identity, stockEntryBinding: stockEntryEvidenceBinding(contractBinding, receiptProofs) };
}

export function validateReadinessIdentity(value: unknown, binding: ReadinessBinding, challenge: string, ledger: LedgerBinding | null) {
  return bindReadinessIdentity(value, binding, challenge, ledger).identity;
}

export function assertReadinessGenerationUnchanged(
  beforeContract: string | undefined, afterContract: string | undefined, before: LedgerBinding | undefined, after: LedgerBinding | undefined
) {
  if (beforeContract !== afterContract || (afterContract === STOCK_ENTRY_EFFECTIVE_CONTRACT_SHA256 &&
      (before?.revision !== after?.revision || (["lowLoadWorkerUpgrade", "stockEntryCostBackfill", "stockEntryReceiptProofs"] as const)
        .some(key => canonicalJson(before?.[key] ?? null) !== canonicalJson(after?.[key] ?? null))))) {
    throw new Error("API layout or stock entry ledger generation changed during verification");
  }
}
