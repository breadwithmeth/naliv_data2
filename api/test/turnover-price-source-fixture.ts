import type { PriceSourceEvidence } from "../src/services/turnover-price-proof.js";

export function verifiedTurnoverPriceSources(from: string, to: string): PriceSourceEvidence[] {
  const references = ["catalog_nomenklatura", "catalog_bazovye_edinitsy_izmereniya", "catalog_magaziny",
    "catalog_vidy_tsen", "catalog_sklady", "catalog_tovarnye_gruppy"];
  const documents = ["document_ustanovka_sebestoimosti", "document_pereschet_tovarov", "document_ustanovka_tsen_nomenklatury"];
  const sources: Omit<PriceSourceEvidence, "jobs">[] = [
    ...references.map(table => ({ tables: [table], kind: "reference" as const, floor: null })),
    { tables: ["information_register_sebestoimost_nomenklatury_record_type"], kind: "records", floor: from },
    ...documents.map(table => ({ tables: [table, `${table}_tovary`], kind: "dated" as const, floor: from }))
  ];
  return sources.map((source, i) => ({
    ...source,
    jobs: [{
      key: (i + 1).toString(16).repeat(64), from: source.floor, to: source.floor === null ? null : to, scheduledAt: null,
      verification: { at: `${to}T01:00:00Z`, sourceSha256: "a".repeat(64), businessSha256: "b".repeat(64) }
    }]
  }));
}
