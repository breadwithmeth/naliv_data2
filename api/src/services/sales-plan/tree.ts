// Turns per-item sales into the nomenclature group tree of the plan: every node's plan is the store plan
// multiplied by the node's share of the store's sales (equal to child-of-parent shares multiplied down the tree).

export type CatalogEntry = { key: string; name: string; parent: string | null; folder: boolean };
/** `revenue` and `qty` are the base month (gives the shares); `actual` is the planned month's fact. */
export type ItemSales = { item: string; revenue: number; qty: number; actual?: number };
/** `share` is of the whole store, `parentShare` of the group one level up (of the store for top groups). */
export type GroupNode = { key: string; name: string; depth: number; folder: boolean; revenue: number; qty: number; share: number; parentShare: number;
  /** Part of the plan of the group one level up. Differs from `parentShare` for items: only active ones are planned. */
  planShare: number; plan: number; actual: number };

const EMPTY = "00000000-0000-0000-0000-000000000000";
export const NO_GROUP = "__no_group__";

/**
 * A group is split between its active items only while they make at least this part of its sales. Below it the
 * normative stock is simply not filled in (draught beer of the brewery) and a few items would get the whole plan.
 */
export const MIN_ACTIVE_SHARE = 0.1;

/** Outermost catalog group of an item; null when it has none. */
export function topGroup(catalog: ReadonlyMap<string, CatalogEntry>, item: string): string | null {
  const seen = new Set<string>([item]);
  let top: string | null = null;
  for (let parent = catalog.get(item)?.parent; parent && parent !== EMPTY && !seen.has(parent) && catalog.has(parent); parent = catalog.get(parent)!.parent) { seen.add(parent); top = parent; }
  return top;
}

/**
 * Groups keep their share of sales. The plan of a group's own items goes to the `active` ones (with normative stock) in
 * proportion to their sales; null plans every item.
 */
export function buildGroupTree(catalog: ReadonlyMap<string, CatalogEntry>, sales: readonly ItemSales[], plan: number, active: { has(item: string): boolean } | null = null): GroupNode[] {
  const total = sales.reduce((sum, s) => sum + s.revenue, 0);
  type Node = { key: string; name: string; folder: boolean; revenue: number; qty: number; actual: number; children: Map<string, Node> };
  const root: Node = { key: "", name: "", folder: true, revenue: 0, qty: 0, actual: 0, children: new Map() };
  const node = (parent: Node, key: string, name: string, folder: boolean) => {
    let child = parent.children.get(key);
    if (!child) { child = { key, name, folder, revenue: 0, qty: 0, actual: 0, children: new Map() }; parent.children.set(key, child); }
    return child;
  };
  const add = (to: Node, sale: ItemSales) => { to.revenue += sale.revenue; to.qty += sale.qty; to.actual += sale.actual ?? 0; };
  for (const sale of sales) {
    const entry = catalog.get(sale.item);
    // Ancestors of the item, outermost first; a cycle in the catalog ends the walk.
    const chain: CatalogEntry[] = [];
    const seen = new Set<string>([sale.item]);
    for (let parent = entry?.parent; parent && parent !== EMPTY && !seen.has(parent); ) {
      const group = catalog.get(parent);
      if (!group) break;
      seen.add(parent); chain.unshift(group); parent = group.parent;
    }
    let at = root;
    if (!chain.length) at = node(at, NO_GROUP, "Без группы", true);
    for (const group of chain) { at = node(at, group.key, group.name, true); add(at, sale); }
    if (!chain.length) add(at, sale);
    const leaf = node(at, sale.item, entry?.name ?? "Без названия", false);
    add(leaf, sale);
  }
  const out: GroupNode[] = [];
  const walk = (parent: Node, depth: number, parentRevenue: number, parentPlan: number) => {
    const children = [...parent.children.values()].sort((a, b) => b.revenue - a.revenue || b.actual - a.actual || a.name.localeCompare(b.name, "ru"));
    const own = children.filter((c) => !c.folder);
    const sold = own.reduce((sum, c) => sum + c.revenue, 0);
    const planned = active ? own.reduce((sum, c) => active.has(c.key) ? sum + c.revenue : sum, 0) : sold;
    const scale = planned > 0 && planned >= sold * MIN_ACTIVE_SHARE ? sold / planned : 0;
    for (const child of children) {
      const parentShare = parentRevenue > 0 ? child.revenue / parentRevenue : 0;
      const planShare = child.folder ? parentShare : !active || active.has(child.key) ? parentShare * scale : 0;
      const share = total > 0 ? child.revenue / total : 0;
      out.push({ key: child.key, name: child.name, depth, folder: child.folder, revenue: child.revenue, qty: child.qty, share, parentShare, planShare, plan: parentPlan * planShare, actual: child.actual });
      walk(child, depth + 1, child.revenue, parentPlan * planShare);
    }
  };
  walk(root, 0, total, plan);
  return out;
}
