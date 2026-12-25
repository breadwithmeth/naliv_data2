import ExcelJS from "exceljs";
import { ZERO_AMOUNT, addTurnoverAmounts, chronologicalTurnoverStock, getTurnoverAmount, multiplyTurnoverAmounts, type Decimal } from "../turnover-decimal.js";
import { exactTurnoverRatios } from "../turnover-domain.js";
import { formatTurnoverCoefficientRange } from "../turnover-coefficient-workbook.js";
import { TurnoverExactFilterAmounts } from "../turnover-exact-filter-amounts.js";
import { PROFIT_LABEL, PROFIT_NOTE, PURCHASE_LABEL, PURCHASE_QTY_LABEL, RETAIL_LABEL, RETAIL_NOTE, turnoverUnitDisplayName, turnoverUnitLabels } from "../turnover-presentation.js";
import { idleWindowTotals, previewUnitKey, previousCalendarWindows, type IdleWindowKey } from "../turnover-scope-totals.js";
import type { TurnoverStandardReport, TurnoverStandardRow } from "../turnover-types.js";
import { EXCEL_NBSP, NOT_CALCULATED, PARTIAL, EXCLUDED, EMPTY, IDLE_NOT_CALCULATED, PROFIT_FORMAT, CURRENCY, MONEY_SUFFIX, AMOUNT_FORMAT, QUANTITY_FORMAT, STOCK_CENTS_BITS, STOCK_LIMIT, UNSAFE_STOCK_PEAK, productField, summaryField, type Bounds, type UnitAmount, type Position, type Stock, type Scope, type NamedScope, type StoreScope, type Layout, type MoneyField, type Sale, type Amount, type CellResult, type Measure, type GridValue, type GridStyle, amount, scope, namedScope, excelValue, literal, comma, unbreakable, russianNumber, fixedHundredths, ifNonempty, writeAmount, record } from "./helpers.js";

export class TurnoverFilterSummary {
  private readonly hiddenLetters: readonly string[];
  private readonly sortId: string;
  private readonly sortIdRange: string;
  private readonly exact: Record<MoneyField | "quantity", TurnoverExactFilterAmounts>;
  private readonly dailyStart = summaryField.end;
  /** Hidden daily closing quantities, following the daily stock costs. */
  private readonly quantityStart: number;
  private readonly quantityDays: number;
  private firstTotal = 0;
  private lastTotal = 0;
  private readonly certified: boolean;
  private readonly unitIndexes = new Map<string | null, number>();
  private readonly unitLabels: string[] = [];
  private readonly overall: Scope;
  private readonly allRows: TurnoverStandardRow[] = [];
  private readonly windows: TurnoverStandardReport["idleWindows"];
  private readonly stores = new Map<string | null, StoreScope>();
  private categoryId = 0;
  private store?: StoreScope;
  private category?: NamedScope;

  constructor(
    private readonly sheet: ExcelJS.Worksheet,
    report: TurnoverStandardReport,
    private readonly firstHelper: number,
    private readonly splitStores: boolean,
    private readonly layout: Layout,
    private readonly periodDays: number
  ) {
    this.overall = scope(periodDays);
    const fallback = previousCalendarWindows(report.params.from);
    this.windows = report.idleWindows ?? {
      month: { ...fallback.month, certified: false }, quarter: { ...fallback.quarter, certified: false }
    };
    this.certified = report.idleStockCertified === true;
    const canonicalLabels = turnoverUnitLabels(report.totals.byUnit);
    for (const row of report.rows) {
      const key = previewUnitKey(row);
      if (this.unitIndexes.has(key)) continue;
      this.unitIndexes.set(key, this.unitLabels.length + 1);
      this.unitLabels.push(key === null ? "Без единицы" : key === "unit:pieces" ? "шт" :
        canonicalLabels.get(key) ?? turnoverUnitDisplayName(row.unit, row.daily[0]?.unitKey));
    }
    this.quantityDays = layout.ratios ? periodDays : 0;
    this.quantityStart = this.dailyStart + periodDays;
    this.hiddenLetters = Array.from({ length: this.quantityStart + this.quantityDays }, (_, offset) => {
      const column = sheet.getColumn(firstHelper + offset);
      column.hidden = true;
      return column.letter;
    });
    const next = firstHelper + this.hiddenLetters.length;
    const sales = new TurnoverExactFilterAmounts(sheet, next, report);
    const excess = new TurnoverExactFilterAmounts(sheet, sales.nextColumn, report, "excess");
    const purchase = new TurnoverExactFilterAmounts(sheet, excess.nextColumn, report, "purchase");
    const revenue = new TurnoverExactFilterAmounts(sheet, purchase.nextColumn, report, "revenue");
    this.exact = { sales, excess, purchase, revenue, quantity: new TurnoverExactFilterAmounts(sheet, revenue.nextColumn, report, "quantity") };
    this.sortId = `$${sheet.getColumn(firstHelper - 1).letter}`;
    // Products with the blank rows between shops; the totals below never hold a product.
    const positionLimit = Math.min(1048576, Math.max(2, 1 + report.rows.length * (splitStores ? 2 : 1)));
    this.sortIdRange = `${this.sortId}$2:${this.sortId}$${positionLimit}`;
  }

