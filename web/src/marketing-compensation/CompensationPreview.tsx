import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { MarketingCompensationReport } from "../api";
import { CompensationResults } from "./CompensationResults";

export function CompensationPreview({ report, includeIncomplete, open, onClose, opener, excel }: {
  report: MarketingCompensationReport; includeIncomplete: boolean; open: boolean;
  onClose: () => void; opener: RefObject<HTMLButtonElement | null>; excel: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scrollTop = useRef(0);
  const headingId = useId();

  useLayoutEffect(() => {
    const surface = dialog.current;
    if (!open || !surface) return;
    const { scrollX, scrollY } = window;
    const trigger = opener.current;
    const viewport = () => surface.querySelector(".compensation-report-scroll");
    surface.showModal();
    closeButton.current?.focus({ preventScroll: true });
    viewport()?.scrollTo({ top: scrollTop.current });
    return () => {
      scrollTop.current = viewport()?.scrollTop ?? 0;
      surface.close();
      trigger?.focus({ preventScroll: true });
      window.scrollTo(scrollX, scrollY);
    };
  }, [open, opener]);

  return <dialog ref={dialog} className="compensation-dialog" aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClose={(event) => { if (open && !event.currentTarget.open) onClose(); }}>
    <CompensationResults report={report} includeIncomplete={includeIncomplete} headingId={headingId}
      actions={<>{excel}<button ref={closeButton} type="button" className="compensation-button" onClick={onClose}>Закрыть</button></>} />
  </dialog>;
}
