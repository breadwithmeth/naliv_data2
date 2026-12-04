import type ExcelJS from "exceljs";
import { ZERO_AMOUNT, addTurnoverAmounts, amountNumber, getTurnoverAmount, type Decimal } from "./turnover-decimal.js";
import { TurnoverExactFilterAmounts } from "./turnover-exact-filter-amounts.js";
import { turnoverUnitDisplayName, turnoverUnitLabels } from "./turnover-presentation.js";
import { previewUnitKey } from "./turnover-scope-totals.js";
import type { TurnoverReport, TurnoverRow } from "./turnover-types.js";

const NOT_CALCULATED = "Не рассчитано";
const PARTIAL = "Частично: ";
const ESTIMATED = " · оценка";
const STORE_TOTAL = "Итого по магазину";
const FILTER_TOTAL = "Итого по фильтру";
const AMOUNT_FORMAT = "#,##0.00";

// The same hidden columns can carry summary cells once the product range ends.
const productField = { visible: 0, idle: 1, cost: 2, partial: 3, estimated: 4, unit: 5, quantity: 6, priced: 7 } as const;
const summaryField = { count: 0, store: 1, label: 2, money: 3, idle: 4, units: 5, rank: 6, match: 7,
  rawCost: 8, kind: 9, displayKind: 10, storeLabel: 11, categoryLabel: 12, unitStart: 13 } as const;
type CellResult = string | number;
type Amount = { total: Decimal; known: number };
type Bounds = { first: number; last: number };
type UnitAmount = Amount & Bounds & { count: number };
type Scope = Bounds & {
  count: number; idle: number; money: Amount;
  partial: boolean; estimated: boolean; priced: boolean; units: Map<number, UnitAmount>;
};
type Category = { key: string | null; label: string; scope: Scope };
type Store = { key: string | null; label: string; scope: Scope; categories: Category[] };
type Measure = { value: CellResult; formula: string };

function amount(): Amount {
  return { total: ZERO_AMOUNT, known: 0 };
}

function scope(): Scope {
  return { count: 0, first: 0, last: 0, idle: 0, money: amount(), partial: false, estimated: false, priced: false, units: new Map() };
}

function excelValue(value: Decimal): CellResult {
  const numeric = amountNumber(value);
  return numeric !== null && value.eq(numeric.toPrecision(15)) ? numeric : value.toFixed();
}

function recordAmount(entry: Amount, exact: Decimal | null) {
  if (exact === null) return;
  entry.known++;
  entry.total = addTurnoverAmounts(entry.total, exact);
}

function comma(value: string) {
  return value.replace(".", ",");
}

function ifNonempty(count: string, formula: string, empty = '""') {
  return `IF(${count}=0,${empty},${formula})`;
}

// Numeric-mode reports guarantee that every possible signed sum of the scaled
// integer operands fits Excel's 15 digits. In exact mode the same column is a
// presence marker while the limb columns store the actual value.
function writeAmount(row: ExcelJS.Row, column: number, value: Decimal, arithmetic: TurnoverExactFilterAmounts, slot = 0) {
  if (arithmetic.usesLimbs(slot)) {
    row.getCell(column).value = 1;
    arithmetic.product(row, value, slot);
  } else {
    row.getCell(column).value = Number(value.toFixed(arithmetic.places(slot)).replace(".", ""));
  }
}

export class TurnoverFilterSummary {
  private readonly visibleColumns: readonly number[];
  private readonly hiddenLetters: readonly string[];
  private readonly sortId: string;
  private readonly sortIdRange: string;
  private readonly exactMoney: TurnoverExactFilterAmounts;
  private readonly exactQuantity: TurnoverExactFilterAmounts;
  private readonly certified: boolean;
  private readonly unitIndexes = new Map<string | null, number>();
  private readonly unitLabels: string[] = [];
  private readonly stores: Store[] = [];
  private readonly overall = scope();
  private store?: Store;
  private category?: Category;

