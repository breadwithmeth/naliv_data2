import type { ReportTransfer } from "../api";
import type { CompensationCalculationMode } from "../api";

export type LoadResult<T> = { status: "success"; data: T } | { status: "error"; error: string };
export type DownloadState = { status: "loading"; transfer: ReportTransfer }
  | { status: "success" | "error"; message: string };
export type ReportSettings = {
  includeIncomplete: boolean;
  calculationMode: CompensationCalculationMode;
};
