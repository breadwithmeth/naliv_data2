import type {
  CompensationActivity, CompensationBranch, CompensationCalculationMode, CompensationExcludedDiagnostic, CompensationRow,
  MarketingCompensationReport
} from "./marketing-compensation-types.js";

export type CompensationBasis = {
  title: string;
  priceLabel: string;
  percentageLabel: string;
  priceSource: string;
  percentageSource: string;
};

export const compensationBases: Record<CompensationCalculationMode, CompensationBasis> = {
  "purchase-title": {
    title: "Цена поступления и процент из названия акции",
    priceLabel: "Цена поступления",
    percentageLabel: "Процент из названия акции",
    priceSource: "Поле «Цена» последнего проведённого поступления в этот магазин до движения. Тот же товар, та же характеристика, без пересчёта упаковки.",
    percentageSource: "Однозначный процент из названия акции."
  },
  "retail-rule": {
    title: "Прежний расчёт: розничная цена и процент из правила",
    priceLabel: "Розничная цена до скидки",
    percentageLabel: "Процент из правила скидки",
    priceSource: "Цена до скидки из строки продажи/возврата 1С.",
    percentageSource: "Префикс названия правила скидки 1С."
  }
};

export const salesOnlyLabel = "Продажи без процента";
export const retailFallbackLabel = "Розничная замена";
export const retailFallbackNotice = "Если нет подтверждённой цены поступления, берётся цена последнего поступления в этот же магазин из реплики 1С (сумма / количество); если поступлений в магазин нет совсем, используются розничная цена до скидки и процент из правила 1С.";

// Absence of movement flags alone is not proof: unknown quantities can leave rows.
export function isInactiveCompensationBranch(branch: CompensationBranch): boolean {
  return branch.hasSales === false && branch.hasReturns === false
    && branch.rows.length === 0 && branch.issues.length === 0
    && branch.totals.compensation === 0 && branch.totals.incompleteRows === 0;
}

export function isInactiveCompensationActivity(activity: CompensationActivity): boolean {
  return activity.branches.length > 0
    && activity.branches.every(isInactiveCompensationBranch)
    && activity.issues.length === 0
    && activity.totals.compensation === 0 && activity.totals.incompleteRows === 0;
}

export function isCompleteCompensationRow(row: CompensationRow): boolean {
  return Number.isFinite(row.price) && Number.isFinite(row.discountPct)
    && Number.isFinite(row.unitCompensation) && Number.isFinite(row.quantity)
    && Number.isFinite(row.compensation);
}

export function branchHasCalculatedRows(branch: CompensationBranch): boolean {
  return branch.rows.some(isCompleteCompensationRow);
}

/** A zero subtotal with no calculable rows is an empty sum, not a calculated amount. */
export function calculatedSubtotal(known: number | null, hasCalculatedRows: boolean): number | null {
  return Number.isFinite(known) && (known !== 0 || hasCalculatedRows) ? known : null;
}

export function compensationActivityLabel(activity: CompensationActivity): string {
  return activity.name === activity.key || activity.name === activity.number ? "Акция без названия" : activity.name;
}

export function compensationItemLabel(item: CompensationRow): string {
  return item.name === item.itemKey ? "Товар не определён" : item.name;
}

export type CompensationBlock = { activity: CompensationActivity; branch: CompensationBranch };

/** One activity in one store per block. The table on the site and the Excel sheets list the same blocks. */
export function splitCompensationBlocks(report: MarketingCompensationReport) {
  const calculated: CompensationBlock[] = [], sales: CompensationBlock[] = [], inactive: CompensationBlock[] = [];
  for (const activity of report.activities) {
    const target = activity.salesOnly ? sales : calculated;
    const unresolved = activity.issues.length > 0 || !Number.isFinite(activity.totals.compensation) || activity.totals.incompleteRows > 0
      || (activity.branches.every(isInactiveCompensationBranch) && !isInactiveCompensationActivity(activity));
    for (const branch of activity.branches) (!unresolved && isInactiveCompensationBranch(branch) ? inactive : target).push({ activity, branch });
    // An activity whose stores are unknown still has to be seen, not only counted.
    if (!activity.branches.length && (activity.salesOnly || report.includeIncomplete)) target.push({ activity,
      branch: { key: null, name: "Магазин не определён", rows: [], hasSales: false, hasReturns: false, totals: activity.totals, issues: [] } });
  }
  return { calculated, sales, inactive };
}

