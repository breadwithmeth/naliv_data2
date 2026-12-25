import type { MarketingCompensationReport } from "../api";
import { legacyNote } from "../../../api/src/lib/legacy-note";
import { periodLabel, unavailableCoverage } from "./format";

export function CoverageSummary({ coverage, announce = false }: { coverage: MarketingCompensationReport["coverage"]; announce?: boolean }) {
  return <div className="compensation-coverage" role={announce ? "status" : undefined}>
    {coverage.status !== "verified" && <p className="compensation-note">Запрошено: {periodLabel(coverage.requestedFrom, coverage.requestedToExclusive)}</p>}
    {coverage.status !== "unavailable" && coverage.from && coverage.toExclusive && <p className="compensation-note">
      <strong>В расчёте: {periodLabel(coverage.from, coverage.toExclusive)}</strong>
    </p>}
    {coverage.legacyBefore && <p className="compensation-note">{legacyNote(coverage.legacyBefore)}</p>}
    {coverage.status === "partial" && <p className="compensation-note">В расчёт вошли только эти дни.</p>}
    {coverage.status === "unavailable" && <p className="compensation-note">{unavailableCoverage}</p>}
  </div>;
}
