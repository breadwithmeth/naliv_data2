import { z } from "zod";
import { isStandardTurnoverLayout } from "../turnover-domain.js";
import { ZERO_AMOUNT, addTurnoverAmounts, decimalAmount, type Decimal } from "../turnover-decimal.js";
import { type PhysicalStoreIndex } from "../turnover-stores.js";
import { idleWindowVerdict, previousCalendarWindows } from "../turnover-scope-totals.js";
import { evaluateCoverage, type ReloadReadinessState } from "../reload-readiness.js";
import { historyFor, type HistoryReadiness } from "../legacy-history.js";
import { cleanKey, UNKNOWN } from "../turnover-catalog.js";
import type { TurnoverIdleWindows } from "../turnover-types.js";
import { shiftDate, dayCount, turnoverQuerySchema } from "./schema.js";
import { type SourceContext, type CatalogSkuScope, type SourceClient, type NormalizedTurnoverRequest } from "./types.js";
import { table, pairKey, type IdleWindowSource, idleWindowSourceQuery, queryPacket } from "./sources.js";

export const CERTIFIED_TURNOVER_TABLES = [
  "document_otchet_o_roznichnyh_prodazhah", "document_chek_kkm", "accumulation_register_tovary_na_skladah_balance"
] as const;

/**
 * Exclusive end of the contiguous history certified for every turnover input, or
 * null without a ready ledger. Stock certified through D means closing snapshots
 * up to Balance(D), which is exactly the snapshot an exclusive end D needs.
 */
export function certifiedTurnoverEnd(readiness: ReloadReadinessState): string | null {
  if (readiness.status !== "ready") return null;
  const ends = CERTIFIED_TURNOVER_TABLES.map((table) => readiness.sources.find((source) => source.table === table)?.verifiedThrough ?? null);
  return ends.some((end) => end === null) ? null : ends.sort()[0]!;
}

