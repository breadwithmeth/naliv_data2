import { z } from "zod";
import { evaluateTurnoverRisks, exactTurnoverRatios, exactTurnoverSales, hasTurnoverAmount, includeTurnoverRow, isStandardTurnoverLayout, planTurnoverTransfers } from "../turnover-domain.js";
import { ZERO_AMOUNT, addTurnoverAmounts, amountNumber, chronologicalTurnoverStock, decimalAmount, getTurnoverAmount, multiplyTurnoverAmounts, subtractTurnoverAmounts, sumTurnoverAmounts, turnoverAmounts, type Decimal } from "../turnover-decimal.js";
import { buildPhysicalStoreIndex, isUsableWarehouse } from "../turnover-stores.js";
import { evaluateCoverage } from "../reload-readiness.js";
import { legacyNote } from "../../lib/legacy-note.js";
import { historyFor, type HistoryReadiness } from "../legacy-history.js";
import { buildPriceStores, loadPriceDirectory, loadPriceFacts } from "../turnover-price-source.js";
import type { TurnoverPriceCertificate } from "../turnover-price-proof.js";
import { Valuation, type PriceFacts, type PriceKind, type PriceStore } from "../turnover-valuation.js";
import { buildTurnoverCatalogScope, cleanKey, UNKNOWN } from "../turnover-catalog.js";
import { AtomicTurnoverCalendar } from "../turnover-history.js";
import { buildTurnoverRootGroups, compareTurnoverPresentationRows, turnoverUnitLabels } from "../turnover-presentation.js";
import type { TurnoverReport, TurnoverPreviewRow, TurnoverRow, TurnoverSales, TurnoverWindow } from "../turnover-types.js";
import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { TURNOVER_TIMEOUT_MS, consumeBatchesInOrder, consumeLanesInOrder, groupedLane, type BatchRunner } from "./batches.js";
import { shiftDate, dayCount, datesBetween } from "./schema.js";
import { type Item, type ReceiptFact, type SourceContext, type FactBatch, type StockFact, type SaleFact, type PositionAges, type SourceClient, type NormalizedTurnoverRequest, type Exposure, type StockValue, type DailyFact, type ExactDay, type CalculatedPair, type Pair, type Output, type ReportWith } from "./types.js";
import { FACT_BATCH_SKUS, pairKey, loadTurnoverCatalog, sortOptions, matchesCatalogSearch, loadStoreDirectory, openSeries, positionAgesQuery, sourceStart, turnoverSourceQuery, queryPacket } from "./sources.js";
import { categoryAncestors, minimumForStore, dailyDto, mergeDaily, salesChanges, daysOfStock, aggregateRows, type Atom, type PreviewInputs, buildTurnoverTotals, averageUsesEstimate, previewRow } from "./calc.js";
import { IDLE_STOCK_SOURCES, supplierReceiptSource, sourcesVerified, indexIdleActivity, loadIdleWindows } from "./certification.js";

/** Up to this many batches are read through indexes; more items are cheaper to read in one ordered pass. */
const INDEXED_BATCHES = 16;

