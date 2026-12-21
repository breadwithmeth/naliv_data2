// Turns per-item sales into the nomenclature group tree of the plan: every node's plan is the store plan
// multiplied by the node's share of the store's sales (equal to child-of-parent shares multiplied down the tree).

export type CatalogEntry = { key: string; name: string; parent: string | null; folder: boolean };
export type ItemSales = { item: string; revenue: number; qty: number };
export type GroupNode = { key: string; name: string; depth: number; folder: boolean; revenue: number; qty: number; share: number; plan: number };

const EMPTY = "00000000-0000-0000-0000-000000000000";
export const NO_GROUP = "__no_group__";

export function buildGroupTree(catalog: ReadonlyMap<string, CatalogEntry>, sales: readonly ItemSales[], plan: number): GroupNode[] {
  const total = sales.reduce((sum, s) => sum + s.revenue, 0);
  type Node = { key: string; name: string; folder: boolean; revenue: number; qty: number; children: Map<string, Node> };
  const root: Node = { key: "", name: "", folder: true, revenue: 0, qty: 0, children: new Map() };
  const node = (parent: Node, key: string, name: string, folder: boolean) => {
    let child = parent.children.get(key);
    if (!child) { child = { key, name, folder, revenue: 0, qty: 0, children: new Map() }; parent.children.set(key, child); }
    return child;
  };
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
    for (const group of chain) { at = node(at, group.key, group.name, true); at.revenue += sale.revenue; at.qty += sale.qty; }
    if (!chain.length) { at.revenue += sale.revenue; at.qty += sale.qty; }
    const leaf = node(at, sale.item, entry?.name ?? "Без названия", false);
    leaf.revenue += sale.revenue; leaf.qty += sale.qty;
  }
  const out: GroupNode[] = [];
  const walk = (parent: Node, depth: number) => {
    const children = [...parent.children.values()].sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name, "ru"));
    for (const child of children) {
      const share = total > 0 ? child.revenue / total : 0;
      out.push({ key: child.key, name: child.name, depth, folder: child.folder, revenue: child.revenue, qty: child.qty, share, plan: plan * share });
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
