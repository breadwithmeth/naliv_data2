export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const QUERY_COMMENT = "naliv:query:compact-v1";
export const INGEST_COMMENT = "naliv:ingest:compact-v1";

export type IdentityKind = "reference" | "child-expression" | "dimensions";
export interface StorageContract {
  layoutVersion: number;
  targetDatabaseBytes: number;
  tables: Record<string, { columns: string[]; identity: { kind: IdentityKind; columns: string[] } }>;
}
export interface IndexSpec {
  name: string;
  table: string;
  keys: string;
  predicate: string | null;
  include: string[];
  optional: boolean;
}
export interface RequiredIngestIndex {
  table: string;
  name: string;
  identityKind: IdentityKind;
  columns: string[];
  nullsNotDistinct: boolean;
}
export interface IndexManifest {
  manifestVersion: 1;
  indexes: IndexSpec[];
  retiredNames: string[];
  retiredIndexes: IndexSpec[];
  requiredIngestIndexes: RequiredIngestIndex[];
}
export interface IndexSnapshot {
  oid: string;
  tableOid: string;
  name: string;
  table: string;
  definition: string;
  keys: string[];
  include: string[];
  predicate: string | null;
  unique: boolean;
  nullsNotDistinct: boolean;
  valid: boolean;
  ready: boolean;
  primary: boolean;
  method: string;
  constraintOid: string | null;
  comment: string | null;
  owner: string;
  columnTypes?: Record<string, string>;
}

