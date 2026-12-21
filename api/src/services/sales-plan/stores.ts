// Stores of different legal entities (ИП) at one address are one store for planning.

/** Part of the name from "г." on (city and street), without case, spaces or dots; null when there is no address. */
export function addressKey(name: string): string | null {
  const at = name.search(/г\./i);
  if (at < 0) return null;
  const address = name.slice(at).toLowerCase().replace(/[\s.]+/g, "");
  return address.length > 2 ? address : null;
}

const owner = (name: string) => { const at = name.search(/г\./i); return (at < 0 ? name : name.slice(0, at)).trim(); };
const address = (name: string) => { const at = name.search(/г\./i); return at < 0 ? name : name.slice(at).trim(); };

export type StoreGroup = { key: string; name: string; members: string[] };

/**
 * Groups store keys by address. The key of a group is its member with the highest weight (recent sales),
 * so a plan entered for it stays attached to the store that is actually selling.
 */
export function groupStores(names: ReadonlyMap<string, string>, weight: (key: string) => number): Map<string, StoreGroup> {
  const byAddress = new Map<string, string[]>();
  const result = new Map<string, StoreGroup>();
  for (const [key, name] of names) {
    const address = addressKey(name);
    if (address === null) { result.set(key, { key, name, members: [key] }); continue; }
    const list = byAddress.get(address); if (list) list.push(key); else byAddress.set(address, [key]);
  }
  for (const members of byAddress.values()) {
    members.sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
    const main = members[0]!;
    const owners = [...new Set(members.map((key) => owner(names.get(key)!)).filter(Boolean))];
    const name = members.length === 1 ? names.get(main)! : `${owners.join(" + ")} ${address(names.get(main)!)}`.trim();
    const group = { key: main, name, members };
    for (const key of members) result.set(key, group);
  }
  return result;
}