export async function buildTurnoverReport<O extends Output>(
  params: NormalizedTurnoverRequest, requestedTo: string | null, readiness: HistoryReadiness, output: O, db: SourceClient,
  priceProof: TurnoverPriceCertificate | null
): Promise<ReportWith<O>> {
  const sourceTo = params.to > params.comparisonTo ? params.to : params.comparisonTo;
  const period = { from: new Date(params.from), to: new Date(params.to) };
  const history = historyFor(readiness, sourceStart(params).salesFrom);
  const certifyIdleStock = sourcesVerified(readiness, IDLE_STOCK_SOURCES, period);
  const certifyPurchases = sourcesVerified(readiness, [supplierReceiptSource], period);
  const standardQuantity = params.mode === "quantity" && isStandardTurnoverLayout(params);
  const includeCosts = params.mode !== "quantity" || standardQuantity;
  const [directory, catalog] = await Promise.all([loadStoreDirectory(sourceTo, db, history), loadTurnoverCatalog(db, true)]);
  const { items, categories: categoryOptions, blockedSkuKeys, categoryMatcher, isExcludedCategory } = buildTurnoverCatalogScope(catalog.items, catalog.groups);
  const matchesCategory = params.category.length ? categoryMatcher(params.category) : undefined;
  const search = params.search?.toLocaleLowerCase("ru");
  const matchesFilters = (item: Item) => !item.folder && (!matchesCategory || matchesCategory(item))
    && (!params.brand || (cleanKey(item.brand) ?? UNKNOWN) === params.brand)
    && (!search || matchesCatalogSearch(item, search));
  const requestedItem = params.sku ? items.get(params.sku) : undefined;
  const seededSku = requestedItem && matchesFilters(requestedItem) ? requestedItem.key : undefined;
  let selectedSkus: string[] | null = null;
  if (params.sku) {
    // A known excluded key never becomes a source-only SKU. An unknown key
    // still has meaningful facts unless category or brand requires a card.
    selectedSkus = !blockedSkuKeys.has(params.sku) && (!(matchesCategory || params.brand) || seededSku) ? [params.sku] : [];
  } else if (matchesCategory || params.brand || search) {
    selectedSkus = [];
    for (const item of items.values()) if (matchesFilters(item)) selectedSkus.push(item.key);
    selectedSkus.sort();
  }
  const storeIndex = buildPhysicalStoreIndex(directory.stores, directory.active);
  const requested = new Set(params.store.map((key) => storeIndex.bySource.get(key) ?? key));
  const selectedPhysical = params.store.length
    ? storeIndex.stores.filter((store) => requested.has(store.key))
    : params.storeScope === "all" ? storeIndex.stores : storeIndex.stores.filter((store) => store.retailActive);
  // A physical shop includes every source legal entity at its address, so
  // stock recorded under a non-selling duplicate is still counted.
  const sourceStoreKeys = selectedPhysical.flatMap((store) => store.sourceKeys);
  const sourceSql = (batch: string[] | null, parts?: Parameters<typeof turnoverSourceQuery>[6]) => turnoverSourceQuery(params,
    { selected: selectedSkus, blocked: blockedSkuKeys }, sourceStoreKeys, certifyIdleStock, batch, history, parts);
  const source = await queryPacket<SourceContext>(db, sourceSql(null));
  const rootGroups = buildTurnoverRootGroups(items);
  const physicalWarehouses = source.warehouses
    .filter((warehouse) => warehouse.storeKey && sourceStoreKeys.includes(warehouse.storeKey)
      && isUsableWarehouse(warehouse.name))
    .map((warehouse) => ({ ...warehouse, storeKey: storeIndex.bySource.get(warehouse.storeKey!) ?? warehouse.storeKey }))
    .sort((left, right) => left.name.localeCompare(right.name, "ru") || left.key.localeCompare(right.key));
  const brands = new Map(source.brands.map((brand) => [brand.key, brand.name]));
  const units = turnoverUnitLabels(source.units.filter(({ key, name }) => name.trim() && name.trim() !== key)
    .map(({ key, name }) => ({ unitKey: key, unit: name })));
  // Only report totals treat duplicate piece references as interchangeable.
  const pieceUnitKeys = new Set<string>();
  for (const [key, name] of units) if (/^шт\.?$/iu.test(name.trim())) pieceUnitKeys.add(key);
  const snapshots = new Set(source.snapshots);
  const salesDays = new Map<string, Set<string>>();
  for (const [sourceStore, date] of source.salesDays) {
    const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
    const days = salesDays.get(store);
    if (days) days.add(date); else salesDays.set(store, new Set([date]));
  }
  const receiptDays = new Map<string, Set<string>>();
  for (const [sourceStore, date] of source.receiptDays) {
    const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
    const days = receiptDays.get(store);
    if (days) days.add(date); else receiptDays.set(store, new Set([date]));
  }
  const selectedStoreKeys = new Set(selectedPhysical.map(({ key }) => key));
  const { byStore: activityByStore, network: activityInNetwork } = certifyIdleStock
    ? indexIdleActivity(source.idleStockActivity, storeIndex, selectedStoreKeys)
    : { byStore: new Map<string | null, Set<string | null>>(), network: new Set<string | null>() };
  const lateClosedShiftDays = new Set<string>();
  for (const [sourceStore, date] of source.lateClosedDays ?? []) {
    const store = storeIndex.bySource.get(sourceStore) ?? sourceStore;
    if (date >= params.from && date < params.to && selectedStoreKeys.has(store)) lateClosedShiftDays.add(`${store}|${date}`);
  }
  source.salesDays.length = source.receiptDays.length = source.idleStockActivity.length = 0;
  const unassignedActivity = activityByStore.get(null);
  const certifiedEmptyDays = new Map<string, boolean>();
  let receiptsWithoutRetailReport = false;
  const calendarCache = new Map<string, string[]>();
  const followingDates = new Map<string, string>();
  const calendar = (from: string, to: string) => {
    const key = `${from}/${to}`;
    const cached = calendarCache.get(key);
    if (cached) return cached;
    const days = datesBetween(from, to);
    calendarCache.set(key, days);
    for (let index = 0; index < days.length; index++) followingDates.set(days[index]!, days[index + 1] ?? to);
    return days;
  };
  const zeroStock: StockValue = { quantity: ZERO_AMOUNT, cost: includeCosts ? ZERO_AMOUNT : null, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
  const unknownStock: StockValue = { quantity: null, cost: null, exposure: null, pricedExposure: ZERO_AMOUNT };
  const zeroSales: DailyFact = { quantity: ZERO_AMOUNT, cost: ZERO_AMOUNT, revenue: ZERO_AMOUNT, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
  const unknownSales: DailyFact = { quantity: null, cost: null, revenue: null, exposure: null, pricedExposure: ZERO_AMOUNT };
  const stockAt = (pair: Pair, date: string): StockValue => snapshots.has(date)
    ? pair.stock.get(date) ?? zeroStock : unknownStock;
  const salesAt = (pair: Pair, date: string): DailyFact => {
    const observed = pair.sales.get(date);
    if (observed) return observed;
    if (!salesDays.get(pair.store)?.has(date)) {
      // A closed-source zero needs both complete sources: a receipt without a
      // retail report may belong to an unclosed shift and is never a zero sale.
      if (receiptDays.get(pair.store)?.has(date)) receiptsWithoutRetailReport = true;
      else {
        let certified = certifiedEmptyDays.get(date);
        if (certified === undefined) {
          const window = { from: new Date(date), to: new Date(shiftDate(date, 1)) };
          certified = evaluateCoverage(readiness, "retail", window).status === "verified"
            && evaluateCoverage(readiness, "receipts", window).status === "verified";
          certifiedEmptyDays.set(date, certified);
        }
        if (certified) return zeroSales;
      }
      return unknownSales;
    }
    return zeroSales;
  };
  const rangeSales = (pair: Pair, from: string, to: string, denominator: number): TurnoverSales => {
    let quantity: Decimal | null = ZERO_AMOUNT, cost: Decimal | null = ZERO_AMOUNT, revenue: Decimal | null = ZERO_AMOUNT, estimated = false;
    for (const date of calendar(from, to)) {
      const day = salesAt(pair, date);
      quantity = addTurnoverAmounts(quantity, day.quantity);
      cost = addTurnoverAmounts(cost, day.cost);
      revenue = addTurnoverAmounts(revenue, day.revenue);
      estimated ||= day.costEstimated === true;
      if (quantity === null && cost === null && revenue === null) break;
    }
    return exactTurnoverSales(quantity, cost, revenue, denominator, estimated);
  };
  const norms = { defaults: params.norms.defaults, categories: Object.fromEntries(
    Object.entries(params.norms.categories).filter(([key]) => !isExcludedCategory(key) && (!blockedSkuKeys.has(key) || items.has(key)))
  ) };
  const consolidateStores = params.profile === "sample";
  // Prior calendar month/quarter ТБД: one extra query for every certified window, never a rebuilt daily report.
  const trackIdleWindows = !consolidateStores && params.groupBy === "sku" && output.kind !== "detail";
  const idleWindows = trackIdleWindows ? await loadIdleWindows(db, readiness, params, storeIndex, selectedStoreKeys,
    { selected: selectedSkus, blocked: blockedSkuKeys }, sourceStoreKeys) : null;
  const retainSkuAudit = Boolean(params.sku);
  const retainReportDaily = params.profile === "full" || params.groupBy === "day";
  const reportDaily = new Map<string, ExactDay>();
  const groupedDaily = new Map<string, Map<string, ExactDay>>();
  const atomicRows: TurnoverRow[] = [];
  const standardHistory = params.profile === "summary" && params.groupBy === "sku" && params.sort === "name"
    ? new AtomicTurnoverCalendar(calendar(params.from, params.to)) : undefined;
  const consolidatedHistory = new AtomicTurnoverCalendar(calendar(params.from, params.to));
  const consolidatedRows: TurnoverRow[] = [];
  const compactPreview = standardHistory && output.kind === "preview"
    ? { rows: output.rows, inputs: new Map<TurnoverPreviewRow, PreviewInputs>() } : undefined;
  const inputs = (row: Atom) => "windows" in row ? row : compactPreview!.inputs.get(row)!;
  const transfers: TurnoverReport["transfers"] = [];
  let excludedIncompleteRows = 0;
  let missingPeriodSales = false, missingWindowSales = false, missingMoney = false;
  const idleNetworkSkus = new Set<string>();
  const brandOptions = new Map(source.brands.map((brand) => [brand.key, brand.name]));
  let missingBrand = false, missingUnit = false, unknownStore = false;
  const unitByRow = new Map<string, string>();
  const rollupKey = (row: TurnoverRow, token: string) => {
    if (consolidateStores) return row.sku!;
    const group = params.groupBy === "store" ? row.storeKey : params.groupBy === "category" ? row.categoryKey : row.brandKey;
    return `${params.groupBy}/${group ?? UNKNOWN}/${token}`;
  };

  const priceHistoryFrom = priceProof && (priceProof.legacyCostsBefore ? history!.from : [priceProof.floors.register, priceProof.floors.costDocuments, priceProof.floors.recounts].sort().at(-1)!);
  function processBatch(factsBatch: FactBatch, keys: string[], valuation: Valuation | null) {
    // Valuation keys are raw legal-entity references, not physical outlet keys.
    const pricedAmount = (store: string, sku: string, variant: string | null, at: string, inclusive: boolean, quantity: Decimal | null) => {
      const point = quantity && !quantity.isZero() && priceHistoryFrom && at.slice(0, 10) >= priceHistoryFrom
        ? valuation?.get(store, sku, variant, at, inclusive) : null;
      return {
        cost: point?.value ? multiplyTurnoverAmounts(quantity!, point.value) : quantity?.isZero() ? ZERO_AMOUNT : null,
        estimated: !!point?.value && !point.source.startsWith("accounting-")
      };
    };
    const barcodeIndex = new Map(factsBatch.barcodes);
    const pairs = new Map<string, Pair>();
    const getPair = (store: string, sku: string): Pair => {
      const physicalKey = storeIndex.bySource.get(store) ?? store;
      const physical = storeIndex.byKey.get(physicalKey);
      const key = pairKey(physicalKey, sku);
      const existing = pairs.get(key);
      if (existing) return existing;
      const item = items.get(sku) ?? { key: sku, name: `Номенклатура ${sku}`, parent: null, folder: false,
        article: null, code: null, group: null, brand: null, unit: null, minimums: {} };
      const ancestors = categoryAncestors(item, items);
      const category = cleanKey(item.group) ?? ancestors[0] ?? null;
      const brand = cleanKey(item.brand);
      const unitKey = cleanKey(item.unit);
      const unitName = unitKey ? units.get(unitKey) : null;
      const unit = unitName ?? "Единица не указана";
      let rowNorms = { ...norms.defaults };
      for (const ancestor of [...ancestors].reverse()) rowNorms = { ...rowNorms, ...norms.categories[ancestor] };
      if (category) rowNorms = { ...rowNorms, ...norms.categories[category] };
      else rowNorms = { ...rowNorms, ...norms.categories[UNKNOWN] };
      if (rowNorms.staleDays > rowNorms.criticalStaleDays || rowNorms.excessDays > rowNorms.stopDays) {
        throw new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["norms", "categories", category ?? UNKNOWN],
          message: "Унаследованные нормативы противоречат друг другу: критический порог ниже обычного" }]);
      }
      const storeName = physical?.name ?? (physicalKey === UNKNOWN ? "Магазин не указан" : `Магазин ${physicalKey}`);
      const rootGroup = rootGroups.get(sku);
      const pair: Pair = { key, store: physicalKey, sku, item, unit, unitToken: unitName ? unitKey! : `unknown:${sku}`,
        category, categoryName: category ? categoryOptions.get(category)?.name ?? items.get(category)?.name ?? `Категория ${category}` : "Категория не указана",
        rootGroupKey: rootGroup?.key ?? null, rootGroupName: rootGroup?.name ?? "Без группы",
        brand, brandName: brand ? brands.get(brand) ?? `Бренд не найден (${brand})` : "Бренд не указан",
        storeName, norms: rowNorms, minimum: minimumForStore(item, storeName), stock: new Map(), sales: new Map(),
        positiveDates: [], firstStock: null, orders: [], barcodes: barcodeIndex.get(sku) ?? [] };
      pairs.set(key, pair);
      return pair;
    };
    // An explicitly selected catalog SKU remains meaningful before the first
    // source day. Seed the requested shops without changing normal assortment.
    if (seededSku) {
      const selectedWarehouse = params.warehouse ? source.warehouses.find((warehouse) => warehouse.key === params.warehouse) : undefined;
      const warehousePhysical = selectedWarehouse
        ? storeIndex.byKey.get(storeIndex.bySource.get(selectedWarehouse.storeKey ?? UNKNOWN) ?? selectedWarehouse.storeKey ?? UNKNOWN)
        : undefined;
      const seedStores = params.store.length ? selectedPhysical : warehousePhysical ? [warehousePhysical] : selectedPhysical;
      for (const physical of seedStores) getPair(physical.sourceKeys[0] ?? UNKNOWN, seededSku);
      if (!seedStores.length) getPair(UNKNOWN, seededSku);
    }
    const mergeExposure = (into: Exposure, quantity: Decimal | null, cost: Decimal | null) => {
      const exposure = quantity?.abs() ?? null;
      into.exposure = addTurnoverAmounts(into.exposure, exposure);
      if (cost !== null && exposure !== null) into.pricedExposure = addTurnoverAmounts(into.pricedExposure, exposure);
    };
    for (const [store, sku, characteristic, facts] of factsBatch.stock) {
      const pair = getPair(store, sku);
      for (const [date, rawQuantity] of facts) {
        const quantity = decimalAmount(rawQuantity);
        const { cost, estimated } = includeCosts && date >= params.from
          ? pricedAmount(store, sku, characteristic, `${date} 00:00:00`, false, quantity) : { cost: null, estimated: false };
        let total = pair.stock.get(date);
        if (total) {
          total.quantity = addTurnoverAmounts(total.quantity, quantity);
          total.cost = addTurnoverAmounts(total.cost, cost);
        } else {
          total = { quantity, cost, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
          pair.stock.set(date, total);
        }
        mergeExposure(total, quantity, cost);
        if (quantity?.isZero() !== true) total.activity = true;
        if (estimated) total.stockCostEstimated = true;
      }
    }
    factsBatch.stock.length = 0;
    for (const [store, sku, characteristic, facts] of factsBatch.sales) {
      const pair = getPair(store, sku);
      for (const [at, rawQuantity, rawRevenue, positive, revenueActivity] of facts) {
        const date = at.slice(0, 10);
        const quantity = decimalAmount(rawQuantity);
        const revenue = decimalAmount(rawRevenue);
        const { cost, estimated } = pricedAmount(store, sku, characteristic, at, true, quantity);
        let total = pair.sales.get(date);
        if (total) {
          total.quantity = addTurnoverAmounts(total.quantity, quantity);
          total.cost = addTurnoverAmounts(total.cost, cost);
          total.revenue = addTurnoverAmounts(total.revenue, revenue);
        } else {
          total = { quantity, cost, revenue, exposure: ZERO_AMOUNT, pricedExposure: ZERO_AMOUNT };
          pair.sales.set(date, total);
        }
        mergeExposure(total, quantity, cost);
        if (positive) total.positive = true;
        if (positive || quantity?.isZero() !== true) total.quantityActivity = true;
        if (revenueActivity || revenue?.isZero() !== true) total.revenueActivity = true;
        if (estimated) total.costEstimated = true;
      }
    }
    factsBatch.sales.length = 0;
    for (const order of factsBatch.orders) getPair(order[0], order[1]).orders.push(order);
    factsBatch.orders.length = 0;
    // Full prior history seeds the observed assortment, even when a SKU is now
    // absent from every sparse snapshot. Grouping never changes this population.
    for (const key of keys) for (const [store, sku, date] of lastSales.get(key) ?? []) {
      const pair = getPair(store, sku);
      if (date) pair.positiveDates.push(date);
    }
    for (const key of keys) for (const [store, sku, date] of firstStock.get(key) ?? []) {
      const pair = getPair(store, sku);
      const day = shiftDate(date, -1);
      if (!pair.firstStock || day < pair.firstStock) pair.firstStock = day;
    }
    // A receipt alone never creates an assortment row; it only fills the purchase of an observed position.
    for (const [store, sku, rawQuantity, rawCost] of factsBatch.purchases) {
      const pair = pairs.get(pairKey(storeIndex.bySource.get(store) ?? store, sku));
      if (!pair) continue;
      const quantity = decimalAmount(rawQuantity), cost = decimalAmount(rawCost);
      pair.purchases = pair.purchases
        ? { quantity: addTurnoverAmounts(pair.purchases.quantity, quantity), cost: addTurnoverAmounts(pair.purchases.cost, cost) }
        : { quantity, cost };
    }
    factsBatch.purchases.length = 0;
    for (const key of keys) { lastSales.delete(key); firstStock.delete(key); }
    for (const pair of pairs.values()) {
      for (const [date, sale] of pair.sales) if (sale.positive) pair.positiveDates.push(date);
      pair.positiveDates.sort();
    }
    const received = new Map<string, ReceiptFact[]>();
    for (const receipt of factsBatch.receipts) {
      const key = pairKey(receipt[0], receipt[1]);
      const group = received.get(key);
      if (group) group.push(receipt); else received.set(key, [receipt]);
    }
    const uncertifiedIdleSkus = new Set<string>();
    const makeRow = (pair: Pair): CalculatedPair => {
      const { from, to, comparisonFrom, comparisonTo } = params;
      const dates = calendar(from, to);
      const days = dates.length;
      const opening = stockAt(pair, from);
      const closing = stockAt(pair, to);
      const storeActivity = activityByStore.get(pair.store);
      let idleMember = certifyIdleStock && closing.quantity !== null
        && !unassignedActivity?.has(null) && !unassignedActivity?.has(pair.sku)
        && !storeActivity?.has(null) && !storeActivity?.has(pair.sku);
      const daily: ExactDay[] = [];
      const checkQuantity = params.mode !== "money";
      const checkMoney = params.mode !== "quantity";
      let zero = params.excludeZero && !opening.activity
        && (!checkQuantity || opening.quantity?.isZero() === true) && (!checkMoney || opening.cost?.isZero() === true);
      let exposure: Decimal | null = ZERO_AMOUNT, valued = ZERO_AMOUNT;
      for (let index = 0; index < dates.length; index++) {
        const date = dates[index]!;
        const stock = stockAt(pair, followingDates.get(date)!);
        const sale = salesAt(pair, date);
        if (idleMember && (sale.quantity?.isZero() !== true || pair.sales.has(date))) idleMember = false;
        zero &&= !stock.activity
          && (!checkQuantity || (stock.quantity?.isZero() === true && sale.quantity?.isZero() === true && !sale.quantityActivity))
          && (!checkMoney || (stock.cost?.isZero() === true && sale.cost?.isZero() === true && sale.revenue?.isZero() === true
            && !sale.quantityActivity && !sale.revenueActivity));
        daily.push({ date, unit: pair.unit, unitKey: pair.unitToken, quantity: stock.quantity, stockCost: stock.cost,
          ...(stock.stockCostEstimated ? { stockCostEstimated: true } : {}),
          salesQty: sale.quantity, salesCost: sale.cost, revenue: sale.revenue,
          ...(sale.costEstimated ? { salesCostEstimated: true } : {}),
          weight: days === 1 ? 1 : index === 0 || index === days - 1 ? 0.5 : 1 });
        exposure = addTurnoverAmounts(addTurnoverAmounts(exposure, stock.exposure), sale.exposure);
        valued = addTurnoverAmounts(addTurnoverAmounts(valued, stock.pricedExposure), sale.pricedExposure);
      }
      if (params.profile === "sample" && certifyIdleStock && !idleMember) uncertifiedIdleSkus.add(pair.sku);
      const averageQty = chronologicalTurnoverStock(daily, day => day.quantity).average;
      const averageCost = chronologicalTurnoverStock(daily, day => day.stockCost).average;
      const periodSales = rangeSales(pair, from, to, Math.max(1, days - 1));
      const comparisonSales = rangeSales(pair, comparisonFrom, comparisonTo, Math.max(1, days - 1));
      // A summary file has no 7/14/30 sheet; risks still need 14 days and the
      // selected horizon. Full exports retain all three comparable windows.
      const windowLengths = params.profile === "summary" || params.profile === "sample"
        ? [...new Set<7 | 14 | 30>([14, params.horizon])].sort((a, b) => a - b)
        : [7, 14, 30] as const;
      const windows = windowLengths.map((length): TurnoverWindow => {
        const current = { from: shiftDate(to, -length), to };
        const previous = { from: shiftDate(to, -2 * length), to: current.from };
        const sales = rangeSales(pair, current.from, current.to, length);
        const previousSales = rangeSales(pair, previous.from, previous.to, length);
        return { days: length, current, previous, sales, previousSales, ...salesChanges(sales, previousSales) };
      });
      const horizon = windows.find((window) => window.days === params.horizon)!;
      const dailyQuantity = getTurnoverAmount(horizon.sales, "averageDailyQty");
      const stockDays = daysOfStock(closing.quantity, dailyQuantity);
      const positiveDates = pair.positiveDates;
      let lastSaleDate: string | null = null;
      for (let index = positiveDates.length - 1; index >= 0; index--) if (positiveDates[index]! < to) { lastSaleDate = positiveDates[index]!; break; }
      const daysWithoutMovement = lastSaleDate ? Math.max(0, dayCount(lastSaleDate, shiftDate(to, -1))) : null;
      const stockAgeDays = pair.firstStock && pair.firstStock < to ? Math.max(0, dayCount(pair.firstStock, shiftDate(to, -1))) : null;
      let openOrderQty: Decimal | null = ZERO_AMOUNT;
      let nextDeliveryDate: string | null = null;
      for (const order of pair.orders) {
        if (order[2].slice(0, 10) >= to) continue;
        let receiptQty: Decimal | null = ZERO_AMOUNT;
        for (const receipt of received.get(pairKey(order[3], pair.sku)) ?? []) {
          if (receipt[2].slice(0, 10) < to) receiptQty = addTurnoverAmounts(receiptQty, decimalAmount(receipt[3]));
        }
        const orderedQty = decimalAmount(order[4]);
        const balance = subtractTurnoverAmounts(orderedQty, receiptQty);
        const remaining = balance?.lt(0) ? ZERO_AMOUNT : balance;
        openOrderQty = addTurnoverAmounts(openOrderQty, remaining);
        const delivery = order[5] && order[5] >= "0002-01-01" ? order[5] : null;
        if (remaining?.gt(0) && delivery && (!nextDeliveryDate || delivery < nextDeliveryDate)) nextDeliveryDate = delivery;
      }
      const availabilityComplete = calendar(horizon.previous.from, horizon.current.to)
        .every(date => stockAt(pair, followingDates.get(date)!).quantity?.gt(0));
      const risk = evaluateTurnoverRisks({
        closingQty: amountNumber(closing.quantity), closingCost: amountNumber(closing.cost), closingCostExact: closing.cost,
        stockDays, periodQuantity: periodSales.quantity,
        recentQuantity: horizon.sales.quantity,
        sales14Quantity: windows.find(window => window.days === 14)?.sales.quantity ?? null, dailyQuantity: amountNumber(dailyQuantity),
        change: horizon.quantityChange, availabilityComplete, daysWithoutMovement, noSalesHistory: lastSaleDate === null,
        stockAgeDays, openOrderQty: amountNumber(openOrderQty), nextDeliveryDate, minimumStock: pair.minimum, asOf: shiftDate(to, -1)
      }, pair.norms);
      const quantityRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "quantity"), averageQty, days);
      const costRatio = exactTurnoverRatios(getTurnoverAmount(periodSales, "cost"), averageCost, days);
      const observedDays = daily.filter((day) => day.quantity !== null).length;
      const warehouse = params.warehouse ? source.warehouses.find((value) => value.key === params.warehouse) : null;
      // Without verified supplier receipts for the whole period a missing receipt is not a zero purchase.
      const purchases = !certifyPurchases ? null : pair.purchases ?? { quantity: ZERO_AMOUNT, cost: ZERO_AMOUNT };
      const row: TurnoverRow = {
        key: `${pair.key}/${from}/${to}`, name: pair.item.name, sku: pair.sku, article: pair.item.article,
        barcodes: pair.barcodes, storeKey: pair.store === UNKNOWN ? null : pair.store, storeName: pair.storeName,
        warehouseKey: params.warehouse ?? null, warehouseName: warehouse?.name ?? (params.warehouse ? `Склад ${params.warehouse}` : "Все склады"),
        categoryKey: pair.category, categoryName: pair.categoryName, brandKey: pair.brand, brandName: pair.brandName, unit: pair.unit,
        rootGroupKey: pair.rootGroupKey, rootGroupName: pair.rootGroupName,
        ...turnoverAmounts({ openingQty: opening.quantity, closingQty: closing.quantity, averageQty, openingCost: opening.cost,
          closingCost: closing.cost, averageCost, openOrderQty, purchaseQty: purchases?.quantity ?? null, purchaseCost: purchases?.cost ?? null }),
        ...(averageUsesEstimate(averageCost, daily) ? { stockCostEstimated: true } : {}),
        ...(opening.cost !== null && opening.stockCostEstimated ? { openingCostEstimated: true } : {}),
        ...(closing.cost !== null && closing.stockCostEstimated ? { closingCostEstimated: true } : {}),
        ...(idleMember && closing.quantity?.gt(0) ? { idleStock: true as const } : {}),
        ...(idleWindows ? { idlePrevMonth: idleWindows.verdict("month", pair.store, pair.sku),
          idlePrevQuarter: idleWindows.verdict("quarter", pair.store, pair.sku) } : {}),
        periodSales, comparisonSales, ...salesChanges(periodSales, comparisonSales), windows,
        turnoverQty: quantityRatio.coefficient, turnoverQtyDays: quantityRatio.days,
        turnoverCost: costRatio.coefficient, turnoverCostDays: costRatio.days, stockDays, lastSaleDate, daysWithoutMovement,
        noSalesHistory: lastSaleDate === null, observedDays, expectedDays: days,
        outOfStockDays: observedDays === days ? daily.filter(day => day.quantity!.lte(0)).length : null,
        costCoveragePct: exposure === null ? null : exposure.isZero() ? 100 : amountNumber(multiplyTurnoverAmounts(valued, 100).div(exposure)),
        nextDeliveryDate, ...risk, daily: []
      };
      return { row, daily, zero };
    };
    if (params.sku && search) for (const [key, pair] of pairs) {
      if (!matchesCatalogSearch(pair.item, search) && !pair.barcodes.some(code => code.toLocaleLowerCase("ru").includes(search))) pairs.delete(key);
    }
    for (const pair of pairs.values()) {
      if (pair.category && !categoryOptions.has(pair.category) && !isExcludedCategory(pair.category)) {
        categoryOptions.set(pair.category, { key: pair.category, name: pair.categoryName });
      }
      if (pair.brand) brandOptions.set(pair.brand, pair.brandName); else missingBrand = true;
      missingUnit ||= pair.unit.startsWith("Единица не указана");
      unknownStore ||= pair.store === UNKNOWN;
    }
    const batchRows: TurnoverRow[] = [];
    const collect = (pair: Pair, calculated: CalculatedPair, eligible: boolean, networkIdle: boolean) => {
      const { row, daily, zero } = calculated;
      if (zero && !row.idleStock && !(networkIdle && getTurnoverAmount(row, "closingQty")?.isZero() === false)) return;
      missingPeriodSales ||= !hasTurnoverAmount(row.periodSales, "quantity");
      missingWindowSales ||= row.windows.some(window => !hasTurnoverAmount(window.sales, "quantity") || !hasTurnoverAmount(window.previousSales, "quantity"));
      if (includeCosts && !standardQuantity) missingMoney ||= !hasTurnoverAmount(row.periodSales, "cost") || !hasTurnoverAmount(row, "averageCost");
      if (!params.includeIncomplete && !eligible) {
        if (params.risk === "all" || row.risks.includes(params.risk)) excludedIncompleteRows++;
        return;
      }
      if (params.risk === "all" || row.risks.includes(params.risk)) {
        mergeDaily(reportDaily, daily);
        if (consolidateStores || params.groupBy === "store" || params.groupBy === "category" || params.groupBy === "brand") {
          const key = rollupKey(row, pair.unitToken);
          let days = groupedDaily.get(key);
          if (!days) { days = new Map(); groupedDaily.set(key, days); }
          mergeDaily(days, daily);
        }
      }
      const keepDaily = !consolidateStores && (params.auditGroup === row.key
        || (params.profile === "full" && retainSkuAudit)
        || Boolean(standardHistory));
      if (keepDaily) {
        const display = daily.map(dailyDto);
        if (standardHistory) standardHistory.retain(row, display);
        else row.daily = display;
      }
      unitByRow.set(row.key, pair.unitToken);
      batchRows.push(row);
    };
    if (!consolidateStores) {
      for (const pair of pairs.values()) {
        const calculated = makeRow(pair);
        collect(pair, calculated, includeTurnoverRow(calculated.row, params), false);
      }
    } else {
      // Certify and admit a network SKU before committing any of its stores to totals.
      // Buffer daily rows for just one SKU, including offsets at stores with negative stock.
      const members = new Map<string, Pair[]>();
      for (const pair of pairs.values()) {
        const group = members.get(pair.sku);
        if (group) group.push(pair); else members.set(pair.sku, [pair]);
      }
      for (const [sku, pairs] of members) {
        const calculated = pairs.map(makeRow);
        const idle = certifyIdleStock && !uncertifiedIdleSkus.has(sku) && !activityInNetwork.has(null)
          && !activityInNetwork.has(sku) && sumTurnoverAmounts(calculated, ({ row }) => getTurnoverAmount(row, "closingQty"))?.gt(0) === true;
        if (idle) idleNetworkSkus.add(sku);
        const eligible = calculated.map(({ row }) => includeTurnoverRow(row, params));
        const active = calculated.some(({ row }, i) => !row.idleStock && eligible[i]
          && (params.risk === "all" || row.risks.includes(params.risk)));
        calculated.forEach((value, i) => collect(pairs[i]!, value, idle || (active && eligible[i]!), idle));
      }
    }
    // SKU partitions are disjoint and contain all stores of each item. Resolve
    // transfers before dropping the workbook-only fields of preview rows.
    if (params.profile !== "sample") {
      const planned = planTurnoverTransfers(params.includeIncomplete ? batchRows : riskFiltered(batchRows));
      if (planned.length) {
        const transferRows = new Map<string, TurnoverRow>();
        for (const row of batchRows) transferRows.set(`${row.storeKey}\u0000${row.sku}\u0000${row.unit}`, row);
        for (const transfer of planned) {
          transfers.push(transfer);
          for (const store of [transfer.fromStoreKey, transfer.toStoreKey]) {
            const row = transferRows.get(`${store}\u0000${transfer.sku}\u0000${transfer.unit}`);
            if (row) row.recommendations.push({ code: "transfer", action: "Рассмотреть межфилиальное перемещение",
              reason: `${transfer.fromStoreName} → ${transfer.toStoreName}: ${transfer.quantity.toFixed(3)} ${transfer.unit}; альтернатива закупке, ограничена излишком отправителя и потребностью получателя с учётом открытых заказов.` });
          }
        }
      }
    }
    if (consolidateStores) {
      // A batch holds every store of its SKUs, so their exact daily amounts can be compacted right away.
      for (const row of rollUp(riskFiltered(batchRows))) {
        if (row.daily.length) consolidatedHistory.retain(row, row.daily);
        consolidatedRows.push(row);
      }
      groupedDaily.clear();
    }
    for (const row of batchRows) {
      if (!compactPreview) { atomicRows.push(row); continue; }
      const preview = previewRow(row);
      compactPreview.rows.push(preview);
      compactPreview.inputs.set(preview, {
        comparisonSales: row.comparisonSales, excessQty: row.excessQty, deficitQty: row.deficitQty,
        recommendedOrderQty: row.recommendedOrderQty, openOrderQty: row.openOrderQty, costCoveragePct: row.costCoveragePct,
        exact: row.exact, stagnantCost: row.stagnantCost,
        velocity: getTurnoverAmount(row.windows.find(window => window.days === params.horizon)!.sales, "averageDailyQty")
      });
    }
  }

  function rollUp(members: TurnoverRow[]): TurnoverRow[] {
    const grouped = new Map<string, { name: string; rows: TurnoverRow[] }>();
    for (const row of members) {
      const name = consolidateStores ? row.name : params.groupBy === "store" ? row.storeName : params.groupBy === "category" ? row.categoryName : row.brandName;
      const key = rollupKey(row, unitByRow.get(row.key)!);
      const group = grouped.get(key);
      if (group) group.rows.push(row); else grouped.set(key, { name, rows: [row] });
    }
    return [...grouped].map(([key, group]) => {
      const row = aggregateRows(group.rows, consolidateStores ? `sample\u0000${key}/${params.from}/${params.to}` : key,
        group.name, dayCount(params.from, params.to), params,
        consolidateStores && idleNetworkSkus.has(key),
        [...groupedDaily.get(key)!.values()].sort((a, b) => a.date.localeCompare(b.date)),
        consolidateStores || retainSkuAudit || params.auditGroup === key);
      if (consolidateStores && !params.warehouse) row.warehouseName = "Все склады";
      return row;
    });
  }

  function riskFiltered<R extends Atom>(rows: R[]): R[] {
    const risk = params.risk;
    return risk === "all" ? rows : rows.filter(row => row.risks.includes(risk));
  }
  const batchSkus = selectedSkus ?? source.batchSkus.filter(key => !blockedSkuKeys.has(key));
  // Unit prices: accounting → document → latest assigned purchase price (outlet → city → network) → history → recount.
  // The selection is valued; every retail outlet may lend a purchase price, so a store filter never narrows donors.
  const priceDirectory = priceProof ? await loadPriceDirectory(db) : null;
  const rawStoreNames = new Map(directory.stores.map(({ key, name }) => [key, name]));
  const priced = priceDirectory
    ? buildPriceStores(storeIndex, rawStoreNames, priceDirectory.priceKinds, new Set(selectedPhysical.map(({ key }) => key)))
    : { stores: [] as PriceStore[], donors: [] as PriceStore[] };
  const priceStoreKeys = priced.stores.map(({ key }) => key);
  const assignedKinds = new Set([...priced.stores, ...priced.donors].map(({ priceKind }) => priceKind).filter((kind): kind is string => !!kind));
  const priceKinds: PriceKind[] = (priceDirectory?.kinds ?? []).filter(({ key }) => assignedKinds.has(key));
  const bySku = <T extends [string, string, string | null]>(rows: T[]) => {
    const groups = new Map<string, T[]>();
    for (const row of rows) { const group = groups.get(row[1]); if (group) group.push(row); else groups.set(row[1], [row]); }
    return groups;
  };
  const ages = batchSkus.length ? await queryPacket<PositionAges>(db, positionAgesQuery(params, sourceStoreKeys, batchSkus, history))
    : { lastSales: [], firstStock: [] };
  const lastSales = bySku(ages.lastSales), firstStock = bySku(ages.firstStock);
  const batches: string[][] = [];
  for (let offset = 0; offset < batchSkus.length; offset += FACT_BATCH_SKUS) batches.push(batchSkus.slice(offset, offset + FACT_BATCH_SKUS));
  const runner: BatchRunner = {
    primary: db,
    concurrency: config.TURNOVER_PARALLEL_BATCHES,
    exportSnapshot: async () => {
      const [row] = await db.$queryRaw<Array<{ id: string }>>`select pg_export_snapshot() as id`;
      if (!row || !/^[0-9A-F-]+$/i.test(row.id)) throw new Error("Не удалось получить снимок данных отчёта оборачиваемости");
      return row.id;
    },
    openWorker: async (snapshot, work) => {
      await prisma.$transaction(async (client) => {
        // The id was validated above: SET TRANSACTION SNAPSHOT accepts no bind parameters.
        await client.$executeRawUnsafe(`set transaction snapshot '${snapshot}'`);
        await work(client);
      }, { isolationLevel: "RepeatableRead", timeout: TURNOVER_TIMEOUT_MS });
    }
  };
  const readFacts = (client: SourceClient, keys: string[], series = true) => queryPacket<FactBatch>(client, sourceSql(keys, { series }));
  const readPrices = async (client: SourceClient, keys: string[]) => priceProof
    ? loadPriceFacts(client, priceStoreKeys, priceKinds.map(({ key }) => key), keys, sourceTo, priceProof) : null;
  const apply = (facts: FactBatch, priceFacts: PriceFacts | null, index: number) => {
    processBatch(facts, batches[index]!, priceProof && priceFacts
      ? new Valuation(priced.stores, priced.donors, priceKinds, priceFacts, priceProof.cutoff)
      : null);
  };
  // Every connection shares this transaction's snapshot and batches are applied in order, so the
  // result equals a sequential run. A few items are found by index; for a whole assortment both
  // daily series are read once in table order, which random index reads per batch cannot match.
  if (runner.concurrency < 3 || batches.length <= INDEXED_BATCHES) {
    await consumeBatchesInOrder(batches, async (client, keys) => ({ facts: await readFacts(client, keys), priceFacts: await readPrices(client, keys) }),
      ({ facts, priceFacts }, index) => apply(facts, priceFacts, index), runner);
  } else {
    await consumeLanesInOrder<[FactBatch, PriceFacts | null, StockFact[], SaleFact[]]>(batches.length, [
      groupedLane(batches, (client, keys) => readFacts(client, keys, false), (facts, keys) => ({
        stock: [], sales: [], orders: facts.orders.filter(row => keys.has(row[1])), receipts: facts.receipts.filter(row => keys.has(row[1])),
        purchases: facts.purchases.filter(row => keys.has(row[1])), barcodes: facts.barcodes.filter(row => keys.has(row[0]))
      })),
      groupedLane(batches, readPrices, (facts, keys) => facts && ({
        prices: facts.prices.filter(row => keys.has(row.sku)), recounts: facts.recounts.filter(row => keys.has(row.sku))
      })),
      client => openSeries<StockFact>(client, "stock", sourceSql(batchSkus, { partition: "stock" })),
      client => openSeries<SaleFact>(client, "sales", sourceSql(batchSkus, { partition: "sales" }))
    ], ([facts, priceFacts, stock, sales], index) => apply({ ...facts, stock, sales }, priceFacts, index), runner);
  }
  const visibleFull = riskFiltered(atomicRows);
  let rows: TurnoverRow[];
  if (consolidateStores) rows = consolidatedRows;
  else if (params.groupBy === "sku") rows = visibleFull;
  else if (params.groupBy === "day") rows = [];
  else rows = rollUp(visibleFull);
  const sortValue = (row: TurnoverRow): number | null => params.sort === "no-movement" ? row.daysWithoutMovement
    : params.sort === "sales-decline" ? row.quantityChange.pct
    : params.mode === "money" ? row.turnoverCost : row.turnoverQty;
  rows.sort((a, b) => {
    if (params.sort === "name") return params.groupBy === "sku"
      ? compareTurnoverPresentationRows(a, b, params.profile !== "sample")
      : a.name.localeCompare(b.name, "ru") || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    if (params.sort === "stock-cost") {
      const left = a.closingCost, right = b.closingCost;
      if (left !== null && right !== null && left !== right) return right - left;
      if (a.exact?.closingCost !== undefined || b.exact?.closingCost !== undefined) {
        const leftExact = getTurnoverAmount(a, "closingCost"), rightExact = getTurnoverAmount(b, "closingCost");
        if (leftExact === null && rightExact !== null) return 1;
        if (rightExact === null && leftExact !== null) return -1;
        if (leftExact !== null && rightExact !== null) {
          const order = rightExact.cmp(leftExact);
          if (order) return order;
        }
      } else if (left === null && right !== null) return 1;
      else if (right === null && left !== null) return -1;
    } else {
      const left = sortValue(a), right = sortValue(b);
      if (left === null && right !== null) return 1;
      if (right === null && left !== null) return -1;
      if (left !== null && right !== null && left !== right) return params.sort === "no-movement" ? right - left : left - right;
    }
    return a.name.localeCompare(b.name, "ru") || a.key.localeCompare(b.key);
  });
  const allAtoms: Atom[] = compactPreview?.rows ?? atomicRows;
  const visiblePreview = compactPreview && riskFiltered(compactPreview.rows)
    .sort((a, b) => compareTurnoverPresentationRows(a, b, true));
  const visibleAtomic = visiblePreview ?? visibleFull;
  const displayRows = visiblePreview ?? rows;
  const totals = buildTurnoverTotals(visibleAtomic, unitByRow, reportDaily, pieceUnitKeys, params, inputs);
  if (standardQuantity) missingMoney = visibleAtomic.some(row => !hasTurnoverAmount(row, "averageCost") || !hasTurnoverAmount(row.periodSales, "cost"));
  const expectedDates = calendar(params.from, params.to);
  const missingStockDates = expectedDates.filter((date) => !snapshots.has(shiftDate(date, 1)));
  const observedDays = expectedDates.length - missingStockDates.length;
  const warningSet = new Set<string>();
  if (history) warningSet.add(`${legacyNote(history.liveFrom)} Последняя продажа товара до этой даты ищется не раньше ${history.from.split("-").reverse().join(".")}.`);
  if (!certifyIdleStock) warningSet.add("Нельзя подтвердить отсутствие продаж, возвратов и закупок: за выбранный период загрузка розничных отчётов, чеков или поступлений не полностью проверена.");
  if (!params.includeIncomplete) {
    if (!standardQuantity) warningSet.add("Итоги рассчитаны по включённым товарам и магазинам. В выборку входят и остатки без продаж и закупок. Нерассчитанные значения не заменены нулями.");
    if (excludedIncompleteRows) warningSet.add(`Исключено строк без полного расчёта: ${excludedIncompleteRows}. Включите строки без полного расчёта, чтобы проверить исходные данные.`);
  }
  if (!allAtoms.length) warningSet.add("Фильтрам не соответствуют наблюдаемые остатки, продажи или открытые заказы; отсутствие строк не доказывает нулевые продажи до начала доступной истории.");
  if (params.auditGroup && !displayRows.some((row) => row.key === params.auditGroup)) warningSet.add("Строка запрошенного дневного аудита не найдена в текущем составе отчёта; сформируйте отчёт заново.");
  if (requestedTo) {
    const day = (value: string) => value.split("-").reverse().join(".");
    warningSet.add(`Период сокращён до последнего загруженного и проверенного дня ${day(shiftDate(params.to, -1))}: дни ${day(params.to)}–${day(shiftDate(requestedTo, -1))} ещё не завершены или не загружены, по ним нет отчётов о продажах и снимков остатков.`);
  }
  if (missingStockDates.length) warningSet.add(`Нет обязательных дневных снимков: ${missingStockDates.length} из ${expectedDates.length}. Средние остатки и зависимые коэффициенты недоступны, снимки не переносятся вперёд.`);
  if (!snapshots.has(params.from)) warningSet.add("Нет снимка точно на начало периода; начальные остатки неизвестны.");
  if (missingPeriodSales) warningSet.add("Не во все дни выбранного периода есть проведённый розничный отчёт магазина либо подтверждение пустого дня по отчётам и чекам; продажи соответствующих строк — н/д, а не ноль.");
  if (!standardQuantity && missingWindowSales) warningSet.add("Часть окон 7/14/30 дней не покрыта историей розничных отчётов; сравнение этих окон недоступно.");
  if (lateClosedShiftDays.size) warningSet.add(`Смена закрыта на следующий день: для ${lateClosedShiftDays.size} дней магазинов (${new Set([...lateClosedShiftDays].map((entry) => entry.split("|")[0])).size}) нет отчёта за сам день, но все его чеки вошли в отчёт, сформированный не позднее следующего дня. День считается закрытым без продаж, продажи учтены в день формирования отчёта (дата 1С).`);
  if (receiptsWithoutRetailReport) warningSet.add("В части дней есть проведённые чеки, но нет розничного отчёта магазина (возможна незакрытая смена); продажи этих дней неизвестны, не заменены нулём и не смешаны с чеками.");
  if (missingMoney) warningSet.add("Часть денежных показателей недоступна из-за пропусков снимков или учётных цен. Нулевая, отрицательная или пустая цена не считается бесплатным товаром и не заменяется более старой ценой.");
  if (!standardQuantity && (!source.brands.length || missingBrand)) warningSet.add("Справочник брендов не заполнен или привязки отсутствуют. Бренд по названию товара не угадывается.");
  if (missingUnit) warningSet.add("У части SKU нет подтверждённой базовой единицы. Такие SKU не суммируются между собой и не участвуют в перемещениях.");
  if (visibleAtomic.length && totals.overall.unit === null) warningSet.add("Общее количество, количественные коэффициенты и дни запаса не рассчитаны: в отборе разные или неизвестные базовые единицы. Денежные суммы не зависят от единиц.");
  if (!standardQuantity) {
    if (params.norms.defaults.highStockCost === null) warningSet.add("Денежный порог высокого запаса по умолчанию не задан; правило замораживания средств применимо только к категориям с явно заданным порогом.");
    warningSet.add("Себестоимость продаж рассчитана по количеству и цене на момент розничного отчёта, а не по бухгалтерскому списанию партий; розничная выручка не участвует в коэффициенте.");
    warningSet.add("Исторические статусы заказов не версионируются: учтены текущие незакрытые проведённые заказы, созданные до даты отчёта, за вычетом проведённых к той дате поступлений.");
    warningSet.add("Штрихкоды получены из проведённых чеков до конца периода; это наблюдаемые значения, не полный справочник карточек товара.");
  }
  categoryOptions.set(UNKNOWN, { key: UNKNOWN, name: "Категория не указана" });
  brandOptions.set(UNKNOWN, "Бренд не указан");
  const emptyAmount = !excludedIncompleteRows && snapshots.has(params.to) ? ZERO_AMOUNT : null;
  const stockCost = allAtoms.length ? sumTurnoverAmounts(allAtoms, row => getTurnoverAmount(row, "closingCost")) : emptyAmount;
  const costCoverages = allAtoms.map(row => inputs(row).costCoveragePct);
  const sumFrozen = (threshold: "d30" | "d60" | "d90") => allAtoms.length
    ? sumTurnoverAmounts(allAtoms, row => getTurnoverAmount(inputs(row).stagnantCost, threshold)) : emptyAmount;
  if (output.kind === "preview") output.rows = visiblePreview ?? rows.map(previewRow);
  else output.rows = rows;
  return {
    params, comparison: { from: params.comparisonFrom, to: params.comparisonTo, days: expectedDates.length }, norms,
    rows: output.rows, daily: retainReportDaily ? [...reportDaily.values()].sort((a, b) => a.date.localeCompare(b.date) || a.unit.localeCompare(b.unit, "ru")).map(dailyDto) : [], transfers,
    totals, excludedIncompleteRows, populationFiltered: params.includeIncomplete ? undefined : true, idleStockCertified: certifyIdleStock,
    ...(idleWindows ? { idleWindows: idleWindows.windows } : {}),
    summary: {
      rowCount: params.groupBy === "day" ? reportDaily.size : output.rows.length,
      totalRowCount: allAtoms.length, skuCount: new Set(allAtoms.map((row) => row.sku)).size,
      ...turnoverAmounts({ stockCost, frozen30Cost: sumFrozen("d30"), frozen60Cost: sumFrozen("d60"), frozen90Cost: sumFrozen("d90") }),
      ...(stockCost !== null && allAtoms.some(row => row.closingCostEstimated) ? { stockCostEstimated: true } : {}),
      noSalesCount: allAtoms.filter((row) => row.risks.includes("no-sales")).length,
      overstockCount: allAtoms.filter((row) => row.risks.includes("overstock")).length,
      deficitCount: allAtoms.filter((row) => row.risks.includes("deficit")).length,
      stagnantCount: allAtoms.filter((row) => row.risks.includes("stagnant")).length,
      costCoveragePct: !costCoverages.length ? null : costCoverages.some((value) => value === null) ? null
        : costCoverages.reduce<number>((total, value) => total + value!, 0) / costCoverages.length,
      stockCoveragePct: observedDays / expectedDates.length * 100
    },
    options: {
      stores: sortOptions([
        ...storeIndex.stores.filter((store) => params.storeScope === "all" || store.retailActive
          || selectedPhysical.some((selected) => selected.key === store.key)).map(({ key, name }) => ({ key, name })),
        ...(unknownStore ? [{ key: UNKNOWN, name: "Магазин не указан" }] : [])
      ]),
      warehouses: physicalWarehouses,
      categories: sortOptions([...categoryOptions.values()]),
      brands: sortOptions([...brandOptions].map(([key, name]) => ({ key, name }))),
      skus: sortOptions([...items.values()].filter(item => !item.folder)
        .map((item) => ({ key: item.key, name: `${item.name}${item.article ? ` · ${item.article}` : ""}` })))
    },
    coverage: {
      firstStockDate: source.bounds.firstStock, lastStockDate: source.bounds.lastStock,
      firstSalesDate: source.bounds.firstSales, lastSalesDate: source.bounds.lastSales,
      missingStockDates, observedDays, expectedDays: expectedDates.length, requestedTo
    },
    methodology: [
      ...(priceProof ? [
        priceProof.legacyCostsBefore
          ? `История себестоимости подтверждена с ${priceProof.legacyCostsBefore}; до этой даты применяются архивные документы установки себестоимости с начала их месяца.`
          : `История себестоимости подтверждена с ${priceHistoryFrom}; более ранние продажи не оцениваются.`,
        `Закупочные цены — из подтверждённой загрузки до ${priceProof.cutoff} (не включая этот момент).`
      ] : []),
      "Период API [from,to), правая граница исключена; даты — сохранённые календарные даты 1С без пересчёта часового пояса. Текущий остаток означает конец выбранного периода, не сегодняшний остаток.",
      "Снимок на следующую полночь — конец предыдущего рабочего дня. Начало и конец периода — точные снимки from и to. Средний остаток — взвешенное среднее только положительных дневных закрытий: крайние даты имеют вес ½, остальные — 1. При единственном закрытии вес 1. Пропуск делает результат неизвестным. SKU, отсутствующий в существующем сетевом снимке, имеет нулевой остаток.",
      "Продажи и возвраты — строки проведённых неудалённых отчётов о розничных продажах. Возвраты уменьшают количество и розничную сумму один раз, независимо от записанного знака. Перемещения, списания и корректировки не считаются продажами, но уже отражены в остатках.",
      "День без розничного отчёта считается нулевым только при проверенной полной загрузке розничных отчётов и чеков за этот день и отсутствии проведённых чеков физического магазина. Чеки при отсутствии отчёта могут означать незакрытую смену: такой день остаётся н/д. Непроверенные, текущие и будущие дни не превращаются в нули.",
      "Закрытие смены: 1С датирует отчёт о розничных продажах моментом формирования, смена длится не более 24 часов. День без отчёта считается закрытым только если ВСЕ его проведённые чеки привязаны к проведённым отчётам, сформированным в тот же день или на следующий (строго D+1). Такой день не продаёт: продажи остаются на дате отчёта. Более позднее закрытие, чек без привязки или отчёт вне загруженного окна оставляют день н/д.",
      "Среднедневные продажи за произвольный период делятся на max(1,N−1). Оперативные окна делятся на настоящие 7/14/30 календарных дней; предыдущее окно той же длины непосредственно предшествует текущему. Процент при нулевой/отрицательной базе не рассчитывается.",
      "Стоимость: подтверждённая учётная цена (активный регистр точного магазина/SKU/характеристики → документ установки этого магазина → общий документ) имеет приоритет. Если учётной цены нет, применяется расчётная оценка: последняя известная назначенная закупочная цена на текущую дату (свой магазин → город → другая точка сети), затем историческая закупочная цена магазина и пересчёт товара. Оценка отмечена «расчётная» и не является бухгалтерской себестоимостью. Неизвестная характеристика не получает цену базовой характеристики.",
      "Розничные продажи и возвраты оцениваются на точное время отчёта, включая цену с тем же временем. Для снимка остатка цена ровно на его время не включается. Количество × цена — сопоставимая оценка по учётной цене, не фактическая стоимость партий. Выручка показана отдельно в исходных суммах 1С, с содержащимся в них НДС.",
      "Количество группируется по базовой единице 1С, а не по её отображаемому названию. Литры, килограммы и штуки не складываются.",
      "Магазин — физическая точка: ключи catalog_magaziny с одинаковым точным адресом от «г.» объединяются, остатки и продажи юридических лиц суммируются, а себестоимость каждого исходного ключа применяется до объединения. По умолчанию retail-охват включает только физические магазины с проведёнными розничными отчётами; офисы и отделы доступны явно через storeScope=all. Склад по умолчанию — склад выбранного магазина; удалённые и помеченные «не использовать» склады исключены.",
      "excludeZero исключает только подтверждённые нулевые строки за весь период в выбранном режиме. Пропуски, ненулевой остаток и движения, взаимно погашающиеся в итоговой сумме, не считаются нулевой строкой.",
      "По умолчанию в отбор входят строки с полным расчётом и товары с положительным конечным остатком без продаж, возвратов и закупок за проверенный период. Закупка — проведённое поступление товара, а не заказ поставщику. Дни оборота при нулевых продажах не определены. includeIncomplete=true дополнительно возвращает прочие строки с недоступными значениями.",
      "Классификация — текущая товарная группа карточки, иначе ближайшая папка номенклатуры. Фильтр родительской категории включает потомков по связям справочника. Исключённые ветки и отдельные расходники не входят в расчёт. SKU отбирается по точной ссылке. Нормативы наследуются от родительских папок к ближайшей категории. Историческая классификация и бренды из названий не восстанавливаются.",
      "Дни без движения считаются до последнего дня выбранного периода по последней положительной продаже SKU в конкретном магазине за всю доступную историю; возвраты её не обновляют. При полном отсутствии продаж возраст без движения ограничен первой наблюдаемой положительной доступностью SKU.",
      "Дни запаса = конечный остаток / среднедневные нетто-продажи выбранного горизонта. Цель 30 дней — редактируемое прикладное значение, не норма 1С. Целевое количество = max(спрос × max(целевые дни, известный срок поставки), известный минимум карточки); открытые заказы вычитаются из заказа. Нулевой наблюдаемый спрос не создаёт заказ только ради минимума. Денежный порог и срок поставки неизвестны, пока явно не заданы; минимум карточки используется лишь при подтверждённом сопоставлении магазина с нормативным полем 1С.",
      "Риски и решения консультативны. Падение спроса и стабильность требуют положительных остатков на всех дневных закрытиях обоих окон. Открытые заказы уменьшают рекомендуемый заказ; срок поставки расширяет целевой горизонт, если задан. Дата ожидаемой поставки берётся из документа заказа и может быть просрочена.",
      "Перемещения — тот же SKU и подтверждённая единица между разными магазинами; общий объём ограничен излишком донора и потребностью получателя после открытых заказов. Заказы и остатки не изменяются.",
      "Итоговая денежная сумма неизвестна, если неизвестен любой её компонент. Покрытие стоимости строки — доля оценённого абсолютного количества остатков и движений до взаимозачёта; сводное покрытие — среднее процентов строк без сложения разных физических единиц.",
      "Счётчики рисков и суммы сводки относятся к SKU/магазинам после фильтров измерений и поиска, до фильтра риска и группировки. Количество видимых строк — после группировки. Групповые коэффициенты пересчитаны из сумм; риски и рекомендации групп — сводка атомарных правил, не новая классификация суммы.",
      "Общий итог и итоги магазинов относятся ко всему отбору после фильтров, независимо от страницы. Средний остаток пересчитывается по суммарным дневным остаткам соответствующего отбора; коэффициент равен продажам, делённым на средний остаток. Количества суммируются только для одной известной базовой единицы. Пустой отбор не подтверждает нулевую историю.",
      "В профиле sample каждая строка — один SKU: дневные количества, денежные остатки и продажи объединены по всем выбранным магазинам и складам; средние и коэффициенты пересчитаны из объединённых значений. Разные SKU и их учётные единицы не смешиваются. rows.daily сохраняется для всех товаров, а общий daily не дублируется.",
      "В аналитических профилях общий daily передаёт дневные значения выбранной совокупности и фильтра риска раздельно по единицам. В группировке по дням основной лист Excel использует только daily; rows пуст, окна 7/14/30 по каждой отдельной дате не формируются. В остальных аналитических группировках подробный rows.daily передаётся при выборе конкретного SKU либо только для строки с точным ключом auditGroup при неизменных применённых фильтрах и группировке."
    ],
    warnings: [...warningSet], generatedAt: new Date().toISOString()
  };
}
