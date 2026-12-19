import type { MarketingCompensationRequest } from "../../../api/src/services/marketing-compensation-types";
export type {
  CompensationActivity, CompensationActivityOption, CompensationBranch, CompensationCalculationMode, CompensationIssue,
  CompensationRow, CompensationTotals, MarketingCompensationReport, MarketingCompensationRequest
} from "../../../api/src/services/marketing-compensation-types";
export type {
  TurnoverChange, TurnoverDailyRow, TurnoverGroup, TurnoverMode, TurnoverNorms,
  TurnoverOption, TurnoverOptions, TurnoverPolicy, TurnoverPreview, TurnoverPreviewRow,
  TurnoverProfile, TurnoverRecommendation, TurnoverReport, TurnoverRequest, TurnoverRisk,
  TurnoverRow, TurnoverRowDetail, TurnoverSales, TurnoverSort, TurnoverTransfer, TurnoverWindow
} from "../../../api/src/services/turnover-types";


export type User = {
  email: string;
  role: "admin" | "marketing";
};

export type DbTable = {
  name: string;
  kind: string;
  estimatedRows: number | null;
  totalBytes: number;
};

export type DataGroupKey =
  | "documents"
  | "documentLines"
  | "catalogs"
  | "balances"
  | "other";

export type DataGroup = {
  key: DataGroupKey;
  tableCount: number;
  estimatedRows: number | null;
  totalBytes: number;
  columnCount: number;
  numericColumnCount: number;
  temporalColumnCount: number;
  sampleTables: string[];
};

export type DbColumn = {
  name: string;
  dataType: string;
  nullable: boolean;
  isNumeric: boolean;
  isTemporal: boolean;
  isText: boolean;
};

export type Overview = {
  schema: string;
  tableCount: number;
  estimatedRows: number | null;
  totalBytes: number;
  columnCount: number;
  numericColumnCount: number;
  temporalColumnCount: number;
  largestTables: DbTable[];
  tables: DbTable[];
  dataGroups: DataGroup[];
  serviceFieldCoverage: Array<{
    name: string;
    tableCount: number;
  }>;
  storage: {
    databaseBytes: number;
    sourceHeapBytes: number;
    sourceIndexBytes: number;
    sourceToastBytes: number;
    otherBytes: number;
    targetBytes: number;
    withinTarget: boolean;
    layoutVersion: number | null;
    compactionActive: boolean;
    measuredAtUtc: string;
  };
  provenance: {
    available: boolean;
    relationCount: number;
    resourceCount: number;
  };
};

export type TableProfile = {
  table?: DbTable;
  columns: DbColumn[];
  sources: Array<{ sourceEntity: string; resourceTemplate: string }>;
  sampleRows: Record<string, unknown>[];
  numericSummaries: Array<{
    column: string;
    min: unknown;
    max: unknown;
    avg: number | null;
    filled: number;
  }>;
  temporalSummaries: Array<{
    column: string;
    min: string | null;
    max: string | null;
    filled: number;
  }>;
  topValues: Array<{
    column: string;
    values: Array<{ value: string | null; count: number }>;
  }>;
};

export type SyncRunChunk = {
  kind: string;
  start: string;
  end_exclusive: string;
  documents_only: boolean;
  exit_code: number;
  rows_read: number | null;
  rows_written: number | null;
  seconds: number | null;
};

export type SyncRun = {
  id: number;
  started_at: string | null;
  finished_at: string | null;
  status: string | null;
  exit_code: number | null;
  mode: string | null;
  error_class: string | null;
  range_start: string | null;
  range_end_exclusive: string | null;
  chunks_planned: number | null;
  chunks_completed: number | null;
  lookback_days: number | null;
  catchup_chunk_days: number | null;
  checkpoint_before: string | null;
  checkpoint_after: string | null;
  coverage_started_at: string | null;
  rows_read: number | null;
  rows_written: number | null;
  skipped_entities: number | null;
  restricted_optional_entities: number | null;
  deep_reread_status: string | null;
  deep_reread_month: string | null;
  duration_seconds: number | null;
  command: string | null;
  per_chunk: SyncRunChunk[];
  sync_source_sha256: string | null;
  log_file: string | null;
  metrics_file: string | null;
  log_tail: string | null;
};

export type SyncTableFreshness = {
  group: string;
  table: string;
  rows: number;
  changes: number;
  lastChangeUtc: string | null;
  ageHours: number | null;
  unchangedForOverTwoDays: boolean;
};

export type SyncSchedulerStatus = {
  status: string | null;
  updatedAtUtc: string | null;
  serviceStartedAt: string | null;
  lastDecision: string | null;
  lastReason: string | null;
  lastDecisionAt: string | null;
  lastDetail: string | null;
  nextBypassAllowedAt: string | null;
  nextRunAt: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  timezone: string | null;
  runOnStartup: boolean | null;
  ignoreWindow: boolean | null;
  minIntervalHours: number | null;
  heartbeatSeconds: number | null;
  syncSourceSha256: string | null;
  logTail: string | null;
};

export type ReloadCoverage = {
  status: "verified" | "partial" | "unavailable";
  requestedFrom: string;
  requestedToExclusive: string;
  verifiedThrough: string | null;
  reason: "reloading" | "before_horizon" | "open_period" | null;
};

export type ReloadReadiness = {
  status: "needs_preparation" | "reloading" | "paused_capacity" | "blocked" | "ready";
  from: string | null;
  toExclusive: string | null;
  completedJobs: number;
  totalJobs: number;
  sources: Array<{
    table: string;
    status: "missing" | "empty" | "partial" | "verified" | "unavailable";
    verifiedThrough: string | null;
  }>;
  databaseBytes: number;
  pauseAtBytes: number;
};

export type SyncHealth = {
  available: boolean;
  unavailableReason: string | null;
  generatedAtUtc: string;
  staleAfterHours: number;
  schema: string;
  latest: SyncRun | null;
  runs: SyncRun[];
  scheduler: SyncSchedulerStatus | null;
  schedulerUnavailableReason: string | null;
  groups: Array<{ title: string; tables: SyncTableFreshness[] }>;
  reloadReadiness: ReloadReadiness;
};

export type TimeSeriesPoint = {
  bucket: string;
  metric: number;
};

export type SalesPeriod = "day" | "week" | "month";

export type ReportDateRange = {
  from?: string;
  to?: string;
};

// Dashboard filters use inclusive dates; the wrappers convert the end exactly once.
export type MarketingCompensationFilters = Required<ReportDateRange> & Pick<MarketingCompensationRequest, "activityKey" | "includeIncomplete" | "calculationMode">;
export type MarketingCompensationWorkbookFilters = MarketingCompensationFilters & { acceptedPeriod?: { from: string; toExclusive: string } };

export type ReportRequest = ReportDateRange & {
  period: SalesPeriod;
  storeLimit?: number;
};


// Unlike ReportDateRange, these dates already describe a half-open API window.
export type YearComparisonRequest = {
  from: string;
  to: string;
  cohort: "observed" | "custom";
  comparableStore?: string[];
};

export type PresentationReportRequest = Pick<YearComparisonRequest, "from" | "to"> & {
  monthFrom: string;
  monthTo: string;
  city?: string[];
};
