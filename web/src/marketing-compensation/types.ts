import type { ReportTransfer } from "../api";
import type { CompensationCalculationMode, ReportDateRange } from "../api";

export type InclusiveDateRange = Required<Pick<ReportDateRange, "from" | "to">>;
export type LoadResult<T> = { status: "success"; data: T } | { status: "error"; error: string };
export type DownloadState = { status: "loading"; transfer: ReportTransfer }
  | { status: "success" | "error"; message: string };
export type ReportSettings = {
  includeIncomplete: boolean;
  calculationMode: CompensationCalculationMode;
};