  constructor(
    private readonly sheet: ExcelJS.Worksheet,
    report: TurnoverReport,
    private readonly firstHelper: number,
    private readonly grouped: boolean,
    private readonly splitStores: boolean
  ) {
    this.certified = report.idleStockCertified === true;
    const canonicalLabels = turnoverUnitLabels(report.totals.byUnit);
    for (const row of report.rows) {
      const key = previewUnitKey(row);
      if (this.unitIndexes.has(key)) continue;
      this.unitIndexes.set(key, this.unitLabels.length + 1);
      this.unitLabels.push(key === null ? "Без единицы" : key === "unit:pieces" ? "шт" :
        canonicalLabels.get(key) ?? turnoverUnitDisplayName(row.unit, key));
    }
    const columns: number[] = [];
    const widths = [29, 24, 24, 22, 32];
    for (let index = 1; columns.length < widths.length; index++) {
      const column = sheet.getColumn(index);
      if (column.hidden) continue;
      column.width = Math.max(column.width ?? 0, widths[columns.length]!);
      columns.push(index);
    }
    this.visibleColumns = columns;
    this.hiddenLetters = Array.from({ length: summaryField.unitStart + this.unitLabels.length }, (_, offset) => {
      const column = sheet.getColumn(this.firstHelper + offset);
      column.hidden = true;
      return column.letter;
    });
    this.exactMoney = new TurnoverExactFilterAmounts(sheet, firstHelper + this.hiddenLetters.length, report);
    this.exactQuantity = new TurnoverExactFilterAmounts(sheet, this.exactMoney.nextColumn, report, "quantity");
    this.sortId = `$${sheet.getColumn(firstHelper - 1).letter}`;
    const positionLimit = Math.min(1048576, 1 + report.rows.length * (splitStores ? 3 : 2));
    this.sortIdRange = `${this.sortId}$2:${this.sortId}$${positionLimit}`;
    if (grouped) {
      sheet.properties.outlineLevelRow = 1;
      sheet.properties.outlineProperties = { ...sheet.properties.outlineProperties, summaryBelow: true };
    }
  }

  product(target: ExcelJS.Row, source: TurnoverRow, sale: { value: Decimal | null; partial: boolean; estimated: boolean; priced: boolean }) {
    const { value: cost, partial, estimated, priced } = sale;
    const storeKey = this.splitStores ? source.storeKey : null;
    if (!this.store || this.store.key !== storeKey) {
      const label = !this.splitStores ? "" : storeKey === null ? "Магазин не определён" : source.storeName || "Магазин без названия";
      this.store = { key: storeKey, label, scope: scope(), categories: [] };
      this.stores.push(this.store);
      this.category = undefined;
    }
    if (!this.category || this.category.key !== source.rootGroupKey) {
      const label = source.rootGroupKey === null ? "Без группы" : source.rootGroupName || "Группа без названия";
      this.category = { key: source.rootGroupKey, label, scope: scope() };
      this.store.categories.push(this.category);
    }
    const id = this.unitIndexes.get(previewUnitKey(source))!;
    const quantity = getTurnoverAmount(source.periodSales, "quantity");
    const idle = this.certified && source.idleStock === true;
    for (const entry of [this.category.scope, this.store.scope, this.overall]) {
      entry.first ||= target.number;
      entry.last = target.number;
      entry.count++;
      if (idle) entry.idle++;
      entry.partial ||= partial;
      entry.estimated ||= estimated;
      entry.priced ||= priced;
      recordAmount(entry.money, cost);
      const unit = entry.units.get(id) ?? { count: 0, first: target.number, last: 0, ...amount() };
      if (!unit.count) entry.units.set(id, unit);
      unit.last = target.number;
      unit.count++;
      recordAmount(unit, quantity);
    }
    const original = target.number;
    const position = `${this.sortId}$${original}`;
    // Sort moves the position ID with the visible data, not this shadow row.
    // Reuse the direct reference without a lookup when the product has not moved.
    this.helper(target, productField.visible, {
      formula: `IF(${position}=${original},SUBTOTAL(103,${position}),IFERROR(SUBTOTAL(103,INDEX(${this.sortIdRange},MATCH(${original},${this.sortIdRange},0))),0))`,
      result: 1
    });
    if (idle) this.helper(target, productField.idle, 1);
    if (cost !== null) {
      writeAmount(target, this.firstHelper + productField.cost, cost, this.exactMoney);
      if (partial) this.helper(target, productField.partial, 1);
    }
    if (estimated) this.helper(target, productField.estimated, 1);
    if (priced) this.helper(target, productField.priced, 1);
    this.helper(target, productField.unit, id);
    if (quantity !== null) writeAmount(target, this.firstHelper + productField.quantity, quantity, this.exactQuantity, id - 1);
  }

