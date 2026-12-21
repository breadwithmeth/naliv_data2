import { TOTALS_SHOWN } from "./constants";
import type { TotalsStyle, TotalsView } from "./types";

const TOTALS_STORAGE_KEY = "turnover.preview.totals.v1";
const TOTALS_STYLE_KEY = "turnover.preview.totals.style.v1";

export function readTotalsView(): TotalsView {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(TOTALS_STORAGE_KEY) ?? "null");
    if (saved && typeof saved === "object") {
      const view = { ...TOTALS_SHOWN };
      for (const key of Object.keys(view) as (keyof TotalsView)[]) {
        const value = (saved as Record<string, unknown>)[key];
        if (typeof value === "boolean") view[key] = value;
      }
      return view;
    }
  } catch {
    // Unavailable or corrupt storage keeps every total visible.
  }
  return TOTALS_SHOWN;
}

export function writeTotalsView(view: TotalsView) {
  try {
    globalThis.localStorage?.setItem(TOTALS_STORAGE_KEY, JSON.stringify(view));
  } catch {
    // The choice then lasts only for this page.
  }
}

export function readTotalsStyle(): TotalsStyle {
  try {
    return globalThis.localStorage?.getItem(TOTALS_STYLE_KEY) === "blocks" ? "blocks" : "list";
  } catch {
    return "list";
  }
}

export function writeTotalsStyle(style: TotalsStyle) {
  try {
    globalThis.localStorage?.setItem(TOTALS_STYLE_KEY, style);
  } catch {
    // The choice then lasts only for this page.
  }
}
