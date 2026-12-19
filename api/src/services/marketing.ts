import { ReloadIncompleteError, type ReloadReadinessState } from "./reload-readiness.js";
import { attributionTableNames } from "./marketing/shared.js";

export type { MarketingParams, MarketingPromotionItem, MarketingPromotionStore, MarketingPromotion, MarketingStore, MarketingReport } from "./marketing/shared.js";
export { getMarketingReport } from "./marketing/report.js";

export function requireMarketingAttribution(readiness: ReloadReadinessState): void {
  const pending = readiness.sources.filter(({ table, status }) =>
    attributionTableNames.has(table) && status !== "verified" && status !== "empty");
  if (pending.length) throw new ReloadIncompleteError({ ...readiness, sources: pending }, "all");
}
