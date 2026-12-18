import { D, decimalAmount, multiplyTurnoverAmounts, type Decimal } from "./turnover-decimal.js";
export type PriceStore = { key: string; name: string; physical: string; label: string; city: string | null; priceKind: string | null };
export type PriceKind = { key: string; name: string; procurement: boolean; currency: string | null };
export type PriceFact = { sku: string; variant: string | null; store: string | null; priority: number | null; at: string; price: string | null;
  source: "accounting-register" | "accounting-document" | "purchase-list" | "purchase-assigned" | "recount"; document: string | null; line: number | null;
  kind?: string | null; package?: string | null; currency?: string | null; currencyEvidence?: (string | null)[] };
export type PriceRecount = PriceFact & { quantities: [string | null, string | null]; amounts: [string | null, string | null] };
export type PriceFacts = { prices: PriceFact[]; recounts: PriceRecount[] };
export type PricePoint = { value: Decimal | null; source: string; at: string; document: string | null; line: number | null; kind?: string | null; scope?: "store" | "city" | "network" | null };
type Point = PricePoint;
const acceptedCurrencies: Record<string, true> = { kzt: true, "398": true, "тенге": true, "казахстанскийтенге": true, "казахстанский тенге": true };
const positive = (value: string | null | undefined) => { const n = decimalAmount(value); return n?.gt(0) ? n : null; };
const stamp = (value: string) => value.replace("T", " ").replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
const key = (...parts: (string | number | null)[]) => JSON.stringify(parts);
const compare = (a: string | null | undefined, b: string | null | undefined) => (a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0;
function provenance(a: Point, b: Point) { return compare(a.kind, b.kind) || compare(a.document, b.document) || (a.line ?? 0) - (b.line ?? 0); }
function locate(points: Point[] | undefined, at: string, inclusive: boolean) {
  if (!points) return null;
  let lo = 0, hi = points.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (points[mid]!.at < at || inclusive && points[mid]!.at === at) lo = mid + 1; else hi = mid; }
  return lo ? points[lo - 1]! : null;
}
function put(map: Map<string, Point[]>, identity: string, point: Point) { const rows = map.get(identity); if (rows) rows.push(point); else map.set(identity, [point]); }
function procurementValue(row: PriceFact, kind: PriceKind | undefined) {
  if (!kind?.procurement || row.package !== "") return null;
  const currencies = [row.currency, kind.currency, ...(row.currencyEvidence ?? [])].filter((c): c is string => !!c?.trim()).map(c => c.trim().toLocaleLowerCase("ru"));
  return currencies.length && currencies.every(c => acceptedCurrencies[c] === true) ? positive(row.price) : null;
}
function recountValue(row: PriceRecount) {
  const p = positive(row.price);
  if (!p || row.package !== "") return null;
  let confirmed = false;
  for (let i = 0; i < 2; i++) {
    const q = decimalAmount(row.quantities[i]), amount = decimalAmount(row.amounts[i]);
    if (!q || !amount || !multiplyTurnoverAmounts(q, p).toDecimalPlaces(2, D.ROUND_HALF_UP).eq(amount)) return null;
    confirmed ||= q.gt(0);
  }
  return confirmed ? p : null;
}
export class Valuation {
  private accounting = new Map<string, Point[]>();
  private estimates = new Map<string, Point[]>();
  private latestAssigned = new Map<string, Point>();
  private assigned: Set<string>;
  private donorKinds: Set<string>;
  private donors: PriceStore[];
  private stores: Map<string, PriceStore>;
  private kinds: Map<string, PriceKind>;
  private cache = new Map<string, Point | null>();
  /**
   * @param stores  raw outlets whose facts are valued
   * @param donors  every retail outlet that may lend a procurement price; never narrowed by the report selection
   * @param cutoff  procurement price documents dated before this timestamp may supply an estimate
   */
  constructor(stores: PriceStore[], donors: PriceStore[], kinds: PriceKind[], facts: PriceFacts, private cutoff: string) {
    this.stores = new Map(stores.map(r => [r.key, r]));
    this.kinds = new Map(kinds.map(r => [r.key, r]));
    this.donors = donors;
    this.donorKinds = new Set(this.donors.map(r => r.priceKind).filter((k): k is string => !!k && this.kinds.get(k)?.procurement === true));
    this.assigned = new Set(this.donorKinds);
    for (const store of stores) if (store.priceKind && this.kinds.get(store.priceKind)?.procurement) this.assigned.add(store.priceKind);
    for (const row of facts.prices) {
      const at = stamp(row.at);
      if (row.priority !== null) {
        put(this.accounting, key(row.priority, row.store, row.sku, row.variant), { value: positive(row.price), source: row.source, at, document: row.document, line: row.line });
        continue;
      }
      const kind = row.kind ? this.kinds.get(row.kind) : undefined;
      if (!kind || !this.assigned.has(kind.key) || at >= this.cutoff) continue;
      const point: Point = { value: procurementValue(row, kind), source: "purchase-assigned", at, document: row.document, line: row.line, kind: kind.name };
      const identity = key(kind.key, row.sku, row.variant), previous = this.latestAssigned.get(identity);
      if (!previous || at > previous.at) this.latestAssigned.set(identity, point);
      else if (at === previous.at) {
        if (previous.source === "ambiguous" || !sameValue(previous.value, point.value)) this.latestAssigned.set(identity, { value: null, source: "ambiguous", at, document: null, line: null });
        else if (provenance(point, previous) < 0) this.latestAssigned.set(identity, point);
      }
      // A historical local assigned price retains its actual effective date.
      if (row.package === "" || row.package == null) for (const store of stores) if (store.priceKind === kind.key)
        put(this.estimates, key(store.key, row.sku, row.variant), { ...point, source: "purchase-list" });
    }
    for (const row of facts.recounts) if (row.package === "" || row.package == null)
      put(this.estimates, key(row.store, row.sku, row.variant), { value: recountValue(row), source: "recount", at: stamp(row.at), document: row.document, line: row.line });
    for (const points of this.accounting.values()) points.sort((a, b) => compare(a.at, b.at) || (a.line ?? 0) - (b.line ?? 0) || compare(a.document, b.document)
      || Number(a.value === null) - Number(b.value === null) || (a.value && b.value ? a.value.comparedTo(b.value) : 0));
    for (const [identity, points] of this.estimates) {
      points.sort((a, b) => compare(a.at, b.at) || Number(a.source !== "recount") - Number(b.source !== "recount") || provenance(a, b));
      const deduplicated: Point[] = [];
      for (const p of points) {
        const previous = deduplicated.at(-1);
        if (previous?.at === p.at) { if (!sameValue(previous.value, p.value)) deduplicated[deduplicated.length - 1] = { value: null, source: "ambiguous", at: p.at, document: null, line: null }; }
        else deduplicated.push(p);
      }
      this.estimates.set(identity, deduplicated);
    }
  }
  private assignedPrice(store: string, sku: string, variant: string) {
    const identity = key(store, sku, variant);
    if (this.cache.has(identity)) return this.cache.get(identity)!;
    const original = this.stores.get(store);
    const cityKinds = new Set(this.donors.filter(r => original?.city && r.city === original.city).map(r => r.priceKind).filter((k): k is string => !!k && this.donorKinds.has(k)));
    const tiers: ["store" | "city" | "network", Iterable<string>][] = [["store", original?.priceKind && this.assigned.has(original.priceKind) ? [original.priceKind] : []], ["city", cityKinds], ["network", this.donorKinds]];
    let chosen: Point | null = null;
    for (const [scope, kinds] of tiers) {
      const candidates = [...kinds].map(k => this.latestAssigned.get(key(k, sku, variant))).filter((p): p is Point => !!p);
      if (!candidates.length) continue;
      const latest = candidates.reduce((at, p) => p.at > at ? p.at : at, "");
      if (candidates.some(p => p.at === latest && p.source === "ambiguous")) break;
      const valid = candidates.filter(p => p.value !== null);
      if (!valid.length) continue;
      const time = valid.reduce((at, p) => p.at > at ? p.at : at, "");
      const winners = valid.filter(p => p.at === time).sort(provenance);
      if (winners.some(p => !sameValue(p.value, winners[0]!.value))) break;
      chosen = { ...winners[0]!, scope }; break;
    }
    this.cache.set(identity, chosen); return chosen;
  }
  get(store: string, sku: string, variant: string | null, rawAt: string, inclusive: boolean): Point | null {
    if (sku === "__unknown__" || variant === null) return null;
    const at = stamp(rawAt);
    for (const [priority, raw] of [[0, store], [1, store], [2, null]] as const) {
      const point = locate(this.accounting.get(key(priority, raw, sku, variant)), at, inclusive);
      if (point) { if (point.value !== null) return point; break; }
    }
    const assigned = this.assignedPrice(store, sku, variant);
    if (assigned?.scope === "store") return assigned;
    // The store's own dated quotes and recounts outrank a price lent by another city or the network.
    const historical = locate(this.estimates.get(key(store, sku, variant)), at, inclusive);
    const unidentified = locate(this.estimates.get(key(store, sku, null)), at, inclusive);
    if (historical?.value && !(unidentified && unidentified.at >= historical.at)) return historical;
    return assigned ?? null;
  }
}
function sameValue(a: Decimal | null, b: Decimal | null) { return a === null || b === null ? a === b : a.eq(b); }
