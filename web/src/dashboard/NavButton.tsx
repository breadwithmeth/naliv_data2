import type { ReactNode } from "react";
import type { AppPage } from "./types";
import { pageMeta } from "./workspace";

export function NavButton({ page, currentPage, onSelect, icon }: {
  page: AppPage;
  currentPage: AppPage;
  onSelect: (page: AppPage) => void;
  icon: ReactNode;
}) {
  return <button className={currentPage === page ? "active" : ""} type="button" aria-current={currentPage === page ? "page" : undefined} onClick={() => onSelect(page)}>
    {icon}<span>{pageMeta[page].label}</span>
  </button>;
}