  product(target: ExcelJS.Row, source: TurnoverStandardRow, sale: Sale, excess: Decimal | null) {
    const original = target.number;
    const key = previewUnitKey(source);
    const id = this.unitIndexes.get(key)!;
    const quantity = key === null ? null : getTurnoverAmount(source.periodSales, "quantity");
    const idle = this.certified && source.idleStock === true;
    const purchase = this.layout.purchase === undefined ? null : getTurnoverAmount(source, "purchaseCost");
    const revenue = this.layout.revenue === undefined ? null : getTurnoverAmount(source.periodSales, "revenue");
    const purchaseQty = this.layout.purchaseQty === undefined || key === null ? null : getTurnoverAmount(source, "purchaseQty");
    const values: Position = { row: original, idle, sale, excess, revenue, purchase, unit: id, quantity, purchaseQty };
    const storeKey = this.splitStores ? source.storeKey : null;
    let store = this.stores.get(storeKey);
    if (!store) {
      store = { categories: new Map(), rows: [],
        total: this.splitStores ? namedScope(this.periodDays, productField.store, this.stores.size + 1) : undefined };
      this.stores.set(storeKey, store);
    }
    let category = store.categories.get(source.rootGroupKey);
    if (!category) {
      category = namedScope(this.periodDays, productField.category, ++this.categoryId);
      store.categories.set(source.rootGroupKey, category);
    }
    this.store = store;
    this.category = category;
    store.rows.push(source);
    this.allRows.push(source);
    const categoryScope = category.scope;
    this.helper(target, productField.category, categoryScope.membership!.id);
    const units = [record(categoryScope, values, this.quantityDays), record(this.overall, values, this.quantityDays)];
    if (store.total) {
      const storeScope = store.total.scope;
      this.helper(target, productField.store, storeScope.membership!.id);
      units.push(record(storeScope, values, this.quantityDays));
    }
    this.recordStock(target, source, categoryScope.stock, store.total?.scope.stock);
    if (this.quantityDays) this.recordQuantity(target, source, key !== null, units);

    const position = `${this.sortId}$${original}`;
    // Sort moves the position ID with the visible data, not this shadow row.
    // Reuse the direct reference without a lookup when the product has not moved.
    this.helper(target, productField.visible, {
      formula: `IF(${position}=${original},SUBTOTAL(103,${position}),IFERROR(SUBTOTAL(103,INDEX(${this.sortIdRange},MATCH(${original},${this.sortIdRange},0))),0))`,
      result: 1
    });
    if (idle) this.helper(target, productField.idle, 1);
    if (sale.value !== null) {
      writeAmount(target, this.firstHelper + productField.sales, sale.value, this.exact.sales);
      if (sale.partial) this.helper(target, productField.partialSales, 1);
      if (sale.priced) this.helper(target, productField.pricedSales, 1);
    }
    if (excess !== null) writeAmount(target, this.firstHelper + productField.excess, excess, this.exact.excess);
    if (purchase !== null) writeAmount(target, this.firstHelper + productField.purchase, purchase, this.exact.purchase);
    if (revenue !== null) writeAmount(target, this.firstHelper + productField.revenue, revenue, this.exact.revenue);
    if (purchaseQty !== null) this.helper(target, productField.purchaseQty, purchaseQty.toNumber());
    if (revenue !== null && purchase !== null) {
      // Plain numbers are enough: a percentage is shown to hundredths, not summed exactly.
      this.helper(target, productField.pairRevenue, revenue.toNumber());
      this.helper(target, productField.pairPurchase, purchase.toNumber());
    }
    this.helper(target, productField.unit, id);
    if (quantity !== null) writeAmount(target, this.firstHelper + productField.quantity, quantity, this.exact.quantity, id - 1);
  }