  finish(): void {
    // Desktop Excel extends an AutoFilter into adjacent nonempty rows on open,
    // even when the worksheet XML gives the correct ref. End the data region.
    this.sheet.addRow([]).commit();
    const title = this.sheet.addRow(["Итоги по видимым строкам"]);
    title.font = { bold: true, size: 12 };
    title.height = 24;
    title.commit();
    const header = this.sheet.addRow([]);
    this.style(header, true, 32);
    for (const [index, label] of ["Магазин", "Категория / итог", "Себестоимость продаж, ₸", "ТБД", "Продажи по единицам"].entries()) {
      header.getCell(this.visibleColumns[index]!).value = label;
      header.getCell(this.visibleColumns[index]!).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
    }
    header.getCell(this.visibleColumns[3]!).note = this.splitStores
      ? "Количество позиций без движения / количество видимых позиций (магазин × SKU)."
      : "Количество SKU без движения / количество видимых SKU.";
    for (const [index, label] of this.unitLabels.entries()) this.helper(header, summaryField.unitStart + index, label);
    let size = 1;
    for (const store of this.stores) size += store.categories.length + Number(this.splitStores);
    if (!this.grouped) this.helper(header, summaryField.rank, 0);
    header.commit();
    let offset = 0;
    const end = header.number + size;
    for (const store of this.stores) {
      for (const category of store.categories) {
        this.writeScope(category.scope, store.label, category.label, "category", header.number, end, ++offset);
      }
      if (this.splitStores) this.writeScope(store.scope, store.label, STORE_TOTAL, "store", header.number, end, ++offset);
    }
    this.writeScope(this.overall, "", FILTER_TOTAL, "grand", header.number, end, ++offset);
    // A filtered category can move into the row previously used for a store.
    // Style the *displayed* row kind, never a caption or an original row number.
    const first = header.number + 1;
    const right = this.sheet.getColumn(this.visibleColumns.at(-1)!).letter;
    this.sheet.addConditionalFormatting({
      ref: `A${first}:${right}${end}`,
      rules: [1, 2].map(level => ({
        type: "expression", priority: 4 + level,
        formulae: [`${this.ref(summaryField.displayKind, first)}=${level}`],
        style: { font: { bold: true }, fill: { type: "pattern", pattern: "solid", bgColor: { argb: level === 2 ? "FFCBD5E1" : "FFF1F5F9" } } }
      }))
    });
  }

  private helper(row: ExcelJS.Row, offset: number, value: ExcelJS.CellValue) {
    row.getCell(this.firstHelper + offset).value = value;
  }

  private ref(offset: number, row: number) {
    return `$${this.hiddenLetters[offset]}${row}`;
  }

  private span(field: number, { first, last }: Bounds) {
    return `${this.ref(field, first)}:${this.ref(field, last)}`;
  }

