import { Prisma } from "@prisma/client";
import { ReportUnavailableError } from "../lib/http.js";
import type { MonthAmount, MonthMetrics, MonthDay, MonthCoverage, MonthEvidence, MonthRow, MonthFilters, MonthStoreSkuRow, TurnoverMonthItem, TurnoverMonthReport } from "./turnover-month-types.js";

export const MONTH_FROM = "2026-11-01", MONTH_TO = "2026-12-01", MONTH_CUTOFF = "2026-12-03 00:00:00";
export const DEFAULT_MONTH_FILTERS: MonthFilters = { store: [], category: [], storeScope: "retail", excludeZero: false, includeIncomplete: false, splitByStore: false };
// Isolated precision: never change the application's shared Decimal constructor.
const D = Prisma.Decimal.clone({ precision: 28, rounding: Prisma.Decimal.ROUND_HALF_EVEN });
type Decimal = Prisma.Decimal;
const zero = () => new D(0);
export type MonthCard = { key: string; name: string; article: string | null; group: string | null; unit: string | null; unitKey: string | null };
export type MonthStore = { key: string; name: string; physical: string; label: string; city: string | null; priceKind: string | null };
export type MonthPrice = { sku: string; variant: string | null; store: string | null; priority: number | null; at: string; price: string | null;
  source: "accounting-register" | "accounting-document" | "purchase-list" | "purchase-month" | "recount"; document: string | null; line: number | null;
  kind?: string | null; package?: string | null; currency?: string | null; currencyEvidence?: (string | null)[] };
export type MonthRecount = MonthPrice & { quantities: [string | null, string | null]; amounts: [string | null, string | null] };
export type MonthStock = { at: string; store: string; sku: string; variant: string | null; quantity: string | null };
export type MonthSale = { at: string; store: string; sku: string; variant: string | null; saleQty: string | null; returnQty: string | null; gross: string | null; refund: string | null };
export type MonthPurchase = { at: string; store: string; sku: string; quantity: string | null; amount: string | null };
export type MonthFacts = { stock: MonthStock[]; sales: MonthSale[]; purchases: MonthPurchase[]; prices: MonthPrice[]; recounts: MonthRecount[]; activeSkus?: string[] };
export type MonthSource = { generation: string; cards: MonthCard[]; stores: MonthStore[]; donorStores?: MonthStore[];
  kinds: { key: string; name: string; procurement: boolean; currency: string | null }[];
  snapshots: string[]; coverage: MonthCoverage; batches: (sku?: string) => AsyncIterable<MonthFacts> };