  private recordStock(target: ExcelJS.Row, source: TurnoverStandardRow, category: Stock, store?: Stock) {
    const overall = this.overall.stock;
    let missing = false;
    let peak = ZERO_AMOUNT;
    for (let day = 0; day < this.periodDays; day++) {
      const cost = getTurnoverAmount(source.daily[day]!, "stockCost");
      if (cost === null) {
        missing = true;
        continue;
      }
      if (cost.isZero()) continue;
      const magnitude = cost.isNegative() ? cost.negated() : cost;
      if (magnitude.gte(STOCK_LIMIT)) {
        // No stock sum can be displayed while this product is visible.
        // Use a finite peak sentinel and never serialize an unsafe operand.
        peak = UNSAFE_STOCK_PEAK;
        break;
      }
      if (magnitude.gt(peak)) peak = magnitude;
      this.helper(target, this.dailyStart + day, cost.toNumber());
      category.daily[day] = addTurnoverAmounts(category.daily[day]!, cost);
      if (store) store.daily[day] = addTurnoverAmounts(store.daily[day]!, cost);
      overall.daily[day] = addTurnoverAmounts(overall.daily[day]!, cost);
    }
    if (missing) {
      this.helper(target, productField.missingStock, 1);
      category.missing = overall.missing = true;
      if (store) store.missing = true;
    }
    if (!peak.isZero()) {
      // Sum the peaks in the cache as well as in the worksheet; signed
      // amounts on any date can cancel without making a subset safe.
      this.helper(target, productField.stockPeak, peak.toNumber());
      category.bound = addTurnoverAmounts(category.bound, peak);
      if (store) store.bound = addTurnoverAmounts(store.bound, peak);
      overall.bound = addTurnoverAmounts(overall.bound, peak);
      this.helper(target, productField.pricedStock, 1);
      category.priced = overall.priced = true;
      if (store) store.priced = true;
    }
  }

  /** Daily quantities are copied to hidden columns because a sort moves only the visible ones. */
  private recordQuantity(target: ExcelJS.Row, source: TurnoverStandardRow, knownUnit: boolean, units: readonly UnitAmount[]) {
    const quantities = knownUnit ? source.daily.map(day => getTurnoverAmount(day, "quantity")) : [null];
    if (quantities.includes(null)) {
      this.helper(target, productField.missingQuantity, 1);
      for (const unit of units) unit.daily = null;
      return;
    }
    quantities.forEach((quantity, day) => {
      if (quantity!.isZero()) return;
      this.helper(target, this.quantityStart + day, quantity!.toNumber());
      for (const { daily } of units) if (daily) daily[day] = addTurnoverAmounts(daily[day]!, quantity!);
    });
  }

  endCategory(group: string) {
    this.category!.label ||= group;
  }

  endStore(store: string) {
    this.store!.total!.label ||= store;
  }

  finish() {
    // Keep the entire grid outside the product AutoFilter and sort range.
    this.blank();
    const title = this.sheet.addRow([]);
    title.height = 21;
    this.display(title, 1, "Итоги", "left", "title");
    title.commit();
    this.writeHeader();

    let first = true;
    for (const { total, categories } of this.stores.values()) {
      if (!first) this.blank();
      first = false;
      for (const { label, scope } of categories.values()) this.writeScope(scope, label, "category", total?.label);
      if (total) this.writeScope(total.scope, "Итого", "subtotal", total.label);
    }
    this.writeScope(this.overall, "Всего", "subtotal");
    const { ratios } = this.layout;
    if (ratios) formatTurnoverCoefficientRange(this.sheet, this.sheet.getColumn(ratios.coefficient).letter, this.firstTotal, this.lastTotal, false);
    this.writeIdleWindows();
  }

