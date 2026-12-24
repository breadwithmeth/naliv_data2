// Purchase plan and gross profit by item (sheet "Лист3" of the workbook):
//   group plan x item's share of the group's sold pieces -> money -> whole pieces at the retail price -> sales, purchase, profit.
import type { CatalogEntry } from "./tree.js";
import { NO_GROUP, topGroup } from "./tree.js";

export type ItemPrices = { buy: number | null; retail: number | null };
export type PurchaseItem = {
  key: string; name: string; group: string; sold: number; share: number; target: number;
  buy: number | null; retail: number | null; units: number | null;
  sales: number; cost: number; profit: number; normative: number | null;
};
export type PurchaseGroup = { key: string; name: string; plan: number; sales: number; cost: number; profit: number; /** Items sold but left out: no retail or purchase price. */ unpriced: number; unpricedTarget: number;
  /** Items sold but not planned: no "Нормативный запас" checkbox. */ inactive: number };
export type PurchasePlan = { groups: PurchaseGroup[]; items: PurchaseItem[]; sales: number; cost: number; profit: number };

/** Whole pieces; a plan below half a piece stays a fraction, as in the workbook, so rare expensive items do not inflate the total. */
export const planUnits = (target: number, retail: number) => Math.round(target / retail) || target / retail;

/** Only `active` items (with the "Нормативный запас" checkbox) are planned, null plans all; `normative` is shown next to them. */
export function purchasePlan(
  catalog: ReadonlyMap<string, CatalogEntry>, groupPlans: readonly { key: string; name: string; plan: number }[],
  sold: ReadonlyMap<string, number>, prices: ReadonlyMap<string, ItemPrices>, active: { has(item: string): boolean } | null, normative: ReadonlyMap<string, number> | null
): PurchasePlan {
  const byGroup = new Map<string, [string, number][]>();
  for (const [item, qty] of sold) {
    if (!(qty > 0)) continue;
    const key = topGroup(catalog, item) ?? NO_GROUP;
    const list = byGroup.get(key); if (list) list.push([item, qty]); else byGroup.set(key, [[item, qty]]);
  }
  const items: PurchaseItem[] = [];
  const groups = groupPlans.filter((g) => g.plan > 0).map((group): PurchaseGroup => {
    const sums = (list: readonly [string, number][]) => list.reduce((sum, [, qty]) => sum + qty, 0);
    const all = byGroup.get(group.key) ?? [];
    const list = all.filter(([key]) => !active || active.has(key));
    const total = sums(list);
    const out: PurchaseGroup = { ...group, sales: 0, cost: 0, profit: 0, unpriced: 0, unpricedTarget: 0, inactive: all.length - list.length };
    for (const [key, qty] of list.sort((a, b) => b[1] - a[1])) {
      const share = qty / total, target = group.plan * share;
      const { buy, retail } = prices.get(key) ?? { buy: null, retail: null };
      const priced = !!buy && !!retail;
      const units = priced ? planUnits(target, retail) : null;
      const sales = units ? units * retail! : 0, cost = units ? units * buy! : 0;
      if (!priced) { out.unpriced++; out.unpricedTarget += target; }
      out.sales += sales; out.cost += cost;
      items.push({ key, name: catalog.get(key)?.name ?? "Без названия", group: group.key, sold: qty, share, target, buy, retail, units, sales, cost, profit: sales - cost, normative: normative?.get(key) ?? null });
    }
    out.profit = out.sales - out.cost;
    return out;
  });
  const sum = (pick: (g: PurchaseGroup) => number) => groups.reduce((total, g) => total + pick(g), 0);
  return { groups, items, sales: sum((g) => g.sales), cost: sum((g) => g.cost), profit: sum((g) => g.profit) };
}

/** Normative stock of Маркса 7: loaded apart from the synced catalog. */
export const MARKSA_COLUMN = "normativnyy_zapas_karaganda_marksa";

/** Catalog column with the store's normative stock, by address; null when 1C has none. */
export function normativeColumn(storeName: string): string | null {
  const name = storeName.toLowerCase();
  const columns: [RegExp, string][] = [
    [/анет-баба/, "normativnyy_zapas_astana"], [/бекхожина/, "normativnyy_zapas_usolka"], [/сатпаева/, "normativnyy_zapas_satpaeva"],
    [/горького/, "normativnyy_zapas_gorkogo"], [/толстого/, "normativnyy_zapas_tolstogo"], [/шахтеров/, "normativnyy_zapas_karaganda_shahter"],
    [/пивоварня/, "normativnyy_zapas_karagandinskiy_pivzavod"], [/бухар жырау/, "normativnyy_zapas_karaganda_buhar_zhyrau"],
    [/мира 104/, "normativnyy_zapas_temirtau_mira104"], [/мира 86/, "normativnyy_zapas_temirtau_mira86"], [/гоголя 57/, "normativnyy_zapas_karaganda"],
    [/маркса/, MARKSA_COLUMN]
  ];
  return columns.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}
