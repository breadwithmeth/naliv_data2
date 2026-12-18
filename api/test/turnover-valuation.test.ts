import assert from 'node:assert/strict';
import test from 'node:test';
import { Valuation, type PriceFact, type PriceRecount, type PriceStore } from '../src/services/turnover-valuation.js';

const cutoff = '2025-05-09 00:00:00', at = '2025-04-05 10:00:00';
const store = (key: string, city: string, priceKind: string): PriceStore => ({ key, city, name: key, label: key, physical: key, priceKind });
const shop = store('shop', 'city', 'own'), nearby = store('donor', 'city', 'city-price'), remote = store('far', 'other', 'network-price'), office = store('office', 'city', 'office-price');
const accounting = (fields: Partial<PriceFact> = {}): PriceFact => ({ sku: 'sku', variant: '', store: 'shop', priority: 0, at, price: '12.30', source: 'accounting-register', document: 'register', line: 1, ...fields });
const list = (kind: string, price: string, fields: Partial<PriceFact> = {}): PriceFact => accounting({ priority: null, store: null, kind, package: '', currency: 'KZT', source: 'purchase-assigned', document: kind, price, ...fields });
const recount = (fields: Partial<PriceRecount> = {}): PriceRecount => ({ ...accounting(), priority: null, source: 'recount', package: '', price: '6.25', quantities: ['2', '0.64'], amounts: ['12.50', '4.00'], ...fields });
const valuation = (prices: PriceFact[], recounts: PriceRecount[] = []) => new Valuation([shop, office], [shop, nearby, remote], [shop, nearby, remote, office].map(s => ({ key: s.priceKind!, name: s.priceKind!, currency: 'KZT', procurement: true })), { prices, recounts }, cutoff);

test('a movement at the event instant gets the new accounting cost; a stock snapshot at that same instant does not', () => {
  const v = valuation([accounting({ at: '2025-01-01 00:00:00', price: '8.5' }), accounting({ at: `${at}.000000` }), accounting({ priority: 1, source: 'accounting-document', price: '100' })]);
  assert.equal(v.get(shop.key, 'sku', '', at, true)?.value?.toFixed(), '12.3');
  assert.equal(v.get(shop.key, 'sku', '', at, false)?.value?.toFixed(), '8.5');
  assert.equal(v.get(shop.key, 'sku', null, at, true), null);
  assert.equal(v.get(shop.key, 'sku', 'other-variant', at, true), null);
});

test('latest invalid accounting is a barrier; the global document cannot replace it, but a valid estimate can', () => {
  const prices = [accounting({ at: '2025-01-01 00:00:00', price: '8' }), accounting({ price: '0' }), accounting({ priority: 2, store: null, source: 'accounting-document', price: '99' })];
  assert.equal(valuation(prices).get(shop.key, 'sku', '', at, true), null);
  const point = valuation([...prices, list('own', '12.15')]).get(shop.key, 'sku', '', at, true);
  assert.deepEqual([point?.value?.toFixed(), point?.scope, point?.document], ['12.15', 'store', 'own']);
});

test('unselected city and network donors remain eligible; selected offices can use their kind but never lend it', () => {
  const later = '2025-05-08 20:00:00';
  const prices = [list('own', '44', { at: cutoff }), list('city-price', '12.25', { at: later }), list('network-price', '18'), list('office-price', '90')];
  const v = valuation(prices);
  const p = v.get(shop.key, 'sku', '', at, true);
  assert.deepEqual([p?.value?.toFixed(), p?.scope, p?.at], ['12.25', 'city', later]);
  assert.equal(v.get(office.key, 'sku', '', at, true)?.value?.toFixed(), '90');
  const network = valuation(prices.filter(p => p.kind !== 'city-price')).get(shop.key, 'sku', '', at, true);
  assert.deepEqual([network?.value?.toFixed(), network?.scope], ['18', 'network']);
});

test('conflicting quotations, foreign currency and unknown package never become a procurement estimate', () => {
  for (const prices of [
    [list('own', '10'), list('own', '11')],
    [list('own', '10', { currencyEvidence: ['USD'] })],
    [list('own', '10', { package: null })],
    [list('own', '10', { package: 'box' })],
    [list('unassigned', '10')]
  ]) assert.equal(valuation(prices).get(shop.key, 'sku', '', at, true), null);
});

test('a recount must reconcile both recorded amounts; the store\'s own recount outranks a donor quote', () => {
  assert.equal(valuation([], [recount()]).get(shop.key, 'sku', '', at, true)?.value?.toFixed(), '6.25');
  assert.equal(valuation([], [recount({ amounts: ['12.50', '4.01'] })]).get(shop.key, 'sku', '', at, true), null);
  assert.equal(valuation([list('city-price', '11')], [recount()]).get(shop.key, 'sku', '', at, true)?.value?.toFixed(), '6.25');
  assert.equal(valuation([list('own', '11')], [recount()]).get(shop.key, 'sku', '', at, true)?.value?.toFixed(), '11');
  assert.equal(valuation([list('city-price', '11')], [recount({ amounts: ['12.50', '4.01'] })]).get(shop.key, 'sku', '', at, true)?.value?.toFixed(), '11');
});