  private windowDates(key: IdleWindowKey) {
    const { from, to, certified } = this.windows![key];
    const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
    const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    return { label: `${key === "month" ? "Прошлый месяц" : "Прошлый квартал"} (${day(from)}–${day(last)})`, certified };
  }

  private idleWindowText(rows: readonly TurnoverStandardRow[], key: IdleWindowKey) {
    if (!rows.length) return EMPTY;
    const totals = idleWindowTotals(rows, 0, rows.length, key);
    if (!this.windows![key].certified || !totals.certified) return IDLE_NOT_CALCULATED;
    return `${totals.idle} из ${totals.skus} (${comma(String(Math.round(10000 * totals.idle / totals.skus) / 100))}%)`;
  }

  /** Static result for the whole report: no formulas, so a product filter cannot change it. */
  private writeIdleWindows() {
    this.blank();
    const title = this.sheet.addRow([]);
    title.height = 21;
    this.display(title, 1, "ТБД по периодам", "left", "title");
    title.commit();
    const first = this.layout.store ?? this.layout.category;
    const months = this.windowDates("month"), quarters = this.windowDates("quarter");
    const header = this.sheet.addRow([]);
    const labels = [...(this.splitStores ? ["Магазин"] : []), months.label, quarters.label];
    labels.forEach((label, offset) => {
      this.display(header, first + offset, label, "left", "header");
      header.getCell(first + offset).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9EAF7" } };
    });
    header.height = 30;
    header.commit();
    const line = (label: string | undefined, rows: readonly TurnoverStandardRow[], style: GridStyle) => {
      const row = this.sheet.addRow([]);
      const values = [...(label === undefined ? [] : [label]), this.idleWindowText(rows, "month"), this.idleWindowText(rows, "quarter")];
      values.forEach((value, offset) => this.display(row, first + offset, value, "left", style));
      row.height = 15;
      row.commit();
    };
    if (this.splitStores) for (const { total, rows } of this.stores.values()) line(total!.label, rows, "category");
    line(this.splitStores ? "Всего" : undefined, this.allRows, "subtotal");
  }

  private helper(row: ExcelJS.Row, offset: number, value: ExcelJS.CellValue) {
    row.getCell(this.firstHelper + offset).value = value;
  }

  private ref(offset: number, row: number) {
    return `$${this.hiddenLetters[offset]}$${row}`;
  }

  private span(field: number, { first, last }: Bounds) {
    return `${this.ref(field, first)}:${this.ref(field, last)}`;
  }

  private eligible(entry: Scope, bounds: Bounds = entry) {
    const visible = `${this.span(productField.visible, bounds)},1`;
    const key = entry.membership;
    return key ? `${visible},${this.span(key.field, bounds)},${key.id}` : visible;
  }

  private blank() {
    const row = this.sheet.addRow([]);
    row.height = 12;
    row.commit();
  }

  private writeHeader() {
    const { store, category, idle, unit, quantity, purchaseQty, ratios, stock, sales, excess, revenue, purchase, profit } = this.layout;
    const row = this.sheet.addRow([]);
    const labels: (readonly [column: number | undefined, label: string, note?: string])[] = [
      [store, "Магазин"], [category, "Категория"], [idle, "ТБД"], [unit, "Ед. учёта"], [quantity.column, quantity.label],
      [stock, "Средний запас, ₸"], [sales, "Себестоимость продаж, ₸"],
      [excess, "Излишек запаса, ₸", "Остаток на конец периода, ₸ минус себестоимость продаж за период, ₸; если меньше нуля — 0"],
      [revenue, RETAIL_LABEL, RETAIL_NOTE], [purchaseQty, PURCHASE_QTY_LABEL], [purchase, PURCHASE_LABEL], [profit, PROFIT_LABEL, PROFIT_NOTE],
      ...(ratios ? [...ratios.days.map(({ column, label }) => [column, label] as const), [ratios.weighted, "Сумма остатков за период"] as const,
        [ratios.average, "Средний товарный запас"] as const,
        [ratios.coefficient, "Коэффициент оборачиваемости", "Продано / средний товарный запас — отдельно по каждой единице учёта"] as const,
        [ratios.periodDays, "Дней в периоде"] as const, [ratios.turnoverDays, "Дни оборота"] as const] : [])
    ];
    for (const [column, label, note] of labels) {
      if (column === undefined) continue;
      this.display(row, column, label, column <= unit ? "left" : "right", "header");
      const cell = row.getCell(column);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9EAF7" } };
      if (note) cell.note = note;
    }
    row.height = 30;
    row.commit();
  }