// Require coverage of the retained goods parts, not just the document
// headers. The supplier receipt ledger uses its table name as the source key.
export const IDLE_STOCK_SOURCES = [
  { key: "retail", entity: "Document_ОтчетОРозничныхПродажах", tables: [
    "document_otchet_o_roznichnyh_prodazhah", "document_otchet_o_roznichnyh_prodazhah_tovary",
    "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"
  ] },
  { key: "receipts", entity: "Document_ЧекККМ", tables: ["document_chek_kkm", "document_chek_kkm_tovary"] },
  { key: "document_postuplenie_tovarov", entity: "Document_ПоступлениеТоваров",
    tables: ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"] }
] as const;

export type IdleActivity = { byStore: Map<string | null, Set<string | null>>; network: Set<string | null> };

export const supplierReceiptSource = IDLE_STOCK_SOURCES[2];
export function sourcesVerified(readiness: ReloadReadinessState, sources: readonly (typeof IDLE_STOCK_SOURCES)[number][], period: { from: Date; to: Date }) {
  return sources.every(({ key, entity, tables }) => {
    const ledger = readiness.coverageSources.find(({ source }) => source.key === key)?.source;
    return ledger?.entity === entity && ledger.kind === "dated" && !ledger.unavailable
      && tables.every((table) => ledger.tables.includes(table))
      && evaluateCoverage(readiness, key, period).status === "verified";
  });
}

/**
 * Conflicting store/warehouse references never pick one outlet and manufacture a zero at the other.
 * A wholly unresolved location may belong to any selected store; an unresolved SKU may match any item.
 */
export function indexIdleActivity(tuples: SourceContext["idleStockActivity"], storeIndex: PhysicalStoreIndex, selectedStoreKeys: ReadonlySet<string>): IdleActivity {
  const activity: IdleActivity = { byStore: new Map(), network: new Set() };
  const record = (store: string | null, sku: string | null) => {
    if (store !== null && !selectedStoreKeys.has(store)) return;
    const recorded = activity.byStore.get(store);
    if (recorded) recorded.add(sku); else activity.byStore.set(store, new Set([sku]));
    activity.network.add(sku);
  };
  for (const [rawSku, header, warehouse] of tuples) {
    const sku = cleanKey(rawSku);
    const headerStore = storeIndex.bySource.get(cleanKey(header) ?? UNKNOWN);
    const warehouseStore = storeIndex.bySource.get(cleanKey(warehouse) ?? UNKNOWN);
    record(headerStore ?? warehouseStore ?? null, sku);
    if (headerStore && warehouseStore && headerStore !== warehouseStore) record(warehouseStore, sku);
  }
  return activity;
}

export type IdleWindowState = { snapshot: boolean; closing: Map<string, Decimal | null>; activity: IdleActivity; unreportedStores: Set<string> };
export type IdleWindows = {
  windows: TurnoverIdleWindows;
  /** Prior-window ТБД of one observed position: true / false, or null when it cannot be proven. */
  verdict(window: keyof TurnoverIdleWindows, store: string, sku: string): boolean | null;
};

/** Certifies the previous calendar month and quarter and reads their evidence with a single query. */
export async function loadIdleWindows(
  db: SourceClient, readiness: HistoryReadiness, params: NormalizedTurnoverRequest, storeIndex: PhysicalStoreIndex,
  selectedStoreKeys: ReadonlySet<string>, catalogSkus: CatalogSkuScope, sourceStoreKeys: string[]
): Promise<IdleWindows> {
  const ranges = previousCalendarWindows(params.from);
  const keys = ["month", "quarter"] as const;
  const verified = keys.map(key => sourcesVerified(readiness, IDLE_STOCK_SOURCES, { from: new Date(ranges[key].from), to: new Date(ranges[key].to) }));
  const queried = keys.filter((_, index) => verified[index]);
  const states = new Map<string, IdleWindowState>();
  if (queried.length && sourceStoreKeys.length && catalogSkus.selected?.length !== 0) {
    const periods = queried.map(key => ranges[key]);
    const history = historyFor(readiness, periods.map(({ from }) => from).sort()[0]!);
    const packets = await queryPacket<IdleWindowSource[]>(db, idleWindowSourceQuery(params, catalogSkus, sourceStoreKeys, periods, history));
    queried.forEach((windowKey, index) => {
      const packet = packets[index]!;
      const closing = new Map<string, Decimal | null>();
      for (const [store, sku, quantity] of packet.stock) {
        const key = pairKey(storeIndex.bySource.get(store) ?? store, sku);
        const value = decimalAmount(quantity);
        closing.set(key, closing.has(key) ? addTurnoverAmounts(closing.get(key)!, value) : value);
      }
      const reported = new Map<string, Set<string>>();
      for (const [sourceStore, date] of packet.salesDays) {
        const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
        const days = reported.get(store);
        if (days) days.add(date); else reported.set(store, new Set([date]));
      }
      // A shop day with cheques but no retail report may be an unclosed shift: its sales are unknown, not zero.
      const unreportedStores = new Set<string>();
      for (const [sourceStore, date] of packet.receiptDays) {
        const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
        if (!reported.get(store)?.has(date)) unreportedStores.add(store);
      }
      states.set(windowKey, { snapshot: packet.snapshot, closing, unreportedStores,
        activity: indexIdleActivity(packet.activity, storeIndex, selectedStoreKeys) });
    });
  }
  const window = (key: keyof TurnoverIdleWindows) => ({ ...ranges[key], certified: states.get(key)?.snapshot === true });
  return {
    windows: { month: window("month"), quarter: window("quarter") },
    verdict(key, store, sku) {
      const state = states.get(key);
      const byStore = state?.activity.byStore;
      const unassigned = byStore?.get(null), local = byStore?.get(store);
      return idleWindowVerdict({
        certified: state !== undefined, snapshot: state?.snapshot === true,
        closing: state?.snapshot ? state.closing.has(pairKey(store, sku)) ? state.closing.get(pairKey(store, sku))! : ZERO_AMOUNT : null,
        active: !!(unassigned?.has(null) || unassigned?.has(sku) || local?.has(null) || local?.has(sku)),
        unreportedDays: state?.unreportedStores.has(store) === true
      });
    }
  };
}

export function resolveTurnoverPeriod(
  query: z.output<typeof turnoverQuerySchema>, readiness: ReloadReadinessState
): { params: NormalizedTurnoverRequest; requestedTo: string | null } {
  // Only an automatically derived comparison can follow a shortened period.
  const certifiedEnd = certifiedTurnoverEnd(readiness);
  const standardLayout = isStandardTurnoverLayout(query);
  const to = certifiedEnd && query.to > certifiedEnd && !query.comparisonTo
    && dayCount(query.from, certifiedEnd) >= (standardLayout ? 2 : 1) ? certifiedEnd : query.to;
  return {
    params: {
      ...query, to,
      comparisonFrom: query.comparisonFrom ?? shiftDate(query.from, -dayCount(query.from, to)),
      comparisonTo: query.comparisonTo ?? query.from
    },
    requestedTo: to === query.to ? null : query.to
  };
}
