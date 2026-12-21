import type { ReportDateRange } from "../api";

export type LoadState<T> =
  | { status: "idle"; data?: undefined; error?: undefined }
  | { status: "loading"; data?: T; error?: undefined }
  | { status: "success"; data: T; error?: undefined }
  | { status: "error"; data?: T; error: string };

export type AppPage = "home" | "sales" | "stores" | "stock" | "finance" | "marketing" | "admin";
export type WorkspaceLocation = { page: AppPage; view: string };
export type WorkspaceView = { key: string; label: string };

export type DateRangeValue = Required<Pick<ReportDateRange, "from" | "to">>;