  /** One row per unit for quantities and their ratios, then one row for the money of all units. */
  private writeScope(entry: Scope, category: string, style: GridStyle, store?: string) {
    const { layout } = this;
    const start = (unit: string) => {
      const row = this.sheet.addRow([]);
      if (layout.store !== undefined && store !== undefined) this.display(row, layout.store, store, "left", style);
      this.display(row, layout.category, category, "left", style);
      this.display(row, layout.unit, unit, "left", style);
      row.height = 15;
      this.firstTotal ||= row.number;
      this.lastTotal = row.number;
      return row;
    };
    for (const [id, unit] of entry.units) {
      const row = start(this.unitLabels[id - 1]!);
      this.writeUnit(row, entry, id, unit, style);
      row.commit();
    }
    const row = start(CURRENCY);
    const eligible = entry.count ? this.eligible(entry) : "";
    const count = this.ref(summaryField.count, row.number);
    const cell = (column: number | undefined, measure: () => GridValue, numFmt: string) => {
      if (column === undefined) return;
      this.display(row, column, entry.count ? measure() : EXCLUDED, "right", style);
      row.getCell(column).numFmt = numFmt;
    };
    if (entry.count) this.helper(row, summaryField.count, { formula: `COUNTIFS(${eligible})`, result: entry.count });
    this.display(row, layout.idle, entry.count ? this.idle(entry, count, eligible) : EMPTY, "left", style);
    cell(layout.stock, () => this.stock(row, entry, count, eligible), AMOUNT_FORMAT);
    for (const field of ["sales", "excess", "revenue", "purchase"] as const) {
      cell(layout[field], () => this.money(row, entry, count, eligible, field), AMOUNT_FORMAT);
    }
    cell(layout.profit, () => this.profit(row, entry, count, eligible), PROFIT_FORMAT);
    row.commit();
  }

  private writeUnit(row: ExcelJS.Row, entry: Scope, id: number, unit: UnitAmount, style: GridStyle) {
    const { quantity, purchaseQty, ratios } = this.layout;
    const eligible = `${this.span(productField.unit, unit)},${id},${this.eligible(entry, unit)}`;
    const count = this.ref(summaryField.count, row.number);
    this.helper(row, summaryField.count, { formula: `COUNTIFS(${eligible})`, result: unit.count });
    const sold = this.quantity(row, unit, id - 1, count, eligible);
    this.display(row, quantity.column, sold, "right", style);
    if (purchaseQty !== undefined) this.display(row, purchaseQty, this.purchaseQuantity(row, unit, count, eligible), "right", style);
    if (!ratios) return;

    const number = row.number, { periodDays } = this;
    const at = (column: number) => `${this.sheet.getColumn(column).letter}${number}`;
    const set = (column: number, formula: string, value: CellResult, numFmt: string) => {
      this.display(row, column, { formula, value }, "right", style);
      row.getCell(column).numFmt = numFmt;
    };
    const missing = this.ref(productField.missingQuantity, number);
    this.helper(row, productField.missingQuantity, {
      formula: `SUMIFS(${this.span(productField.missingQuantity, unit)},${eligible})`, result: unit.daily ? 0 : 1 });
    const full = new Map(ratios.days.filter(day => !day.half).map(day => [day.index, day.column]));
    for (const { column, index, half } of ratios.days) {
      const value = unit.daily?.[index];
      if (half) set(column, `IF(ISNUMBER(${at(full.get(index)!)}),${at(full.get(index)!)}/2,"")`,
        value ? multiplyTurnoverAmounts(value, 0.5).toNumber() : "", QUANTITY_FORMAT);
      // Rounding removes binary residue, which would otherwise count an emptied day as a day in stock.
      else set(column, `IF(OR(${count}=0,${missing}>0),"",ROUND(SUMIFS(${this.span(this.quantityStart + index, unit)},${eligible}),9))`,
        value?.toNumber() ?? "", QUANTITY_FORMAT);
    }
    const halves = ratios.days.filter(day => day.half).map(day => at(day.column));
    const [first, last] = [halves[0]!, halves.at(-1)!];
    const { weighted, average } = unit.daily ? chronologicalTurnoverStock(unit.daily, value => value) : { weighted: null, average: null };
    set(ratios.weighted, ifNonempty(count, `IF(COUNT(${first}:${last})=${periodDays},SUMIF(${first}:${last},">0"),${literal(NOT_CALCULATED)})`, literal(EXCLUDED)),
      weighted?.toNumber() ?? NOT_CALCULATED, QUANTITY_FORMAT);
    const sum = at(ratios.weighted), mean = at(ratios.average), coefficient = at(ratios.coefficient);
    set(ratios.average, `IF(ISNUMBER(${sum}),IF(${sum}=0,0,${sum}/(COUNTIF(${first}:${last},">0")-IF(${first}>0,0.5,0)-IF(${last}>0,0.5,0))),${sum})`,
      average?.toNumber() ?? NOT_CALCULATED, QUANTITY_FORMAT);
    const ratio = exactTurnoverRatios(unit.known === unit.count ? unit.sum : null, average, periodDays);
    const complete = `AND(ISNUMBER(${mean}),ISNUMBER(${sold.raw}),${sold.known}=${count})`;
    set(ratios.coefficient, `IF(${complete},IF(AND(${sold.raw}>=0,${mean}>0),${sold.raw}/${mean},${literal(EXCLUDED)}),${literal(EXCLUDED)})`,
      ratio.coefficient ?? EXCLUDED, "0.00");
    set(ratios.turnoverDays, `IF(ISNUMBER(${coefficient}),IF(${coefficient}>0,${periodDays}/${coefficient},${literal(EXCLUDED)}),${literal(EXCLUDED)})`,
      ratio.days ?? EXCLUDED, "#,##0.00");
    row.getCell(ratios.periodDays).numFmt = "0";
    this.display(row, ratios.periodDays, { formula: `${periodDays}`, value: periodDays }, "right", style);
  }

