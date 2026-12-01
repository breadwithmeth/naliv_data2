import { isExcludedTurnoverItem } from "./turnover-exclusions.js";
import type { TurnoverCatalogNode } from "./turnover-presentation.js";
import type { TurnoverCategoryOption } from "./turnover-types.js";

const excludedCategory = /^(?:хоз\s*\.\s*товары\s+и\s+расходники|бар|еда\s*\(\s*кухня\s*\))$/iu;
export const UNKNOWN = "__unknown__";
export const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";
export function cleanKey(value: string | null | undefined) {
  return value?.trim() && value !== EMPTY_GUID && value !== UNKNOWN ? value : null;
}

type ItemReference = TurnoverCatalogNode & { group: string | null };

function buildHierarchy(nodes: readonly TurnoverCatalogNode[], isCategory: (node: TurnoverCatalogNode) => boolean) {
  const categories = new Map<string, TurnoverCatalogNode>();
  const excludedRoots: string[] = [];
  for (const node of nodes) {
    if (!isCategory(node)) continue;
    categories.set(node.key, node);
    if (excludedCategory.test(node.name.trim())) excludedRoots.push(node.key);
  }
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    const parent = cleanKey(node.parent);
    if (!parent || !categories.has(parent)) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(node.key); else children.set(parent, [node.key]);
  }
  const descendants = (roots: Iterable<string>, visible?: ReadonlyMap<string, TurnoverCategoryOption>) => {
    const seen = new Set(roots);
    // A Set iterator visits appended keys, so each parent is processed once even in a cycle.
    for (const key of seen) {
      const next = children.get(key);
      if (next) for (const child of next) {
        // Exclusions follow raw links; selections follow only branches the picker displays.
        if (!visible || !categories.has(child) || visible.get(child)?.parentKey === key) seen.add(child);
      }
    }
    return seen;
  };
  return { categories, descendants, excluded: descendants(excludedRoots) };
}

function categoryOptions(categories: ReadonlyMap<string, TurnoverCatalogNode>, excluded: ReadonlySet<string>) {
  const options = new Map<string, TurnoverCategoryOption>();
  for (const { key, name, parent } of categories.values()) {
    if (excluded.has(key)) continue;
    const parentKey = cleanKey(parent);
    options.set(key, { key, name, parentKey: parentKey && categories.has(parentKey) ? parentKey : null });
  }
  // Retain every choice, but present corrupt cycle members as roots. Incoming branches keep their real parent.
  const resolved = new Set<string>();
  const path = new Map<string, TurnoverCategoryOption>();
  for (const start of options.values()) {
    if (resolved.has(start.key)) continue;
    let option: TurnoverCategoryOption | undefined = start;
    while (option && !resolved.has(option.key) && !path.has(option.key)) {
      path.set(option.key, option);
      option = option.parentKey ? options.get(option.parentKey) : undefined;
    }
    if (option && path.has(option.key)) {
      let inCycle = false;
      for (const member of path.values()) {
        inCycle ||= member.key === option.key;
        if (inCycle) member.parentKey = null;
      }
    }
    for (const key of path.keys()) resolved.add(key);
    path.clear();
  }
  return options;
}

export function buildTurnoverCatalogScope<T extends ItemReference>(sourceItems: readonly T[], groups: readonly TurnoverCatalogNode[]) {
  const folders = buildHierarchy(sourceItems, node => node.folder);
  const productGroups = buildHierarchy(groups, () => true);
  const isExcludedCategory = (key: string) => folders.excluded.has(key) || productGroups.excluded.has(key);
  const categories = categoryOptions(folders.categories, folders.excluded);
  for (const [key, group] of categoryOptions(productGroups.categories, productGroups.excluded)) categories.set(key, group);

  const items = new Map<string, T>();
  const blockedSkuKeys = new Set(productGroups.excluded);
  for (const item of sourceItems) {
    const group = cleanKey(item.group);
    const excluded = isExcludedCategory(item.key) || (group !== null && isExcludedCategory(group))
      || (!item.folder && isExcludedTurnoverItem(item.name));
    if (item.folder || excluded) blockedSkuKeys.add(item.key);
    if (!excluded) items.set(item.key, item);
  }
  function categoryMatcher(keys: readonly string[]) {
    const selectedFolders = folders.descendants(keys.filter(key => folders.categories.has(key) && !isExcludedCategory(key)), categories);
    // An explicit group reference may precede its catalog card. Preserve exact group-key filtering in that case.
    const selectedGroups = productGroups.descendants(keys.filter(key => !isExcludedCategory(key)), categories);
    const includeUnknown = selectedGroups.has(UNKNOWN);
    return (item: T) => {
      const group = cleanKey(item.group);
      return selectedFolders.has(item.key) || (group !== null && selectedGroups.has(group))
        || (includeUnknown && !group && !cleanKey(item.parent));
    };
  }

  return { items, categories, blockedSkuKeys, categoryMatcher, isExcludedCategory };
}
