import { useId, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { CompensationIssue, CompensationTotals, MarketingCompensationReport } from "../api";
import { formatNumber } from "../format";
import { branchHasCalculatedRows, calculatedSubtotal } from "../../../api/src/services/marketing-compensation-presentation";
import { legacyNote } from "../../../api/src/lib/legacy-note";
import { money, noAmount, periodLabel, unavailableCoverage } from "./format";
import { isIncomplete } from "./status";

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

export function Issues({ issues, label }: { issues: CompensationIssue[]; label: string }) {
  if (!issues.length) return null;
  return <details className="compensation-issues">
    <summary>{label} ({formatNumber(issues.length)})</summary>
    <ul>{issues.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}</ul>
  </details>;
}

export function Totals({ report, filtered }: { report: MarketingCompensationReport; filtered: boolean }) {
  const { totals, activities } = report;
  const partial = isIncomplete(totals) || filtered;
  const amount = partial ? calculatedSubtotal(totals.knownCompensation,
    totals.knownCompensation === 0 && activities.some(activity => activity.branches.some(branchHasCalculatedRows))) : totals.compensation;
  const missingRows = Math.max(totals.incompleteRows, report.excludedIncompleteRows ?? 0);
  return <div className="compensation-total-block">
    <dl className="compensation-totals">
      <div><dt>{partial ? "Рассчитанная часть" : "Итого компенсация"}</dt><dd>{money(amount ?? 0)}</dd></div>
    </dl>
    {partial && <p className="compensation-note">
      {amount === null ? `${noAmount}. ` : ""}
      {missingRows > 0 ? `Строк без расчёта: ${formatNumber(missingRows)}. ` : ""}
      {report.excludedIncompleteBlocks ? `Скрыто блоков: ${formatNumber(report.excludedIncompleteBlocks)}. ` : ""}
      Причины — в подробностях отчёта.
    </p>}
    {partial && amount === null && missingRows > 0 && report.calculationMode === "purchase-title" &&
      <p className="compensation-note">Можно отдельно проверить розничный расчёт, переключив режим.</p>}
  </div>;
}

export function ScopeTotal({ totals, status, hasCalculatedRows, filtered = false }: {
  totals: CompensationTotals; status: string; hasCalculatedRows: boolean; filtered?: boolean;
}) {
  const partial = isIncomplete(totals) || filtered;
  const amount = partial ? calculatedSubtotal(totals.knownCompensation, hasCalculatedRows) : totals.compensation;
  return <div className="compensation-scope-total">
    <p className="compensation-line-total">{money(amount ?? 0)}</p>
    <p className="compensation-note">{partial ? amount === null ? noAmount : "Рассчитанная часть" : status}</p>
  </div>;
}

export type Disclosure = { id: string; expanded: boolean; visited: boolean; toggle: () => void };

export function useDisclosure(): Disclosure {
  const id = useId();
  const [state, setState] = useState<"unopened" | "open" | "closed">("unopened");
  return {
    id, expanded: state === "open", visited: state !== "unopened",
    toggle: () => setState((previous) => previous === "open" ? "closed" : "open")
  };
}

export function DisclosureButton({ label, disclosure }: { label: string; disclosure: Disclosure }) {
  const Icon = disclosure.expanded ? ChevronDown : ChevronRight;
  return <button type="button" className="compensation-disclosure" aria-expanded={disclosure.expanded}
    aria-controls={disclosure.id} onClick={disclosure.toggle}>
    <Icon size={16} aria-hidden="true" /><span>{label}</span>
  </button>;
}