  private display(row: ExcelJS.Row, index: number, input: GridValue, horizontal: "left" | "right", style: GridStyle) {
    const cell = row.getCell(index);
    cell.value = typeof input === "string" ? input : { formula: input.formula, result: input.value };
    cell.font = { name: "Calibri", size: 11, bold: style !== "category" };
    cell.alignment = { horizontal, wrapText: style === "header", shrinkToFit: false, vertical: "middle" };
    if (style === "subtotal") cell.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
  }

  private stock(row: ExcelJS.Row, entry: Scope, count: string, eligible: string): Measure {
    const raw = this.ref(summaryField.stock, row.number);
    const boundRef = this.ref(productField.stockPeak, row.number);
    const { daily, bound, missing, priced } = entry.stock;
    this.helper(row, productField.stockPeak, { formula: `SUMIFS(${this.span(productField.stockPeak, entry)},${eligible})`,
      result: bound.toNumber() });
    const safe = `${boundRef}*100<2^${STOCK_CENTS_BITS}`;
    const isSafe = bound.lt(STOCK_LIMIT);
    // Product helpers and summary scratch share columns, but every SUMIFS is
    // bounded to the product rows and uses the same sortable visibility mask.
    for (let day = 0; day < daily.length; day++) {
      const field = this.dailyStart + day;
      this.helper(row, field, { formula: `SUMIFS(${this.span(field, entry)},${eligible})`, result: daily[day]!.toNumber() });
    }
    const first = this.ref(this.dailyStart, row.number);
    const last = this.ref(this.dailyStart + daily.length - 1, row.number);
    const calendar = `${first}:${last}`;
    const days = `COUNTIF(${calendar},">0")`;
    let weightedSum = `SUMIF(${calendar},">0")`, weight = days;
    if (daily.length > 2) {
      // Add the positive interior days a second time; endpoints have half weight.
      const interior = `${this.ref(this.dailyStart + 1, row.number)}:${this.ref(this.dailyStart + daily.length - 2, row.number)}`;
      weightedSum += `+SUMIF(${interior},">0")`;
      weight += `+COUNTIF(${interior},">0")`;
    }
    const average = isSafe ? chronologicalTurnoverStock(daily, value => value).average! : ZERO_AMOUNT;
    const numericCost = average.toNumber();
    this.helper(row, summaryField.stock, { formula: `IF(AND(${safe},${days}>0),(${weightedSum})/(${weight}),0)`, result: numericCost });
    const complete = `SUMIFS(${this.span(productField.missingStock, entry)},${eligible})=0`;
    const hasPrice = `SUMIFS(${this.span(productField.pricedStock, entry)},${eligible})>0`;
    const partial = `${literal(PARTIAL)}&${unbreakable(`FIXED(${raw},2)`)}&${EXCEL_NBSP}&"${CURRENCY}"`;
    const formula = ifNonempty(count,
      `IF(${safe},IF(${complete},${raw},IF(${hasPrice},${partial},${literal(NOT_CALCULATED)})),${literal(NOT_CALCULATED)})`, literal(EXCLUDED));
    const value = !isSafe || (missing && !priced) ? NOT_CALCULATED :
      missing ? `${PARTIAL}${russianNumber(fixedHundredths(average))}${MONEY_SUFFIX}` : numericCost;
    return { formula, value };
  }

