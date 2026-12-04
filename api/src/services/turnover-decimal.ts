import { Decimal as RuntimeDecimal } from "@prisma/client/runtime/index-browser";
import type { TurnoverExact } from "./turnover-types.js";

// Fractional division has an isolated round-half-even context. Finite
// products and sums widen locally when their operands do not fit it.
export const D = RuntimeDecimal.clone({ precision: 64, rounding: RuntimeDecimal.ROUND_HALF_EVEN });
export type Decimal = RuntimeDecimal;
export const ZERO_AMOUNT = new D(0);

export function decimalAmount(value: string | number | null | undefined): Decimal | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const amount = new D(value);
    return amount.isFinite() ? amount.isZero() ? ZERO_AMOUNT : amount : null;
  } catch { return null; }
}

export function amountNumber(value: Decimal | null): number | null {
  if (value === null) return null;
  const number = value.toNumber();
  return Number.isFinite(number) ? number : null;
}

export function getTurnoverAmount<K extends string>(fields: Record<NoInfer<K>, number | null> & TurnoverExact<NoInfer<K>>, key: K): Decimal | null {
  return decimalAmount(fields.exact?.[key] ?? fields[key]);
}

/** Keep ordinary number fields; write exact text only when a number would lose digits. */
export function turnoverAmounts<K extends string>(values: Record<K, Decimal | null>): Record<K, number | null> & TurnoverExact<K> {
  const fields = {} as Record<K, number | null>;
  let exact: Partial<Record<K, string>> | undefined;
  for (const key of Object.keys(values) as K[]) {
    const amount = values[key];
    const number = amountNumber(amount);
    fields[key] = number;
    if (amount !== null && (number === null || !amount.eq(number))) {
      exact ??= {};
      exact[key] = amount.toFixed();
    }
  }
  return exact ? Object.assign(fields, { exact }) : fields;
}

function exactTerms(left: Decimal, right: Decimal) {
  // Align the units of the least significant places and reserve a carry.
  return Math.max(left.e, right.e) - Math.min(left.e - left.sd(), right.e - right.sd()) + 1;
}

export function addTurnoverAmounts(left: Decimal, right: Decimal): Decimal;
export function addTurnoverAmounts(left: Decimal | null, right: Decimal | null): Decimal | null;
export function addTurnoverAmounts(left: Decimal | null, right: Decimal | null): Decimal | null {
  if (left === null || right === null) return null;
  if (left.isZero()) return right;
  if (right.isZero()) return left;
  const precision = exactTerms(left, right);
  if (precision <= D.precision) return left.add(right);
  const Wide = D.clone({ precision });
  return new D(new Wide(left).add(right));
}

export function subtractTurnoverAmounts(left: Decimal, right: Decimal): Decimal;
export function subtractTurnoverAmounts(left: Decimal | null, right: Decimal | null): Decimal | null;
export function subtractTurnoverAmounts(left: Decimal | null, right: Decimal | null): Decimal | null {
  return addTurnoverAmounts(left, right?.negated() ?? null);
}

export function multiplyTurnoverAmounts(left: Decimal, right: Decimal | number): Decimal;
export function multiplyTurnoverAmounts(left: Decimal | null, right: Decimal | number | null): Decimal | null;
export function multiplyTurnoverAmounts(left: Decimal | null, right: Decimal | number | null): Decimal | null {
  if (left === null || right === null) return null;
  if (left.isZero()) return ZERO_AMOUNT;
  const factor = typeof right === "number" ? new D(right) : right;
  if (factor.isZero()) return ZERO_AMOUNT;
  if (factor.eq(1)) return left;
  const precision = left.sd() + factor.sd();
  if (precision <= D.precision) return left.mul(factor);
  const Wide = D.clone({ precision });
  return new D(new Wide(left).mul(factor));
}

/** Divide by a calendar count, keeping the standard rounding and room for full large integer parts. */
export function divideTurnoverByCount(amount: Decimal | null, count: number): Decimal | null {
  if (amount === null || count === 1 || amount.isZero()) return amount;
  // For a terminating quotient, every factor of 2 or 5 adds at most one place;
  // the bound of four places per decimal digit in the divisor covers both.
  const precision = Math.max(amount.e + 3, amount.sd() + 4 * String(count).length);
  if (precision <= D.precision) return amount.div(count);
  const Wide = D.clone({ precision });
  return new D(new Wide(amount).div(count));
}

export function sumTurnoverAmounts<T>(values: Iterable<T>, amount: (value: T) => Decimal | null): Decimal | null {
  let sum: Decimal | null = ZERO_AMOUNT;
  for (const value of values) {
    sum = addTurnoverAmounts(sum, amount(value));
    if (sum === null) break;
  }
  return sum;
}

/** Only positive daily closings count; the two calendar endpoints have half weight. */
export function chronologicalTurnoverStock<T>(values: readonly T[], amount: (value: T) => Decimal | null) {
  if (!values.length) return { weighted: null, average: null };
  let twiceWeighted = ZERO_AMOUNT, time = 0;
  for (let i = 0; i < values.length; i++) {
    const stock = amount(values[i]!);
    if (stock === null) return { weighted: null, average: null };
    if (!stock.gt(0)) continue;
    const weight = values.length > 1 && (i === 0 || i === values.length - 1) ? 1 : 2;
    twiceWeighted = addTurnoverAmounts(twiceWeighted, weight === 1 ? stock : multiplyTurnoverAmounts(stock, weight));
    time += weight;
  }
  return { weighted: multiplyTurnoverAmounts(twiceWeighted, 0.5), average: time ? divideTurnoverByCount(twiceWeighted, time) : ZERO_AMOUNT };
}
