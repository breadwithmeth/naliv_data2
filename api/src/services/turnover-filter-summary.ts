import type ExcelJS from "exceljs";
import { D, ZERO_AMOUNT, addTurnoverAmounts, amountNumber, getTurnoverAmount, type Decimal } from "./turnover-decimal.js";
import { TurnoverExactFilterAmounts } from "./turnover-exact-filter-amounts.js";
import { turnoverUnitDisplayName, turnoverUnitLabels } from "./turnover-presentation.js";
import { previewUnitKey } from "./turnover-scope-totals.js";
import type { TurnoverReport, TurnoverRow } from "./turnover-types.js";

const NOT_CALCULATED = "Не рассчитано";
const PARTIAL = "Частично: ";
const ESTIMATED = " · оценка";
const SEPARATOR = " · ";
const EMPTY = "Нет позиций";
const CURRENCY = " ₸";
const AMOUNT_FORMAT = '#,##0.00" ₸"';

const productField = { visible: 0, idle: 1, cost: 2, partial: 3, estimated: 4, unit: 5, quantity: 6, priced: 7 } as const;
// Inline subtotals lie inside higher-level product ranges. Keep all of their
// scratch cells beyond the product fields, even when they use the same rows.
const summaryField = { count: 8, rawCost: 9, unitStart: 10 } as const;
type CellResult = string | number;
type Amount = { total: Decimal; known: number };
type Bounds = { first: number; last: number };
type UnitAmount = Amount & Bounds & { count: number };
type Scope = Bounds & {
  count: number; idle: number; money: Amount;
  partial: boolean; estimated: boolean; priced: boolean; units: Map<number, UnitAmount>;
};
type Layout = { item: number; quantity?: number; money?: number };
type Sale = { value: Decimal | null; partial: boolean; estimated: boolean; priced: boolean };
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

function literal(text: string) {
  return `"${text.replaceAll('"', '""')}"`;
}

function comma(value: string) {
  return value.replace(".", ",");
}

