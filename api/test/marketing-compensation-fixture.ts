import type { ReloadReadinessState } from "../src/services/reload-readiness.js";

export function compensationReadiness(
  retailIntervals: Array<{ from: string; to: string }>,
  returnPriceIntervals: Array<{ from: string; to: string }> = [],
  status: ReloadReadinessState["status"] = "ready"
) {
  return {
    status, returnPriceIntervals,
    coverageSources: [{
      source: {
        key: "retail", entity: "Document_ОтчетОРозничныхПродажах", kind: "dated" as const, required: true, floor: "2026-06-01",
        tables: ["document_otchet_o_roznichnyh_prodazhah", "document_otchet_o_roznichnyh_prodazhah_tovary", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"]
      },
      intervals: retailIntervals
    }]
  };
}
