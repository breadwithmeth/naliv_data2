import { buildTurnoverCatalogScope, cleanKey, UNKNOWN } from "./turnover-catalog.js";
import type { MonthSource, MonthStore } from "./turnover-month-domain.js";
import type { MonthFilters } from "./turnover-month-types.js";
import type { TurnoverCatalogNode } from "./turnover-presentation.js";
import { buildPhysicalStoreIndex } from "./turnover-stores.js";

export type MonthSourceCard = TurnoverCatalogNode & {
  article: string | null; code: string | null; brand: string | null; group: string | null; unitKey: string | null;
};
export type MonthSourceStore = { key: string; name: string; priceKind: string | null };
export type MonthSourceSelection = {
  cards: ReadonlyMap<string, MonthSourceCard>; blockedSkuKeys: ReadonlySet<string>;
  stores: MonthStore[]; donorStores: MonthStore[]; kinds: MonthSource["kinds"];
  candidateSkuKeys: (selected?: string) => string[] | undefined;
  warehouse: string | undefined; excludeZero: boolean;
};

export function selectMonthSources(raw: {
  cards: MonthSourceCard[]; groups: TurnoverCatalogNode[]; stores: MonthSourceStore[]; active: string[];
  kinds: { key: string; name: string | null }[];
}, filters?: MonthFilters): MonthSourceSelection {
  const catalog = buildTurnoverCatalogScope(raw.cards, raw.groups);
  const directory = buildPhysicalStoreIndex(raw.stores, new Set(raw.active));
  const requested = new Set(filters?.store.map(key => directory.bySource.get(key) ?? key));
  const stores: MonthStore[] = [], donorStores: MonthStore[] = [];
  const assignedKinds = new Set<string>();
  for (const row of raw.stores) {
    const physical = directory.byKey.get(directory.bySource.get(row.key)!)!;
    const selected = requested.size ? requested.has(physical.key) : filters?.storeScope === "all" || physical.retailActive;
    if (!selected && !physical.retailActive) continue;
    const street = physical.name.indexOf(" ул.");
    const store = { ...row, priceKind: cleanKey(row.priceKind), physical: physical.key, label: physical.name,
      city: physical.name.startsWith("г.") && street >= 0 ? physical.name.slice(0, street) : null };
    if (store.priceKind) assignedKinds.add(store.priceKind);
    if (selected) stores.push(store);
    if (physical.retailActive) donorStores.push(store);
  }
  // Approved November-only evidence: source purchase assignments are authoritative
  // and the relevant currency is confirmed as KZT rather than inferred from a GUID.
  const kinds = raw.kinds.filter(k => assignedKinds.has(k.key)).map(k => ({ key: k.key, name: k.name ?? k.key, procurement: true, currency: "KZT" }));

  const category = filters?.category.length ? catalog.categoryMatcher(filters.category) : undefined;
  const brand = filters?.brand, search = filters?.search?.toLocaleLowerCase("ru");
  const catalogFiltered = !!(category || brand || search);
  function matches(card: MonthSourceCard) {
    if (category && !category(card) || brand && (cleanKey(card.brand) ?? UNKNOWN) !== brand) return false;
    // Match the regular report's catalog fields in Node; PostgreSQL's C collation does not fold Cyrillic case.
    return !search || card.name.toLocaleLowerCase("ru").includes(search) || card.article?.toLocaleLowerCase("ru").includes(search)
      || card.code?.toLocaleLowerCase("ru").includes(search) || card.key.toLocaleLowerCase("ru").includes(search);
  }

  function candidateSkuKeys(selected?: string): string[] | undefined {
    if (selected && filters?.sku && selected !== filters.sku) return [];
    const exact = selected ?? filters?.sku;
    if (exact) {
      if (catalog.blockedSkuKeys.has(exact)) return [];
      const card = catalog.items.get(exact);
      return !catalogFiltered || (card && matches(card)) ? [exact] : [];
    }
    if (!catalogFiltered) return undefined; // Unfiltered source-only SKU keys remain valid.
    const keys: string[] = [];
    for (const card of catalog.items.values()) if (!catalog.blockedSkuKeys.has(card.key) && matches(card)) keys.push(card.key);
    return keys;
  }
  return { cards: catalog.items, blockedSkuKeys: catalog.blockedSkuKeys, stores, donorStores, kinds,
    candidateSkuKeys, warehouse: filters?.warehouse, excludeZero: filters?.excludeZero === true };
}