function fixedHundredths(value: Decimal) {
  const rounded = value.toFixed(2, D.ROUND_HALF_UP);
  return rounded === "-0.00" ? "0.00" : rounded;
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

function record(entry: Scope, row: number, idle: boolean, sale: Sale | undefined, id: number | undefined, quantity: Decimal | null) {
  entry.first ||= row;
  entry.last = row;
  entry.count++;
  if (idle) entry.idle++;
  if (sale) {
    entry.partial ||= sale.partial;
    entry.estimated ||= sale.estimated;
    entry.priced ||= sale.priced;
    recordAmount(entry.money, sale.value);
  }
  if (id !== undefined) {
    let unit = entry.units.get(id);
    if (!unit) entry.units.set(id, unit = { count: 0, first: row, last: row, ...amount() });
    unit.last = row;
    unit.count++;
    recordAmount(unit, quantity);
  }
}

export class TurnoverFilterSummary {
  private readonly hiddenLetters: readonly string[];
  private readonly sortId: string;
  private readonly sortIdRange: string;
  private readonly exactMoney?: TurnoverExactFilterAmounts;
  private readonly exactQuantity?: TurnoverExactFilterAmounts;
  private readonly certified: boolean;
  private readonly unitIndexes = new Map<string | null, number>();
  private readonly unitLabels: string[] = [];
  private readonly overall = scope();
  private store?: Scope;
  private category = scope();

  constructor(
    private readonly sheet: ExcelJS.Worksheet,
    report: TurnoverReport,
    private readonly firstHelper: number,
    splitStores: boolean,
    private readonly layout: Layout
  ) {
    this.certified = report.idleStockCertified === true;
    if (splitStores) this.store = scope();
    if (layout.quantity !== undefined) {
      const canonicalLabels = turnoverUnitLabels(report.totals.byUnit);
      for (const row of report.rows) {
        const key = previewUnitKey(row);
        if (this.unitIndexes.has(key)) continue;
        this.unitIndexes.set(key, this.unitLabels.length + 1);
        this.unitLabels.push(key === null ? "Без единицы" : key === "unit:pieces" ? "шт" :
          canonicalLabels.get(key) ?? turnoverUnitDisplayName(row.unit, row.daily[0]?.unitKey));
      }
    }
    this.hiddenLetters = Array.from({ length: summaryField.unitStart + 2 * this.unitLabels.length }, (_, offset) => {
      const column = sheet.getColumn(firstHelper + offset);
      column.hidden = true;
      return column.letter;
    });
    const next = firstHelper + this.hiddenLetters.length;
    if (layout.money !== undefined) this.exactMoney = new TurnoverExactFilterAmounts(sheet, next, report);
    if (layout.quantity !== undefined) {
      this.exactQuantity = new TurnoverExactFilterAmounts(sheet, this.exactMoney?.nextColumn ?? next, report, "quantity");
    }
    this.sortId = `$${sheet.getColumn(firstHelper - 1).letter}`;
    const positionLimit = Math.min(1048576, Math.max(2, 1 + report.rows.length * (splitStores ? 6 : 3)));
    this.sortIdRange = `${this.sortId}$2:${this.sortId}$${positionLimit}`;
  }

  product(target: ExcelJS.Row, source: TurnoverRow, sale: Sale) {
    const original = target.number;
    const key = this.exactQuantity ? previewUnitKey(source) : null;
    const id = this.exactQuantity ? this.unitIndexes.get(key)! : undefined;
    const quantity = key === null ? null : getTurnoverAmount(source.periodSales, "quantity");
    const idle = this.certified && source.idleStock === true;
    const valued = this.exactMoney ? sale : undefined;
    record(this.category, original, idle, valued, id, quantity);
    if (this.store) record(this.store, original, idle, valued, id, quantity);
    record(this.overall, original, idle, valued, id, quantity);

    const position = `${this.sortId}$${original}`;
    // Sort moves the position ID with the visible data, not this shadow row.
    // Reuse the direct reference without a lookup when the product has not moved.
    this.helper(target, productField.visible, {
      formula: `IF(${position}=${original},SUBTOTAL(103,${position}),IFERROR(SUBTOTAL(103,INDEX(${this.sortIdRange},MATCH(${original},${this.sortIdRange},0))),0))`,
      result: 1
    });
    if (idle) this.helper(target, productField.idle, 1);
    if (this.exactMoney) {
      if (sale.value !== null) {
        writeAmount(target, this.firstHelper + productField.cost, sale.value, this.exactMoney);
        if (sale.partial) this.helper(target, productField.partial, 1);
      }
      if (sale.estimated) this.helper(target, productField.estimated, 1);
      if (sale.priced) this.helper(target, productField.priced, 1);
    }
    if (id !== undefined && this.exactQuantity) {
      this.helper(target, productField.unit, id);
      if (quantity !== null) writeAmount(target, this.firstHelper + productField.quantity, quantity, this.exactQuantity, id - 1);
    }
  }

  endCategory(store: string | undefined, group: string) {
    const row = this.writeScope(this.category, "Итого по категории", store, group);
    this.category = scope();
    return row;
  }

  endStore(store: string) {
    const row = this.writeScope(this.store!, "Итого по магазину", store);
    this.store = scope();
    return row;
  }

  finish() {
    // Desktop Excel can extend an AutoFilter into adjacent nonempty rows on
    // open. Keep the always-visible total in a separate data region.
    this.sheet.addRow([]).commit();
    return this.writeScope(this.overall, "Итого по видимым товарам");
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

  private writeScope(entry: Scope, label: string, store?: string, group?: string) {
    const row = this.sheet.addRow([]);
    const { item, money, quantity } = this.layout;
    const count = this.ref(summaryField.count, row.number);
    if (entry.count) this.helper(row, summaryField.count, { formula: `SUM(${this.span(productField.visible, entry)})`, result: entry.count });
    if (store !== undefined) row.getCell(1).value = store;
    if (group !== undefined) row.getCell(item - 1).value = group;
    row.font = { bold: true };
    const idle = this.idle(entry, count);
    this.display(row, item, { formula: `${literal(label + SEPARATOR)}&${idle.formula}`, value: `${label}${SEPARATOR}${idle.value}` });
    if (money !== undefined && this.exactMoney && entry.count) {
      this.display(row, money, this.money(row, entry, count, this.exactMoney)).numFmt = AMOUNT_FORMAT;
    }
    if (quantity !== undefined && this.exactQuantity && entry.units.size) {
      this.display(row, quantity, this.quantities(row, entry, this.exactQuantity));
    }
    if (store !== undefined && group === undefined) {
      row.border = { top: { style: "thin", color: { argb: "FF9CA3AF" } } };
    }
    row.commit();
    return row.number;
  }

  private display(row: ExcelJS.Row, index: number, { formula, value }: Measure) {
    const cell = row.getCell(index);
    cell.value = { formula, result: value };
    cell.alignment = { shrinkToFit: true, vertical: "middle" };
    return cell;
  }

  private money(row: ExcelJS.Row, entry: Scope, count: string, arithmetic: TurnoverExactFilterAmounts): Measure {
    const range = this.span(productField.cost, entry);
    const visible = this.span(productField.visible, entry);
    const eligible = `${visible},1`;
    const known = `COUNTIFS(${eligible},${range},"<>")`;
    const partial = `OR(${known}<${count},SUMIFS(${this.span(productField.partial, entry)},${eligible})>0)`;
    const estimated = `SUMIFS(${this.span(productField.estimated, entry)},${eligible})>0`;
    const raw = this.ref(summaryField.rawCost, row.number);
    const exact = excelValue(entry.money.total);
    const limb = entry.money.known && arithmetic.usesLimbs()
      ? arithmetic.formula(row, entry.first, entry.last, 0, { visible }) : undefined;
    if (entry.money.known) {
      const formula = limb?.raw ?? `SUMIFS(${range},${eligible})/1E${arithmetic.places()}`;
      this.helper(row, summaryField.rawCost, { formula, result: exact });
    }
    const numeric = `TEXT(${raw},"0.00")`;
    const fmt = limb ? `IF(ISNUMBER(${raw}),${numeric},${limb.rounded})` : numeric;
    const labels = `IF(${partial},"${PARTIAL}","")&${fmt}&"${CURRENCY}"&IF(${estimated},"${ESTIMATED}","")`;
    const usable = `AND(${known}>0,OR(NOT(${partial}),SUMIFS(${this.span(productField.priced, entry)},${eligible})>0))`;
    const formula = ifNonempty(count,
      `IF(${usable},IF(OR(${partial},${estimated},NOT(ISNUMBER(${raw}))),${labels},${raw}),"${NOT_CALCULATED}")`);
    const isPartial = entry.partial || entry.money.known < entry.count;
    const value = !entry.money.known || (isPartial && !entry.priced) ? NOT_CALCULATED
      : isPartial || entry.estimated || typeof exact === "string"
        ? `${isPartial ? PARTIAL : ""}${typeof exact === "number" ? comma(fixedHundredths(entry.money.total)) : fixedHundredths(entry.money.total)}${CURRENCY}${entry.estimated ? ESTIMATED : ""}`
        : exact;
    return { formula, value };
  }

  private idle(entry: Scope, count: string): Measure {
    const empty = literal(EMPTY);
    if (!entry.count) return { formula: empty, value: EMPTY };
    if (!this.certified) return { formula: ifNonempty(count, '"ТБД не рассчитан"', empty), value: "ТБД не рассчитан" };
    const idle = `SUMIFS(${this.span(productField.idle, entry)},${this.span(productField.visible, entry)},1)`;
    const percent = comma(String(Number((100 * entry.idle / entry.count).toFixed(2))));
    return {
      formula: ifNonempty(count, `"ТБД: "&${idle}&" из "&${count}&" ("&ROUND(100*${idle}/${count},2)&"%)"`, empty),
      value: `ТБД: ${entry.idle} из ${entry.count} (${percent}%)`
    };
  }

  private quantities(row: ExcelJS.Row, entry: Scope, arithmetic: TurnoverExactFilterAmounts): Measure {
    const unknownUnit = this.unitIndexes.get(null);
    const first = summaryField.unitStart;
    const values: string[] = [];
    for (const [id, unit] of entry.units) {
      const visible = this.span(productField.visible, unit);
      const units = this.span(productField.unit, unit);
      const eligible = `${units},${id},${visible},1`;
      const count = `COUNTIFS(${eligible})`;
      const label = this.unitLabels[id - 1]!;
      const field = first + values.length;
      if (unknownUnit === id || !unit.known) {
        const value = `${label}: ${unknownUnit === id ? "количество не суммируется" : "не рассчитано"}`;
        this.helper(row, field, { formula: ifNonempty(count, literal(value)), result: value });
        values.push(value);
        continue;
      }
      const quantity = this.span(productField.quantity, unit);
      const known = `COUNTIFS(${eligible},${quantity},"<>")`;
      const slot = id - 1;
      const exact = excelValue(unit.total);
      const limb = arithmetic.usesLimbs(slot)
        ? arithmetic.formula(row, unit.first, unit.last, slot, { units, visible, id }) : undefined;
      const rawField = field + this.unitLabels.length;
      if (!limb) this.helper(row, rawField, { formula: `SUMIFS(${quantity},${eligible})/1E${arithmetic.places(slot)}`, result: exact });
      const raw = limb?.raw ?? this.ref(rawField, row.number);
      const rounded = `ROUND(${raw},2)`;
      const format = `IF(${rounded}=ROUND(${rounded},0),"0",IF(${rounded}=ROUND(${rounded},1),"0.0","0.00"))`;
      const formatted = `TEXT(${rounded},${format})`;
      const fmt = limb ? `IF(ISNUMBER(${raw}),${formatted},${limb.rounded})` : formatted;
      const decimals = fixedHundredths(unit.total).replace(/\.?0+$/, "");
      const display = typeof exact === "number" ? comma(decimals) : decimals;
      const value = `${unit.known < unit.count ? PARTIAL : ""}${display} ${label}`;
      this.helper(row, field, { formula: ifNonempty(count, ifNonempty(known,
        `IF(${known}<${count},"${PARTIAL}","")&${fmt}&${literal(` ${label}`)}`, literal(`${label}: не рассчитано`))), result: value });
      values.push(value);
    }
    const refs = `${this.ref(first, row.number)}:${this.ref(first + values.length - 1, row.number)}`;
    return { formula: `_xlfn.TEXTJOIN("${SEPARATOR}",TRUE,${refs})`, value: values.join(SEPARATOR) };
  }
}
