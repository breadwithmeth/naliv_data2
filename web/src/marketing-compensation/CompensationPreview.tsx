import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { MarketingCompensationReport } from "../api";
import { CompensationResults } from "./CompensationResults";
import { CoverageSummary } from "./parts";

export function CompensationPreview({ report, includeIncomplete, open, onClose, opener }: {
  report: MarketingCompensationReport; includeIncomplete: boolean; open: boolean;
  onClose: () => void; opener: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const headingId = useId();
  const [showInactive, setShowInactive] = useState(false);

  useLayoutEffect(() => {
    const surface = dialog.current;
    const viewport = scrollArea.current;
    if (!open || !surface || !viewport) return;
    const { scrollX, scrollY } = window;
    const trigger = opener.current;
    surface.showModal();
    closeButton.current?.focus({ preventScroll: true });
    viewport.scrollTop = scrollTop.current;
    return () => {
      scrollTop.current = viewport.scrollTop;
      surface.close();
      trigger?.focus({ preventScroll: true });
      window.scrollTo(scrollX, scrollY);
    };
  }, [open, opener]);

  return <dialog ref={dialog} className="compensation-dialog" aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClose={(event) => { if (open && !event.currentTarget.open) onClose(); }}>
    <header className="compensation-dialog-header">
      <div><h2 id={headingId}>Компенсации</h2><CoverageSummary coverage={report.coverage} /></div>
      <button ref={closeButton} type="button" className="compensation-button" onClick={onClose}>Закрыть</button>
    </header>
    <div ref={scrollArea} className="compensation-results" role="region" aria-label="Результаты отчёта"
      tabIndex={report.coverage.status !== "unavailable" || report.issues.length ? 0 : undefined}>
      <CompensationResults report={report} showInactive={showInactive} onShowInactiveChange={setShowInactive} includeIncomplete={includeIncomplete} />
    </div>
  </dialog>;
}