  private writeScope(entry: Scope, store: string, label: string, kind: "category" | "store" | "grand", header: number, end: number, offset: number) {
    const row = this.sheet.addRow([]);
    const { number } = row;
    const grand = kind === "grand";
    const count = this.ref(summaryField.count, number);
    this.helper(row, summaryField.count, entry.count ? { formula: `SUM(${this.span(productField.visible, entry)})`, result: entry.count } : 0);
    const money = this.money(row, entry, count);
    const idle = this.idle(entry, count, grand);
    const units = this.quantities(row, entry, header);
    this.helper(row, summaryField.storeLabel, store);
    this.helper(row, summaryField.categoryLabel, label);
    const storeLabel = this.ref(summaryField.storeLabel, number);
    const categoryLabel = this.ref(summaryField.categoryLabel, number);
    const cells: Measure[] = [
      { formula: store ? ifNonempty(count, storeLabel) : '""', value: store },
      { formula: grand ? categoryLabel : ifNonempty(count, categoryLabel), value: label }, money, idle, units
    ];
    let height = Math.min(409, Math.max(32, 14 * (entry.units.size + 1)));
    const level = grand ? 2 : kind === "store" ? 1 : 0;
    if (!this.grouped) {
      // Strictly increasing ranks: the candidate ordinal breaks ties in
      // the visible prefix count, avoiding any duplicate-match semantics.
      const stride = end - header + 1;
      const eligible = grand ? `${stride}` : `${stride}*--(${count}>0)`;
      this.helper(row, summaryField.rank, {
        formula: `${this.ref(summaryField.rank, number - 1)}+1+${eligible}`, result: offset * (stride + 1)
      });
      const ranks = `${this.ref(summaryField.rank, header)}:${this.ref(summaryField.rank, end)}`;
      const selected = this.ref(summaryField.match, number);
      const search = offset * stride;
      this.helper(row, summaryField.match, { formula: `IF(${search}>${this.ref(summaryField.rank, end)},0,MATCH(${search - 1},${ranks},1))`, result: offset });
      this.helper(row, summaryField.kind, level);
      const kinds = `${this.ref(summaryField.kind, header + 1)}:${this.ref(summaryField.kind, end)}`;
      this.helper(row, summaryField.displayKind, { formula: `IF(${selected}=0,0,INDEX(${kinds},${selected}))`, result: level });
      for (let i = 0; i < cells.length; i++) {
        const field = summaryField.store + i;
        const { formula, value } = cells[i]!;
        this.helper(row, field, { formula, result: value });
        const values = `${this.ref(field, header + 1)}:${this.ref(field, end)}`;
        this.display(row, i, ifNonempty(selected, `INDEX(${values},${selected})`), value);
      }
      height = Math.min(409, Math.max(32, 14 * (this.overall.units.size + 1)));
    } else {
      this.helper(row, summaryField.displayKind, level);
      cells.forEach(({ formula, value }, index) => this.display(row, index, formula, value));
      if (kind === "category") {
        row.outlineLevel = 1;
        row.hidden = true;
        Object.defineProperty(row, "collapsed", { value: false });
      } else if (kind === "store" || (grand && !this.splitStores && entry.count > 0)) {
        // As for the worksheet column outline, the collapse marker is on the
        // visible subtotal, not each hidden category member.
        Object.defineProperty(row, "collapsed", { value: true });
      }
    }
    this.style(row, this.grouped && (grand || kind === "store"), height);
    row.commit();
  }

  private display(row: ExcelJS.Row, index: number, formula: string, result: CellResult) {
    const cell = row.getCell(this.visibleColumns[index]!);
    cell.value = { formula, result };
    if (index === 2) cell.numFmt = AMOUNT_FORMAT;
  }

  private style(row: ExcelJS.Row, strong: boolean, height: number) {
    row.height = height;
    for (const index of this.visibleColumns) {
      const cell = row.getCell(index);
      cell.alignment = { wrapText: true, vertical: "middle" };
      if (strong) cell.font = { bold: true };
    }
  }

