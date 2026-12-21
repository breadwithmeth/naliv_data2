// Independent audit of the promotion attribution behind the marketing report.
//
// The service attributes a retail line to a promotion in one scan using a
// row_number() dedupe plus `group by grouping sets`. This script recomputes the
// same decision with a different mechanism — the segment composition is parsed
// by PostgreSQL instead of JavaScript, the per-line match is a lateral
// `order by ... limit 1` instead of a window function, and the promotion totals
// come from a plain `group by` — then diffs both sides. A mistake in either
// implementation shows up as a named mismatch instead of a plausible number.
//
// Usage:
//   npx tsx api/src/scripts/verify-promo-attribution.ts \
//     [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--out=verify-out] \
//     [--tolerance=0.25] [--lines=2000]
//
// Outputs: <out>/attribution-lines.csv (per-line decision),
//          <out>/attribution-summary.json (both sides, mismatches, verdict),
//          <out>/near-miss-lines.json (lines just outside the tolerance).
// Exit code is non-zero when the two sides disagree.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "./verify-promo-attribution/args.js";
import { computeMismatches } from "./verify-promo-attribution/compare.js";
import { writeOutputsAndReport } from "./verify-promo-attribution/output.js";
import { createLoaders } from "./verify-promo-attribution/queries.js";

const args = parseArgs(process.argv.slice(2));

// The service memoises its rule set for REPORT_CACHE_TTL_SECONDS and config
// parses the environment when it is imported, so the cache must be disabled
// before the modules below load — a static import would freeze both.
process.env.REPORT_CACHE_TTL_SECONDS = "0";

const { config } = await import("../config.js");
const { prisma } = await import("../prisma.js");
const { getMarketingReport } = await import("../services/marketing.js");

const schema = `"${config.PGSCHEMA.replaceAll('"', '""')}"`;

const { loadPerPromotion, loadTotals, loadLines, loadPeriodPromotionCount, loadNearMisses } = createLoaders(prisma, schema, args);

const outDir = resolve(args.out);
mkdirSync(outDir, { recursive: true });

const [perPromotion, totals, lines, nearMisses, periodPromotionCount, report] = await Promise.all([
  loadPerPromotion(),
  loadTotals(),
  loadLines(),
  loadNearMisses(),
  loadPeriodPromotionCount(),
  getMarketingReport({ period: "day", from: args.from, to: args.to })
]);

const mismatches = computeMismatches(perPromotion, totals, periodPromotionCount, report);
writeOutputsAndReport(args, outDir, perPromotion, totals, lines, nearMisses, periodPromotionCount, report, mismatches);

await prisma.$disconnect();
process.exitCode = mismatches.length === 0 ? 0 : 1;
