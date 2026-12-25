import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { SourceTables } from "./legacy-history.js";
import type { ReloadReadinessState } from "./reload-readiness.js";

export const PURCHASE_PRICE_SOURCES = {
  documents: "document_postuplenie_tovarov",
  lines: "document_postuplenie_tovarov_tovary"
} as const;
const key = z.string().min(1).max(100);
const dimension = z.string().max(100).nullable();
const localTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/).refine(s => {
  const parsed = new Date(`${s}Z`);
  return s.slice(0, 4) !== "0000" && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === s.slice(0, 10);
});
const decimalText = z.string().max(100).regex(/^-?\d+(?:\.\d+)?$/);
const sourceNumber = z.union([decimalText, z.number().finite().transform(String)]);
const lineNumber = z.union([z.string().regex(/^[1-9]\d{0,17}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String)]);
const documentSchema = z.object({
  Ref_Key: key, Date: localTimestamp, Posted: z.literal(true), DeletionMark: z.literal(false),
  Магазин_Key: key, Товары: z.array(z.unknown())
});
const lineSchema = z.object({
  LineNumber: lineNumber, Номенклатура_Key: key, Характеристика_Key: dimension, Упаковка_Key: dimension,
  Количество: sourceNumber, Сумма: sourceNumber, Цена: z.union([decimalText, z.number().int().safe().transform(String)]).nullable()
});
const archiveManifest = z.object({ binding: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
type ReceiptLine = {
  receiptKey: string; receiptAt: string; storeKey: string; lineNumber: string; itemKey: string;
  characteristic: string | null; packaging: string | null; quantity: string; amount: string; price: string | null;
};
export type ReceiptPriceSnapshot = ReadonlyMap<string, readonly ReceiptLine[]>;

/** One original 1C receipt per JSONL line. Never derive Цена from the compact sum. */
export function decodeReceiptPrices(text: string): ReceiptPriceSnapshot {
  const docs = new Map<string, ReceiptLine[] | null>();
  for (const row of text.split(/\r?\n/)) {
    if (!row.trim()) continue;
    let json: unknown;
    try { json = JSON.parse(row); } catch { continue; }
    const result = documentSchema.safeParse(json);
    if (!result.success) continue;
    const doc = result.data;
    if (docs.has(doc.Ref_Key)) {
      docs.set(doc.Ref_Key, null);
      continue;
    }
    const parsed = new Map<string, ReceiptLine | null>();
    for (const raw of doc.Товары) {
      const item = lineSchema.safeParse(raw);
      if (!item.success) continue;
      const l = item.data;
      parsed.set(l.LineNumber, parsed.has(l.LineNumber) ? null : {
        receiptKey: doc.Ref_Key, receiptAt: doc.Date, storeKey: doc.Магазин_Key, lineNumber: l.LineNumber,
        itemKey: l.Номенклатура_Key, characteristic: l.Характеристика_Key, packaging: l.Упаковка_Key,
        quantity: l.Количество, amount: l.Сумма, price: l.Цена
      });
    }
    docs.set(doc.Ref_Key, [...parsed.values()].filter((line): line is ReceiptLine => line !== null));
  }
  const byItem = new Map<string, ReceiptLine[]>();
  for (const lines of docs.values()) for (const line of lines ?? []) {
    const group = byItem.get(line.itemKey);
    if (group) group.push(line);
    else byItem.set(line.itemKey, [line]);
  }
  return byItem;
}

export async function loadReceiptPrices(binding: string | undefined): Promise<ReceiptPriceSnapshot> {
  if (binding === undefined) return new Map();
  const path = process.env.COMPENSATION_RECEIPT_PRICE_PATH || "var/compensation-receipt-prices.jsonl";
  try {
    const manifest = archiveManifest.parse(JSON.parse(await readFile(`${path}.manifest.json`, "utf8")));
    if (manifest.binding === binding) {
      const payload = await readFile(path);
      if (createHash("sha256").update(payload).digest("hex") === manifest.sha256)
        return decodeReceiptPrices(payload.toString("utf8"));
    }
  } catch {
    // Missing or invalid evidence must not supply a confirmed purchase price.
  }
  return new Map();
}

function receiptCoverage(sources: ReloadReadinessState["coverageSources"]) {
  const entry = sources.find(({ source }) => source.key === PURCHASE_PRICE_SOURCES.documents
    && source.entity === "Document_ПоступлениеТоваров" && source.kind === "dated" && !source.unavailable
    && Object.values(PURCHASE_PRICE_SOURCES).every(table => source.tables.includes(table)));
  const floor = entry?.source.floor;
  const merged: Array<{ from: string; to: string }> = [];
  if (!entry || !floor) return merged;
  for (const interval of entry.intervals) {
    const from = interval.from < floor ? floor : interval.from;
    if (interval.to <= from) continue;
    const previous = merged.at(-1);
    if (!previous || previous.to < from) merged.push({ from, to: interval.to });
    else if (previous.to < interval.to) previous.to = interval.to;
  }
  return merged;
}

type PurchasePriceContext = {
  source: SourceTables; available: Set<string>; zero: string;
  itemKeys: Set<string>; branchKeys: Set<string>; from: string; to: string;
  coverageSources: ReloadReadinessState["coverageSources"]; receiptPrices: ReceiptPriceSnapshot;
};

/** The replica establishes which receipt was last; the offline export supplies its exact decimal price and dimensions. */
export function purchasePriceCte({ source, available, zero, itemKeys, branchKeys, from, to, coverageSources, receiptPrices }: PurchasePriceContext) {
  const { table, sameSchema, schemaColumn } = source;
  const { documents, lines } = PURCHASE_PRICE_SOURCES;
  const coverage = receiptCoverage(coverageSources).filter(interval => interval.from < to && interval.to > from);
  const floor = coverage[0]?.from;
  const evidence: ReceiptLine[] = [];
  if (floor) for (const item of itemKeys) for (const line of receiptPrices.get(item) ?? []) {
    if (branchKeys.has(line.storeKey) && line.receiptAt.slice(0, 10) >= floor && line.receiptAt.slice(0, 10) < to) evidence.push(line);
  }
  if (!available.has(documents) || !available.has(lines)) return Prisma.sql`
    priced as (
      select matched.*, null::numeric as known_price, false as unverified_return, false as missing_price,
        'purchase_price_unverified'::text as purchase_price_issue from matched
    )`;
  // Last resort, same store only: the replica's own receipt amount / quantity. Used when no exact price is confirmed.
  const replicaFallback = Prisma.sql`
    replica_receipts as materialized (
      select h.magazin_key, l.nomenklatura_key, h.date, round(sum(l.summa) / sum(l.kolichestvo), 2) as price
      from ${table(documents)} h
      join ${table(lines)} l on h.ref_key = coalesce(nullif(nullif(l._parent_ref_key, ''), ${zero}), l.ref_key)${sameSchema("l", "h")}
      where h.posted is true and h.deletion_mark is not true and h.date < ${to}::timestamp
        and h.magazin_key in (select magazin_key from purchase_keys)
        and l.nomenklatura_key in (select nomenklatura_key from purchase_keys)
        and l.kolichestvo > 0 and l.summa > 0
      group by h.magazin_key, l.nomenklatura_key, h.date
    ),
    replica_intervals as materialized (
      select r.*, lead(date) over (partition by magazin_key, nomenklatura_key order by date) as next_at from replica_receipts r
    ),
    priced as (
      select p.*, coalesce(p.exact_price, r.price) as known_price
      from priced_exact p left join replica_intervals r
        on r.magazin_key = p.magazin_key and r.nomenklatura_key = p.nomenklatura_key
        and r.date < p.date and (r.next_at is null or p.date <= r.next_at)
    )`;
  const keys = Prisma.sql`
    purchase_keys as materialized (
      select distinct magazin_key, nomenklatura_key, characteristic from matched
    ),`;
  if (!floor || !evidence.length) return Prisma.sql`
    ${keys}
    priced_exact as (
      select matched.*, null::numeric as exact_price, false as unverified_return, false as missing_price,
        'purchase_price_unverified'::text as purchase_price_issue from matched
    ),
    ${replicaFallback}`;
  return Prisma.sql`
    ${keys}
    receipt_evidence as materialized (
      select * from jsonb_to_recordset(${JSON.stringify(evidence)}::jsonb) as e(
        "receiptKey" text, "receiptAt" timestamp, "storeKey" text, "lineNumber" bigint, "itemKey" text,
        characteristic text, packaging text, quantity numeric, amount numeric, price numeric
      )
    ),
    receipt_headers as materialized (
      select h.ref_key, h.magazin_key, h.date${schemaColumn("h")} from ${table(documents)} h
      where h.posted is true and h.deletion_mark is not true and h.date >= ${floor}::timestamp and h.date < ${to}::timestamp
        and h.magazin_key in (select magazin_key from purchase_keys)
    ),
    receipt_lines as materialized (
      select h.magazin_key, l.nomenklatura_key, h.date, e.characteristic, e.price, e."receiptKey" is null as missing_details
      from ${table(lines)} l
      join receipt_headers h on h.ref_key = coalesce(nullif(nullif(l._parent_ref_key, ''), ${zero}), l.ref_key)${sameSchema("l", "h")}
      left join receipt_evidence e on e."receiptKey" = h.ref_key and e."receiptAt" = h.date and e."storeKey" = h.magazin_key
        and e."lineNumber" = l.line_number and e."itemKey" = l.nomenklatura_key
        and (e.quantity = l.kolichestvo or trunc(e.quantity) = l.kolichestvo)
        and (e.amount = l.summa or trunc(e.amount) = l.summa)
      -- A compact zero without exact details can be a truncated fractional receipt.
      where (e.quantity > 0 or (e."receiptKey" is null and (l.kolichestvo >= 0 or l.kolichestvo is null)))
        and ((h.magazin_key, l.nomenklatura_key) in (select magazin_key, nomenklatura_key from purchase_keys)) is true
        and coalesce(e.packaging, '') in ('', ${zero})
    ),
    receipt_events as (
      select k.magazin_key, k.nomenklatura_key, k.characteristic, l.date as effective_at,
        bool_or(l.missing_details) as missing_details, count(distinct l.price) > 1 as conflicting,
        case when bool_and(l.price is not null and l.price > 0) then min(l.price) end as candidate_price
      from purchase_keys k join receipt_lines l using (magazin_key, nomenklatura_key)
      where l.missing_details or coalesce(nullif(l.characteristic, ${zero}), '') = k.characteristic
      group by k.magazin_key, k.nomenklatura_key, k.characteristic, l.date
    ),
    receipt_intervals as materialized (
      select p.*, lead(effective_at) over (partition by magazin_key, nomenklatura_key, characteristic order by effective_at) as next_at
      from receipt_events p
    ),
    receipt_coverage as (
      select * from jsonb_to_recordset(${JSON.stringify(coverage)}::jsonb) as c("from" date, "to" date)
    ),
    purchase_resolution as (
      select k.*, p.candidate_price,
        case when not exists (select 1 from receipt_coverage c
            where c."from" <= coalesce(p.effective_at::date, k.date::date) and k.date::date < c."to")
            or p.missing_details then 'purchase_price_unverified'
          when p.conflicting then 'ambiguous_purchase_price'
          when p.candidate_price is null then 'missing_purchase_price'
        end as purchase_price_issue
      from matched k left join receipt_intervals p
        on p.magazin_key = k.magazin_key and p.nomenklatura_key = k.nomenklatura_key and p.characteristic = k.characteristic
        and p.effective_at < k.date and (p.next_at is null or k.date <= p.next_at)
    ),
    priced_exact as (
      select p.*, case when p.purchase_price_issue is null then p.candidate_price end as exact_price,
        false as unverified_return, false as missing_price from purchase_resolution p
    ),
    ${replicaFallback}`;
}