  private money(row: ExcelJS.Row, entry: Scope, count: string): Measure {
    if (!entry.count) return { formula: '""', value: "" };
    const range = this.span(productField.cost, entry);
    const visible = this.span(productField.visible, entry);
    const eligible = `${visible},1`;
    const known = `COUNTIFS(${eligible},${range},"<>")`;
    const partial = `OR(${known}<${count},SUMIFS(${this.span(productField.partial, entry)},${eligible})>0)`;
    const estimated = `SUMIFS(${this.span(productField.estimated, entry)},${eligible})>0`;
    const raw = this.ref(summaryField.rawCost, row.number);
    const exact = excelValue(entry.money.total);
    if (entry.money.known) {
      const formula = this.exactMoney.usesLimbs() ? this.exactMoney.formula(row, entry.first, entry.last, 0, { visible })
        : `SUMIFS(${range},${eligible})/1E${this.exactMoney.places()}`;
      this.helper(row, summaryField.rawCost, { formula, result: exact });
    }
    const fmt = `IF(ISNUMBER(${raw}),TEXT(${raw},"0.00"),${raw})`;
    const labels = `IF(${partial},"${PARTIAL}","")&${fmt}&IF(${estimated},"${ESTIMATED}","")`;
    const usable = `AND(${known}>0,OR(NOT(${partial}),SUMIFS(${this.span(productField.priced, entry)},${eligible})>0))`;
    const formula = ifNonempty(count, `IF(${usable},IF(OR(${partial},${estimated}),${labels},${raw}),"${NOT_CALCULATED}")`);
    const value = !entry.money.known || (entry.partial && !entry.priced) ? NOT_CALCULATED : entry.partial || entry.estimated
      ? `${entry.partial ? PARTIAL : ""}${typeof exact === "number" ? comma(entry.money.total.toFixed(2)) : exact}${entry.estimated ? ESTIMATED : ""}` : exact;
    return { formula, value };
  }

  private idle(entry: Scope, count: string, grand: boolean): Measure {
    const empty = grand ? '"Нет позиций"' : '""';
    if (!entry.count) return { formula: empty, value: "Нет позиций" };
    if (!this.certified) return { formula: ifNonempty(count, '"ТБД не рассчитан"', empty), value: "ТБД не рассчитан" };
    const idle = `SUMIFS(${this.span(productField.idle, entry)},${this.span(productField.visible, entry)},1)`;
    return {
      formula: ifNonempty(count, `${idle}&" из "&${count}&" ("&TEXT(${idle}/${count},"0.00%")&")"`, empty),
      value: `${entry.idle} из ${entry.count} (${comma((100 * entry.idle / entry.count).toFixed(2))}%)`
    };
  }

  private quantities(row: ExcelJS.Row, entry: Scope, header: number): Measure {
    if (!entry.units.size) return { formula: '""', value: "" };
    const unknownUnit = this.unitIndexes.get(null);
    const first = summaryField.unitStart;
    const knownValues: string[] = [];
    for (const [id, unit] of entry.units) {
      const visible = this.span(productField.visible, unit);
      const units = this.span(productField.unit, unit);
      const quantity = this.span(productField.quantity, unit);
      const count = `COUNTIFS(${units},${id},${visible},1)`;
      const label = this.unitLabels[id - 1]!;
      const labelRef = this.ref(first + id - 1, header);
      const field = first + knownValues.length;
      if (unknownUnit === id) {
        const text = `${label}: количество не суммируется`;
        this.helper(row, field, { formula: ifNonempty(count, `${labelRef}&": количество не суммируется"`), result: text });
        knownValues.push(text);
        continue;
      }
      const eligible = `${units},${id},${visible},1`;
      const known = `COUNTIFS(${eligible},${quantity},"<>")`;
      const slot = id - 1;
      const raw = unit.known && this.exactQuantity.usesLimbs(slot) ? this.exactQuantity.formula(row, unit.first, unit.last, slot, { units, visible, id })
        : `SUMIFS(${quantity},${eligible})/1E${this.exactQuantity.places(slot)}`;
      const value = unit.known ? `${unit.known < unit.count ? PARTIAL : ""}${comma(unit.total.toFixed())} ${label}` : `${label}: ${NOT_CALCULATED.toLocaleLowerCase("ru")}`;
      this.helper(row, field, { formula: ifNonempty(count, ifNonempty(known,
        `IF(${known}<${count},"${PARTIAL}","")&${raw}&" "&${labelRef}`,
        `${labelRef}&": не рассчитано"`)), result: value });
      knownValues.push(value);
    }
    const refs = `${this.ref(first, row.number)}:${this.ref(first + knownValues.length - 1, row.number)}`;
    return { formula: `_xlfn.TEXTJOIN(CHAR(10),TRUE,${refs})`, value: knownValues.join("\n") };
  }
}
