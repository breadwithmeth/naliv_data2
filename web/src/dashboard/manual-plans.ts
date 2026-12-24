/** Manual store plans per month, kept in this browser so that a refresh or another month does not lose them. */
export type ManualPlans = Record<string, number>;
const KEY = "naliv.sales-plan.manual";

function readAll(): Record<string, ManualPlans> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, ManualPlans> : {};
  } catch { return {}; }
}

export function readManualPlans(month: string): ManualPlans {
  return Object.fromEntries(Object.entries(readAll()[month] ?? {}).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0));
}

export function saveManualPlans(month: string, plans: ManualPlans) {
  const all = readAll();
  if (Object.keys(plans).length) all[month] = plans; else delete all[month];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private window: the plans live until the page is closed */ }
}

/** Typed amounts over the plans already applied: an emptied field removes the manual plan, an unreadable one changes nothing. */
export function mergeManualPlans(applied: ManualPlans, draft: Record<string, string>): ManualPlans {
  const next = { ...applied };
  for (const [key, text] of Object.entries(draft)) {
    const clean = text.replace(/\s/g, "").replace(",", "."), value = Number(clean);
    if (clean === "") delete next[key];
    else if (Number.isFinite(value) && value >= 0) next[key] = value;
  }
  return next;
}
