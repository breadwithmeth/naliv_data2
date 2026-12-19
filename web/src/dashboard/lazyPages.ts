import { lazy } from "react";

// Page-level screens load on demand, so the first paint does not pay for every report.
export const MarketingCompensation = lazy(() => import("../MarketingCompensation").then((m) => ({ default: m.MarketingCompensation })));
export const OwnerHome = lazy(() => import("./workspaces").then((m) => ({ default: m.OwnerHome })));
export const SalesWorkspace = lazy(() => import("./workspaces").then((m) => ({ default: m.SalesWorkspace })));
export const FinanceWorkspace = lazy(() => import("./workspaces").then((m) => ({ default: m.FinanceWorkspace })));
export const StoresWorkspace = lazy(() => import("./workspaces").then((m) => ({ default: m.StoresWorkspace })));
export const StockWorkspace = lazy(() => import("./workspaces").then((m) => ({ default: m.StockWorkspace })));
export const DecisionCenter = lazy(() => import("./workspaces").then((m) => ({ default: m.DecisionCenter })));
export const ManagementDashboard = lazy(() => import("./ManagementDashboard").then((m) => ({ default: m.ManagementDashboard })));
export const ManagementSettingsPanel = lazy(() => import("./ManagementSettingsPanel").then((m) => ({ default: m.ManagementSettingsPanel })));
export const MarketingReports = lazy(() => import("./MarketingReports").then((m) => ({ default: m.MarketingReports })));
export const TableDetail = lazy(() => import("./TableDetail").then((m) => ({ default: m.TableDetail })));
export const SyncPanel = lazy(() => import("./SyncPanel").then((m) => ({ default: m.SyncPanel })));