// Query indexes belong here; natural identities belong to the canonical ingestion
// contract. Do not restore broad covering indexes over the compact heaps.
export const queryDefinitions: Array<[string, string, string, string?, string?]> = [
  ["analytics_check_date_idx", "document_chek_kkm", "date", "deletion_mark IS NOT TRUE AND posted = TRUE"],
  ["analytics_check_parent_idx", "document_chek_kkm_tovary", '"_parent_ref_key"'],
  ["analytics_retail_parent_idx", "document_otchet_o_roznichnyh_prodazhah_tovary", '"_parent_ref_key"'],
  ["analytics_purchase_parent_idx", "document_postuplenie_tovarov_tovary", '"_parent_ref_key"'],
  ["analytics_retail_date_idx", "document_otchet_o_roznichnyh_prodazhah", "date"],
  ["analytics_retail_return_parent_idx", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary", '"_parent_ref_key"'],
  ["analytics_purchase_date_idx", "document_postuplenie_tovarov", "date", "deletion_mark IS NOT TRUE AND posted = TRUE", "ref_key"],
  ["analytics_cost_date_idx", "document_ustanovka_sebestoimosti", "date", "deletion_mark IS NOT TRUE AND posted = TRUE", "ref_key, magazin_key"],
  ["analytics_cost_parent_idx", "document_ustanovka_sebestoimosti_tovary", '"_parent_ref_key"', undefined, "nomenklatura_key, tsena, _parent_line_index"],
  ["analytics_live_store_cost_idx", "information_register_sebestoimost_nomenklatury_record_type", "magazin_key, nomenklatura_key, period DESC, line_number DESC", "active IS NOT FALSE AND nullif(magazin_key, '') IS NOT NULL AND nomenklatura_key IS NOT NULL AND tsena > 0", "tsena"],
  ["analytics_supplier_order_date_idx", "document_zakaz_postavschiku", "date"],
  ["analytics_supplier_stage_parent_idx", "document_zakaz_postavschiku_etapy_oplat", '"_parent_ref_key"'],
  ["analytics_supplier_stage_due_idx", "document_zakaz_postavschiku_etapy_oplat", "data_platezha"],
  ["analytics_purchase_order_date_idx", "document_postuplenie_tovarov", "zakaz_postavschiku_key, date", "deletion_mark IS NOT TRUE AND posted = TRUE", "summa_dokumenta"],
  ["turnover_retail_item_parent_idx", "document_otchet_o_roznichnyh_prodazhah_tovary", 'nomenklatura_key, "_parent_ref_key"'],
  ["turnover_return_item_parent_idx", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary", 'nomenklatura_key, "_parent_ref_key"', undefined, "sklad_key, harakteristika_key, kolichestvo, summa"],
  ["turnover_retail_header_date_idx", "document_otchet_o_roznichnyh_prodazhah", "date", "posted = TRUE AND deletion_mark IS NOT TRUE", "ref_key, magazin_key"],
  ["turnover_stock_period_idx", "accumulation_register_tovary_na_skladah_balance", "balance_period"],
  ["turnover_cost_item_store_period_idx", "information_register_sebestoimost_nomenklatury_record_type", "nomenklatura_key, magazin_key, period DESC, line_number DESC", "active IS NOT FALSE", "harakteristika_key, tsena"],
  ["turnover_cost_item_parent_idx", "document_ustanovka_sebestoimosti_tovary", 'nomenklatura_key, "_parent_ref_key"', undefined, "harakteristika_key, tsena, _parent_line_index"],
  ["turnover_purchase_item_idx", "document_postuplenie_tovarov_tovary", "nomenklatura_key"],
  ["turnover_price_item_idx", "document_ustanovka_tsen_nomenklatury_tovary", "nomenklatura_key"],
  ["turnover_price_item_kind_idx", "document_ustanovka_tsen_nomenklatury_tovary", "nomenklatura_key, vid_tseny_key"],
  ["turnover_recount_item_idx", "document_pereschet_tovarov_tovary", "nomenklatura_key"],
  ["turnover_barcode_item_parent_idx", "document_chek_kkm_tovary", 'nomenklatura_key, "_parent_ref_key"', "nullif(trim(shtrihkod), '') IS NOT NULL", "shtrihkod"],
  ["turnover_order_item_parent_idx", "document_zakaz_postavschiku_tovary", 'nomenklatura_key, "_parent_ref_key"', undefined, "kolichestvo"],
  ["turnover_open_order_ref_idx", "document_zakaz_postavschiku", "ref_key", "posted = TRUE AND deletion_mark IS NOT TRUE AND zakryt IS NOT TRUE", "date, magazin_key, sklad_key, data_postupleniya"],
  ["analytics_writeoff_date_idx", "document_spisanie_tovarov", "date"],
  ["analytics_writeoff_parent_idx", "document_spisanie_tovarov_tovary", '"_parent_ref_key"'],
  ["analytics_surplus_date_idx", "document_oprihodovanie_tovarov", "date"],
  ["analytics_surplus_parent_idx", "document_oprihodovanie_tovarov_tovary", '"_parent_ref_key"'],
  ["analytics_revision_date_idx", "document_pereschet_tovarov", "date"],
  ["analytics_revision_parent_idx", "document_pereschet_tovarov_tovary", '"_parent_ref_key"']
];
const optionalTables: Record<string, true> = {
  document_zakaz_postavschiku_etapy_oplat: true,
  document_spisanie_tovarov_tovary: true,
  document_oprihodovanie_tovarov_tovary: true,
  document_pereschet_tovarov_tovary: true
};
// Only these captured predecessor definitions may be retired. A known name on
// an unrelated relation, a constraint or an unrelated UNIQUE index is not ours.
export const retiredDefinitions: Array<[string, string, string, string?, string?]> = [
  ["analytics_warehouse_ref_idx", "catalog_sklady", "ref_key"],
  ["analytics_supplier_order_ref_idx", "document_zakaz_postavschiku", "ref_key"],
  ["analytics_retail_parent_cover_idx", "document_otchet_o_roznichnyh_prodazhah_tovary", '"_parent_ref_key"', undefined, "nomenklatura_key, kolichestvo, summa, tsena, summa_nds"],
  ["analytics_balance_period_idx", "accumulation_register_tovary_na_skladah_balance", "balance_period"],
  ["turnover_stock_item_period_idx", "accumulation_register_tovary_na_skladah_balance", "nomenklatura_key, balance_period, sklad_key", undefined, "harakteristika_key, kolichestvo_balance"],
  ["turnover_stock_positive_idx", "accumulation_register_tovary_na_skladah_balance", "nomenklatura_key, balance_period", "kolichestvo_balance > 0", "sklad_key, harakteristika_key"],
  ["analytics_retail_ref_idx", "document_otchet_o_roznichnyh_prodazhah", "ref_key"],
  ["analytics_purchase_ref_idx", "document_postuplenie_tovarov", "ref_key"],
  ["analytics_product_ref_idx", "catalog_nomenklatura", "ref_key"],
  ["analytics_store_ref_idx", "catalog_magaziny", "ref_key"],
  ["turnover_check_header_ref_idx", "document_chek_kkm", "ref_key", "posted = TRUE AND deletion_mark IS NOT TRUE", "date"]
];

export function toSpec([name, table, keys, predicate, include]: typeof queryDefinitions[number]): IndexSpec {
  return { name, table, keys, predicate: predicate ?? null, include: include?.split(",").map((column) => column.trim()) ?? [], optional: optionalTables[table] === true };
}
