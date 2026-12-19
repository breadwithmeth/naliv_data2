import type { CompensationActivity, CompensationBranch, CompensationTotals } from "../api";
import { isInactiveCompensationActivity, isInactiveCompensationBranch } from "../../../api/src/services/marketing-compensation-presentation";

export function isIncomplete(totals: Pick<CompensationTotals, "compensation" | "incompleteRows">): boolean {
  return !Number.isFinite(totals.compensation) || totals.incompleteRows > 0;
}

export function branchStatus(branch: CompensationBranch): string {
  if (isIncomplete(branch.totals)) return "См. подробности";
  if (isInactiveCompensationBranch(branch)) return "Без движений";
  if (!branch.hasSales && !branch.hasReturns) return "См. подробности";
  return !branch.hasSales && branch.hasReturns ? "Только возвраты / корректировки" : "Рассчитано";
}

export function activityStatus(activity: CompensationActivity): string {
  if (isIncomplete(activity.totals) || !activity.branches.length || activity.issues.length
    || activity.branches.some((branch) => branchStatus(branch) === "См. подробности")) return "См. подробности";
  if (isInactiveCompensationActivity(activity)) return "Без движений";
  return !activity.branches.some((branch) => branch.hasSales) && activity.branches.some((branch) => branch.hasReturns)
    ? "Только возвраты / корректировки" : "Рассчитано";
}