export type MonthRead = <T>(consume: (source: MonthSource) => Promise<T>, filters?: MonthFilters) => Promise<T>;
export const MONTH_DATES = Array.from({ length: 31 }, (_, i) => i === 30 ? MONTH_TO : `2026-11-${String(i + 1).padStart(2, "0")}`);
const dayIndex = new Map(MONTH_DATES.map((date, index) => [date, index]));
const acceptedCurrencies: Record<string, true> = { kzt: true, "398": true, "тенге": true, "казахстанскийтенге": true, "казахстанский тенге": true };
function number(value: string | null | undefined): Decimal | null {
  if (value === null || value === undefined || value === "") return null;
  try { const n = new D(value); return n.isFinite() ? n : null; } catch { return null; }
}
const positive = (value: string | null | undefined) => { const n = number(value); return n?.gt(0) ? n : null; };
const text = (value: Decimal) => value.toFixed();
const stamp = (value: string) => value.replace("T", " ").replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
const key = (...parts: (string | number | null)[]) => JSON.stringify(parts);
type Point = { value: Decimal | null; source: string; at: string; document: string | null; line: number | null; kind?: string | null; scope?: "store" | "city" | "network" | null };
const compare = (a: string | null | undefined, b: string | null | undefined) => (a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0;
function provenance(a: Point, b: Point) { return compare(a.kind, b.kind) || compare(a.document, b.document) || (a.line ?? 0) - (b.line ?? 0); }
function locate(points: Point[] | undefined, at: string, inclusive: boolean) {
  if (!points) return null;
  let lo = 0, hi = points.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (points[mid]!.at < at || inclusive && points[mid]!.at === at) lo = mid + 1; else hi = mid; }
  return lo ? points[lo - 1]! : null;
}
function put(map: Map<string, Point[]>, identity: string, point: Point) { const rows = map.get(identity); if (rows) rows.push(point); else map.set(identity, [point]); }
function procurementValue(row: MonthPrice, kind: MonthSource["kinds"][number] | undefined) {
  if (!kind?.procurement || row.package !== "") return null;
  const currencies = [row.currency, kind.currency, ...(row.currencyEvidence ?? [])].filter((c): c is string => !!c?.trim()).map(c => c.trim().toLocaleLowerCase("ru"));
  return currencies.length && currencies.every(c => acceptedCurrencies[c] === true) ? positive(row.price) : null;
}
function recountValue(row: MonthRecount) {
  const p = positive(row.price);
  if (!p || row.package !== "") return null;
  let confirmed = false;
  for (let i = 0; i < 2; i++) {
    const q = number(row.quantities[i]), amount = number(row.amounts[i]);
    if (!q || !amount || !q.mul(p).toDecimalPlaces(2, D.ROUND_HALF_UP).eq(amount)) return null;
    confirmed ||= q.gt(0);
  }
  return confirmed ? p : null;
}
class Valuation {
  private accounting = new Map<string, Point[]>();
  private estimates = new Map<string, Point[]>();
  private monthly = new Map<string, Point>();
  private assigned: Set<string>;
  private donorKinds: Set<string>;
  private donors: MonthStore[];
  private stores: Map<string, MonthStore>;
  private kinds: Map<string, MonthSource["kinds"][number]>;
  private cache = new Map<string, Point | null>();
  constructor(source: MonthSource, facts: MonthFacts) {
    this.stores = new Map(source.stores.map(r => [r.key, r]));
    this.kinds = new Map(source.kinds.map(r => [r.key, r]));
    this.donors = source.donorStores ?? source.stores;
    this.donorKinds = new Set(this.donors.map(r => r.priceKind).filter((k): k is string => !!k && this.kinds.get(k)?.procurement === true));
    this.assigned = new Set(this.donorKinds);
    for (const store of source.stores) if (store.priceKind && this.kinds.get(store.priceKind)?.procurement) this.assigned.add(store.priceKind);
    for (const row of facts.prices) {
      const at = stamp(row.at);
      if (row.priority !== null) {
        put(this.accounting, key(row.priority, row.store, row.sku, row.variant), { value: positive(row.price), source: row.source, at, document: row.document, line: row.line });
        continue;
      }
      const kind = row.kind ? this.kinds.get(row.kind) : undefined;
      if (!kind || !this.assigned.has(kind.key) || at >= MONTH_CUTOFF) continue;
      const point: Point = { value: procurementValue(row, kind), source: "purchase-month", at, document: row.document, line: row.line, kind: kind.name };
      const identity = key(kind.key, row.sku, row.variant), previous = this.monthly.get(identity);
      if (!previous || at > previous.at) this.monthly.set(identity, point);
      else if (at === previous.at) {
        if (previous.source === "ambiguous" || !sameValue(previous.value, point.value)) this.monthly.set(identity, { value: null, source: "ambiguous", at, document: null, line: null });
        else if (provenance(point, previous) < 0) this.monthly.set(identity, point);
      }
      // A historical local assigned price retains its actual effective date.
      if (row.package === "" || row.package == null) for (const store of source.stores) if (store.priceKind === kind.key)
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
  private monthlyPrice(store: string, sku: string, variant: string) {
    const identity = key(store, sku, variant);
    if (this.cache.has(identity)) return this.cache.get(identity)!;
    const original = this.stores.get(store);
    const cityKinds = new Set(this.donors.filter(r => original?.city && r.city === original.city).map(r => r.priceKind).filter((k): k is string => !!k && this.donorKinds.has(k)));
    const tiers: ["store" | "city" | "network", Iterable<string>][] = [["store", original?.priceKind && this.assigned.has(original.priceKind) ? [original.priceKind] : []], ["city", cityKinds], ["network", this.donorKinds]];
    let chosen: Point | null = null;
    for (const [scope, kinds] of tiers) {
      const candidates = [...kinds].map(k => this.monthly.get(key(k, sku, variant))).filter((p): p is Point => !!p);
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
    const month = this.monthlyPrice(store, sku, variant);
    if (month) return month;
    const historical = locate(this.estimates.get(key(store, sku, variant)), at, inclusive);
    const unidentified = locate(this.estimates.get(key(store, sku, null)), at, inclusive);
    if (unidentified && (!historical || unidentified.at >= historical.at)) return null;
    return historical?.value !== null ? historical : null;
  }
}
function sameValue(a: Decimal | null, b: Decimal | null) { return a === null || b === null ? a === b : a.eq(b); }
type Sum = { known: Decimal; missing: number; estimated: number };
const sum = (): Sum => ({ known: zero(), missing: 0, estimated: 0 });
function add(target: Sum, value: Decimal | null, estimated = false) { if (value === null) target.missing++; else { target.known = target.known.add(value); if (estimated) target.estimated++; } }
function final(value: Sum): MonthAmount { return { value: value.missing ? null : text(value.known), known: text(value.known), missing: value.missing, estimated: value.estimated }; }
function combined(values: Sum[]) { const out = sum(); for (const v of values) { out.known = out.known.add(v.known); out.missing += v.missing; out.estimated += v.estimated; } return final(out); }
function average(values: Sum[]): MonthAmount {
  const missing = values.reduce((n, v) => n + v.missing, 0), estimated = values.reduce((n, v) => n + v.estimated, 0);
  if (missing) return { value: null, known: null, missing, estimated };
  let weighted = zero(), denominator = zero();
  for (let i = 0; i < values.length; i++) if (values[i]!.known.gt(0)) { const w = i === 0 || i === values.length - 1 ? new D("0.5") : new D(1); weighted = weighted.add(values[i]!.known.mul(w)); denominator = denominator.add(w); }
  const value = text(denominator.isZero() ? zero() : weighted.div(denominator));
  return { value, known: value, missing: 0, estimated };
}
const moneyNames = ["grossRevenue", "refundRevenue", "netCost", "purchases"] as const;
const quantityNames = ["saleQty", "returnQty", "purchaseQty"] as const;
class Totals {
  stock = Array.from({ length: 31 }, sum);
  quantities = Array.from({ length: 31 }, sum);
  money = Object.fromEntries(moneyNames.map(k => [k, Array.from({ length: 30 }, sum)])) as Record<typeof moneyNames[number], Sum[]>;
  movement = Object.fromEntries(quantityNames.map(k => [k, Array.from({ length: 30 }, sum)])) as Record<typeof quantityNames[number], Sum[]>;
  units = new Set<string | null>();
  compatible() { return this.units.size === 1 && !this.units.has(null); }
  net(i: number): Sum { const g = this.money.grossRevenue[i]!, r = this.money.refundRevenue[i]!; return { known: g.known.sub(r.known), missing: g.missing + r.missing, estimated: 0 }; }
  render(): MonthMetrics {
    const averageStock = average(this.stock.slice(1)), netCost = combined(this.money.netCost);
    const cost = number(netCost.value), stock = number(averageStock.value);
    const valid = cost !== null && cost.gt(0) && stock !== null && stock.gte(0);
    return { opening: final(this.stock[0]!), closing: final(this.stock[30]!), average: averageStock,
      grossRevenue: combined(this.money.grossRevenue), refundRevenue: combined(this.money.refundRevenue), netRevenue: combined(Array.from({ length: 30 }, (_, i) => this.net(i))),
      netCost, purchases: combined(this.money.purchases), coefficient: valid && !stock.isZero() ? text(cost.div(stock)) : null,
      turnoverDays: valid ? text(stock.mul(30).div(cost)) : null,
      quantity: this.compatible() ? { opening: final(this.quantities[0]!), closing: final(this.quantities[30]!), average: average(this.quantities.slice(1)), saleQty: combined(this.movement.saleQty), returnQty: combined(this.movement.returnQty), purchaseQty: combined(this.movement.purchaseQty) } : null };
  }
  days(): MonthDay[] { return MONTH_DATES.slice(0, 30).map((date, i) => ({ date, stockDate: MONTH_DATES[i + 1]!, closing: final(this.stock[i + 1]!), quantity: this.compatible() ? final(this.quantities[i + 1]!) : null,
    grossRevenue: final(this.money.grossRevenue[i]!), refundRevenue: final(this.money.refundRevenue[i]!), netRevenue: final(this.net(i)), netCost: final(this.money.netCost[i]!), purchases: final(this.money.purchases[i]!) })); }
}
export type MonthMissingEvidence = MonthEvidence & { sku: string; name: string; unit: string | null };
export type MonthMonthlyEvidence = MonthMissingEvidence & { storeLabel: string };
export type MonthEvidenceBatch = { missing: MonthMissingEvidence[]; monthly: MonthMonthlyEvidence[] };
export type MonthEvidenceSink = (batch: MonthEvidenceBatch) => Promise<void>;
export type MonthCalculation = { report: TurnoverMonthReport; item: TurnoverMonthItem | null };
function hasCompleteAmounts(metrics: MonthMetrics) {
  return [metrics.opening, metrics.closing, metrics.average, metrics.grossRevenue, metrics.refundRevenue, metrics.netRevenue, metrics.netCost, metrics.purchases].every(value => value.value !== null)
    && metrics.quantity !== null && Object.values(metrics.quantity).every(value => value.value !== null);
}
export async function calculateTurnoverMonth(source: MonthSource, generation: string, selected?: string, evidenceSink?: MonthEvidenceSink, filters: MonthFilters = DEFAULT_MONTH_FILTERS): Promise<MonthCalculation> {
  if (source.snapshots.length !== 31 || MONTH_DATES.some((date, i) => source.snapshots[i] !== date)
    || source.coverage.retailDays !== 30 || source.coverage.chequeDays !== 30 || source.coverage.receiptDays !== 30 || source.coverage.balanceDates !== 31)
    throw new ReportUnavailableError("Неполное покрытие ноября: необходимы 31 проверенный снимок и все дни движений.");
  const cards = new Map(source.cards.map(c => [c.key, c])), stores = new Map(source.stores.map(s => [s.key, s]));
  const labels = new Map(source.stores.map(s => [s.physical, s.label]));
  const network = new Totals(), byStore = new Map<string, Totals>(), byUnit = new Map<string, Totals>();
  const unitCards = new Map<string, MonthCard>(), skus: MonthRow[] = [];
  const storeSkus: MonthStoreSkuRow[] = [];
  let detail: TurnoverMonthItem | null = null, completeQuantities = true, hiddenSkus = 0, population = 0;
  const get = (map: Map<string, Totals>, k: string) => { let value = map.get(k); if (!value) { value = new Totals(); map.set(k, value); } return value; };
  for await (const facts of source.batches(selected)) {
    let active: Set<string> | undefined;
    if (filters.excludeZero) {
      active = new Set(facts.activeSkus);
      const mark = (sku: string, values: (string | null)[]) => {
        if (values.some(value => { const n = number(value); return n === null || !n.isZero(); })) active!.add(sku);
      };
      for (const row of facts.stock) mark(row.sku, [row.quantity]);
      for (const row of facts.sales) mark(row.sku, [row.saleQty, row.returnQty, row.gross, row.refund]);
      for (const row of facts.purchases) mark(row.sku, [row.quantity, row.amount]);
    }
    const valuation = new Valuation(source, facts);
    const localSku = new Map<string, { totals: Totals; stores: Map<string, Totals>; evidence: MonthEvidence[] }>();
    const monthlySeen = new Set<string>();
    const missing: MonthMissingEvidence[] = [], monthly: MonthMonthlyEvidence[] = [];
    for (const [kind, rows] of [["stock", facts.stock], ["sale", facts.sales], ["purchase", facts.purchases]] as const) for (const fact of rows) {
      const store = stores.get(fact.store);
      if (!store || selected && fact.sku !== selected || active && !active.has(fact.sku)) continue;
      const sku = fact.sku, card = cards.get(sku), unit = card?.unitKey && card.unit ? card.unitKey : null, token = unit ?? `unknown:${sku}`;
      let entry = localSku.get(sku); if (!entry) { entry = { totals: new Totals(), stores: new Map(), evidence: [] }; localSku.set(sku, entry); }
      if (card) unitCards.set(token, card);
      const targets = [network, get(byStore, store.physical), get(byUnit, token), entry.totals, get(entry.stores, store.physical)];
      for (const target of targets) target.units.add(unit);
      const at = stamp(fact.at), day = dayIndex.get(at.slice(0, 10)) ?? -1;
      if (day < 0 || day > (kind === "stock" ? 30 : 29)) throw new ReportUnavailableError("Исходное движение вне периода ноября.");
      let quantity: Decimal | null, value: Decimal | null, point: Point | null = null, estimated = false;
      if (kind === "stock") {
        const row = fact as MonthStock; quantity = number(row.quantity);
        if (quantity !== null && !quantity.isZero()) point = valuation.get(row.store, sku, row.variant, at, false);
        value = quantity?.isZero() ? zero() : quantity && point?.value ? quantity.mul(point.value) : null;
        estimated = !!point && !point.source.startsWith("accounting-");
        for (const target of targets) { add(target.stock[day]!, value, estimated); add(target.quantities[day]!, quantity); }
      } else if (kind === "sale") {
        const row = fact as MonthSale;
        let sold = number(row.saleQty), returned = number(row.returnQty), gross = number(row.gross), refund = number(row.refund);
        if (sold === null || returned === null) sold = returned = null;
        if (gross === null || refund === null) gross = refund = null;
        quantity = sold !== null && returned !== null ? sold.sub(returned) : null;
        if (quantity !== null && !quantity.isZero()) point = valuation.get(row.store, sku, row.variant, at, true);
        value = quantity?.isZero() ? zero() : quantity && point?.value ? quantity.mul(point.value) : null;
        estimated = !!point && !point.source.startsWith("accounting-");
        for (const target of targets) { add(target.money.grossRevenue[day]!, gross); add(target.money.refundRevenue[day]!, refund); add(target.money.netCost[day]!, value, estimated); add(target.movement.saleQty[day]!, sold); add(target.movement.returnQty[day]!, returned); }
      } else {
        const row = fact as MonthPurchase; quantity = number(row.quantity); value = number(row.amount);
        for (const target of targets) { add(target.money.purchases[day]!, value); add(target.movement.purchaseQty[day]!, quantity); }
        continue;
      }
      if (quantity === null || !quantity.isZero() || kind === "sale") {
        const evidence: MonthEvidence = { kind, at, rawStore: fact.store, store: store.physical, variant: (fact as MonthStock).variant, quantity: quantity === null ? null : text(quantity), amount: value === null ? null : text(value), price: point?.value ? text(point.value) : null,
          source: point?.source ?? null, priceAt: point?.at ?? null, document: point?.document ?? null, line: point?.line ?? null, priceKind: point?.kind ?? null, priceScope: point?.scope ?? null };
        if (selected) entry.evidence.push(evidence);
        if (evidenceSink && value === null) missing.push({ ...evidence, sku, name: card?.name ?? sku, unit: card?.unit ?? null });
        const identity = key(fact.store, sku, evidence.variant);
        if (evidenceSink && point?.source === "purchase-month" && !monthlySeen.has(identity)) { monthlySeen.add(identity); monthly.push({ ...evidence, sku, name: card?.name ?? sku, unit: card?.unit ?? null, storeLabel: store.label }); }
      }
    }
    for (const [sku, entry] of localSku) {
      const card = cards.get(sku), metrics = entry.totals.render();
      const name = card?.name ?? (sku === "__unknown__" ? "Номенклатура не указана" : `Номенклатура ${sku}`);
      population++;
      const knownUnit = !!card?.name && !!card.unit && !!card.unitKey;
      if (filters.includeIncomplete || knownUnit && hasCompleteAmounts(metrics))
        skus.push({ key: sku, label: name, group: card?.group ?? null, unit: card?.unit ?? null, metrics });
      else hiddenSkus++;
      if (filters.splitByStore) for (const [store, totals] of entry.stores) {
        const storeMetrics = totals.render();
        if (filters.includeIncomplete || knownUnit && hasCompleteAmounts(storeMetrics)) storeSkus.push({
          key: key(store, sku), sku, store, storeLabel: labels.get(store) ?? store,
          label: name, group: card?.group ?? null, unit: card?.unit ?? null, metrics: storeMetrics
        });
      }
      completeQuantities &&= knownUnit && metrics.quantity !== null && Object.values(metrics.quantity).every(v => v.value !== null);
      if (selected) detail = { kind: "month-item", from: MONTH_FROM, to: MONTH_TO, generation, sku, name, group: card?.group ?? null, article: card?.article ?? null, unit: card?.unit ?? null, metrics,
        stores: [...entry.stores].map(([key, t]) => ({ key, label: labels.get(key) ?? key, metrics: t.render() })), daily: entry.totals.days(), evidence: entry.evidence };
    }
    if (evidenceSink) await evidenceSink({ missing, monthly });
  }
  skus.sort((a, b) => a.label.localeCompare(b.label, "ru") || compare(a.key, b.key));
  storeSkus.sort((a, b) => a.storeLabel.localeCompare(b.storeLabel, "ru") || a.label.localeCompare(b.label, "ru") || compare(a.key, b.key));
  const metrics = network.render(), complete = completeQuantities && [metrics.opening, metrics.closing, metrics.average, metrics.netCost, metrics.netRevenue, metrics.purchases].every(v => v.value !== null);
  const warnings: string[] = [];
  if (!population) warnings.push("По выбранным фильтрам данных нет.");
  if (hiddenSkus) warnings.push(`Скрыто строк SKU без полного расчёта: ${hiddenSkus}. Включите «Включить строки без полного расчёта», чтобы их увидеть. Сводные суммы и пропуски учитывают весь выбранный отбор, а не только видимые строки.`);
  if (source.coverage.outOfMonthCheques) warnings.push(`${source.coverage.outOfMonthCheques} чеков ноября относятся к ${source.coverage.outOfMonthShifts} розничным отчётам вне ноября; повторно в продажи ноября не включаются.`);
  if (!completeQuantities) warnings.push("Есть неподтверждённые количества или единицы; неизвестная единица не превращается в штуки.");
  if ([metrics.opening, metrics.closing, metrics.average, metrics.netCost, metrics.netRevenue, metrics.purchases].some(v => v.value === null)) warnings.push("Пропущенная цена или количество — неизвестная полная сумма, не ноль; известная часть показана отдельно.");
  warnings.push("Денежные суммы с оценочными ценами помечены как расчётные; происхождение доступно по SKU.");
  const report: TurnoverMonthReport = { kind: "month-close", from: MONTH_FROM, to: MONTH_TO, openingDate: MONTH_FROM, closingDate: MONTH_TO, generation, currency: "KZT", status: complete ? "complete" : "partial", metrics, coverage: source.coverage,
    filters, storeSkus,
    method: "Средний запас: сумма дневных запасов в выбранном отборе на конец дня; только положительные значения, первый и последний дни имеют вес ½. Начало 01.11 — отдельно. Дни оборота = 30 × средний запас / себестоимость нетто при положительном знаменателе. Подтверждённая бухгалтерская себестоимость имеет приоритет. Последняя известная назначенная закупочная цена на 02.12.2026 применяется как месячная расчётная оценка на весь ноябрь: исходная точка → город → другая точка сети. Фильтр магазинов не ограничивает источники закупочных цен. Фактическая дата цены сохраняется. Пересчёт и закупочный прайс не являются бухгалтерской себестоимостью.",
    warnings, stores: [...byStore].map(([key, t]) => ({ key, label: labels.get(key) ?? key, unit: null, metrics: t.render() })).sort((a, b) => a.label.localeCompare(b.label, "ru")),
    units: [...byUnit].map(([key, t]) => ({ key, label: unitCards.get(key)?.unit ?? `Единица не указана: ${unitCards.get(key)?.name ?? key.slice(8)}`, unit: unitCards.get(key)?.unit ?? null, metrics: t.render() })).sort((a, b) => compare(a.key, b.key)), skus, daily: network.days() };
  return { report, item: detail };
}