export const reviewStatus = "Нужна проверка";
export const uncalculatedStatus = "Нет расчёта";
/** Status of a product row, or of a block without products. */
export function compensationStatus({ activity, branch }: CompensationBlock, item: CompensationRow | null): string {
  const review = activity.issues.length > 0 || branch.issues.length > 0;
  if (activity.salesOnly) return review || !item || item.issues.length ? reviewStatus : "Без компенсации";
  if (item && item.compensation === null) return uncalculatedStatus;
  return review || !item || (!branch.hasSales && !branch.hasReturns) ? reviewStatus : branch.hasSales ? "Рассчитано" : "Возврат";
}

/** A presentation projection only: financial totals and source issues stay authoritative. */
export function projectCompensationReport(
  report: MarketingCompensationReport,
  includeIncomplete = report.includeIncomplete === true
): MarketingCompensationReport {
  if (includeIncomplete) return { ...report, includeIncomplete: true };
  let excludedIncompleteRows = report.excludedIncompleteRows ?? 0;
  let excludedIncompleteBlocks = report.excludedIncompleteBlocks ?? 0;
  const diagnostics: CompensationExcludedDiagnostic[] = [...(report.excludedIncompleteDiagnostics ?? [])];
  const activities: CompensationActivity[] = [];
  for (const activity of report.activities) {
    if (activity.salesOnly) {
      activities.push(activity);
      continue;
    }
    const rowsBefore = excludedIncompleteRows;
    const blocksBefore = excludedIncompleteBlocks;
    const context = {
      key: activity.key, name: activity.name, number: activity.number,
      startsOn: activity.startsOn, endsOn: activity.endsOn, from: activity.from, to: activity.to
    };
    const branches: CompensationBranch[] = [];
    for (const branch of activity.branches) {
      let excludedRows = branch.excludedIncompleteRows ?? 0;
      const rows: CompensationRow[] = [];
      for (const row of branch.rows) {
        if (isCompleteCompensationRow(row)) rows.push(row);
        else {
          excludedIncompleteRows++;
          excludedRows++;
          diagnostics.push({
            activity: context, branch: { key: branch.key, name: branch.name },
            row: { itemKey: row.itemKey, characteristicKey: row.characteristicKey, name: row.name, barcode: row.barcode, from: row.from, to: row.to },
            issues: [{ code: "incomplete_calculation", message: "Строка исключена из финансовых таблиц: нет полного расчёта." }, ...row.issues]
          });
        }
      }
      if (rows.length || (activity.issues.length === 0 && Number.isFinite(activity.totals.compensation)
        && activity.totals.incompleteRows === 0 && isInactiveCompensationBranch(branch))) {
        branches.push(rows.length === branch.rows.length ? branch : { ...branch, rows, excludedIncompleteRows: excludedRows });
      } else {
        excludedIncompleteBlocks++;
        diagnostics.push({
          activity: context, branch: { key: branch.key, name: branch.name },
          issues: [{ code: "incomplete_scope", message: "Блок магазина исключён из финансовых таблиц: нет строк с полным расчётом и подтверждённого отсутствия движений." }, ...branch.issues]
        });
      }
    }
    if (branches.length) {
      const changed = branches.length !== activity.branches.length
        || branches.some((branch, index) => branch !== activity.branches[index]);
      activities.push(changed ? {
        ...activity, branches,
        excludedIncompleteRows: (activity.excludedIncompleteRows ?? 0) + excludedIncompleteRows - rowsBefore,
        excludedIncompleteBlocks: (activity.excludedIncompleteBlocks ?? 0) + excludedIncompleteBlocks - blocksBefore
      } : activity);
    } else {
      if (!activity.branches.length) excludedIncompleteBlocks++;
      diagnostics.push({
        activity: context,
        issues: [{ code: "incomplete_scope", message: "Акция исключена из финансовых таблиц: нет доступных блоков с полным расчётом." }, ...activity.issues]
      });
    }
  }
  return {
    ...report, includeIncomplete: false, activities,
    excludedIncompleteRows, excludedIncompleteBlocks, excludedIncompleteDiagnostics: diagnostics
  };
}