  private money(row: ExcelJS.Row, entry: Scope, count: string, eligible: string, field: MoneyField): Measure {
    const amount = entry[field];
    if (!amount.known) return {
      formula: ifNonempty(count, literal(NOT_CALCULATED), literal(EXCLUDED)), value: NOT_CALCULATED
    };
    const raw = this.ref(summaryField[field], row.number);
    const arithmetic = this.exact[field];
    const range = this.span(productField[field], entry);
    const known = `COUNTIFS(${eligible},${range},"<>")`;
    const partial = field === "sales"
      ? `OR(${known}<${count},SUMIFS(${this.span(productField.partialSales, entry)},${eligible})>0)`
      : `${known}<${count}`;
    const usable = field === "sales"
      ? `AND(${known}>0,OR(NOT(${partial}),SUMIFS(${this.span(productField.pricedSales, entry)},${eligible})>0))`
      : `${known}>0`;
    const exact = excelValue(amount.sum);
    const limb = arithmetic.usesLimbs() ? arithmetic.formula(row, entry.first, entry.last, 0, eligible) : undefined;
    this.helper(row, summaryField[field], {
      formula: limb?.raw ?? `SUMIFS(${range},${eligible})/1E${arithmetic.places()}`, result: exact
    });
    const text = unbreakable(`FIXED(${raw},2)`);
    const formatted = limb ? `IF(ISNUMBER(${raw}),${text},${limb.rounded})` : text;
    const complete = `AND(NOT(${partial}),ISNUMBER(${raw}))`;
    const labels = `IF(${partial},${literal(PARTIAL)},"")&${formatted}&${EXCEL_NBSP}&"${CURRENCY}"`;
    const formula = ifNonempty(count,
      `IF(${usable},IF(${complete},${raw},${labels}),${literal(NOT_CALCULATED)})`, literal(EXCLUDED));
    const isPartial = amount.known < entry.count || (field === "sales" && entry.partialSales);
    if (!isPartial && typeof exact === "number") return { formula, value: exact };
    if (field === "sales" && isPartial && !entry.pricedSales) return { formula, value: NOT_CALCULATED };
    const fixed = fixedHundredths(amount.sum);
    const value = `${isPartial ? PARTIAL : ""}${typeof exact === "number" ? russianNumber(fixed) : comma(fixed)}${MONEY_SUFFIX}`;
    return { formula, value };
  }

  /** (Σ revenue − Σ purchase) / Σ purchase × 100 over the visible products whose revenue and purchase are both known. */
  private profit(row: ExcelJS.Row, entry: Scope, count: string, eligible: string): Measure {
    const pairs = `COUNTIFS(${eligible},${this.span(productField.pairPurchase, entry)},"<>")`;
    const purchase = `SUMIFS(${this.span(productField.pairPurchase, entry)},${eligible})`;
    const revenue = `SUMIFS(${this.span(productField.pairRevenue, entry)},${eligible})`;
    const raw = this.ref(summaryField.profit, row.number);
    const { pairs: known, pairRevenue, pairPurchase } = entry;
    const value = pairPurchase.gt(0) ? pairRevenue.minus(pairPurchase).div(pairPurchase).times(100) : null;
    this.helper(row, summaryField.profit, {
      formula: `IF(${purchase}>0,(${revenue}-${purchase})/${purchase}*100,0)`, result: value === null ? 0 : value.toNumber()
    });
    const partial = `${literal(PARTIAL)}&${unbreakable(`FIXED(${raw},2)`)}&"%"`;
    const formula = ifNonempty(count, `IF(${pairs}=0,${literal(NOT_CALCULATED)},IF(${purchase}<=0,${literal(EXCLUDED)},` +
      `IF(${pairs}<${count},${partial},${raw})))`, literal(EXCLUDED));
    if (!known) return { formula, value: NOT_CALCULATED };
    if (value === null) return { formula, value: EXCLUDED };
    return { formula, value: known < entry.count ? `${PARTIAL}${russianNumber(fixedHundredths(value))}%` : value.toNumber() };
  }

  private idle(entry: Scope, count: string, eligible: string): Measure {
    const empty = literal(entry.membership ? EXCLUDED : EMPTY);
    if (!this.certified) return { formula: ifNonempty(count, literal(NOT_CALCULATED), empty), value: NOT_CALCULATED };
    const idle = `SUMIFS(${this.span(productField.idle, entry)},${eligible})`;
    const percent = comma(String(Math.round(10000 * entry.idle / entry.count) / 100));
    return {
      formula: ifNonempty(count, `${idle}&" из "&${count}&" ("&ROUND(100*${idle}/${count},2)&"%)"`, empty),
      value: `${entry.idle} из ${entry.count} (${percent}%)`
    };
  }

  /** Quantity sold in one unit: display text, with the raw sum and the number of known products for the ratios. */
  private quantity(row: ExcelJS.Row, unit: UnitAmount, slot: number, count: string, eligible: string): Measure & { raw: string; known: string } {
    const arithmetic = this.exact.quantity;
    const range = this.span(productField.quantity, unit);
    const known = `COUNTIFS(${eligible},${range},"<>")`;
    const exact = excelValue(unit.sum);
    const limb = arithmetic.usesLimbs(slot) ? arithmetic.formula(row, unit.first, unit.last, slot, eligible) : undefined;
    if (!limb) this.helper(row, summaryField.quantity, { formula: `SUMIFS(${range},${eligible})/1E${arithmetic.places(slot)}`, result: exact });
    const raw = limb?.raw ?? this.ref(summaryField.quantity, row.number);
    return { ...this.quantityText(raw, count, known, unit, unit.count, limb?.rounded), raw, known };
  }

  private purchaseQuantity(row: ExcelJS.Row, { purchase, ...unit }: UnitAmount, count: string, eligible: string): Measure {
    const range = this.span(productField.purchaseQty, unit);
    this.helper(row, summaryField.purchaseQty, { formula: `ROUND(SUMIFS(${range},${eligible}),9)`, result: purchase.sum.toNumber() });
    return this.quantityText(this.ref(summaryField.purchaseQty, row.number), count, `COUNTIFS(${eligible},${range},"<>")`, purchase, unit.count);
  }

  private quantityText(raw: string, count: string, known: string, amount: Amount, products: number, exactText?: string): Measure {
    if (!amount.known) return { formula: ifNonempty(count, literal(NOT_CALCULATED), literal(EXCLUDED)), value: NOT_CALCULATED };
    const rounded = `ROUND(${raw},2)`;
    const decimals = `IF(${rounded}=ROUND(${rounded},0),0,IF(${rounded}=ROUND(${rounded},1),1,2))`;
    const formatted = unbreakable(`FIXED(${rounded},${decimals})`);
    const display = exactText ? `IF(ISNUMBER(${raw}),${formatted},${exactText})` : formatted;
    const formula = ifNonempty(count, ifNonempty(known,
      `IF(${known}<${count},${literal(PARTIAL)},"")&${display}`, literal(NOT_CALCULATED)), literal(EXCLUDED));
    const fixed = fixedHundredths(amount.sum).replace(/\.?0+$/, "");
    const value = `${amount.known < products ? PARTIAL : ""}${typeof excelValue(amount.sum) === "number" ? russianNumber(fixed) : comma(fixed)}`;
    return { formula, value };
  }
}
