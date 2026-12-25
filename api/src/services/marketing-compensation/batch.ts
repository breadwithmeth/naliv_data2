import { Prisma } from "@prisma/client";
import { prisma } from "../../prisma.js";
import type { CompensationIssue } from "../marketing-compensation-types.js";
import { purchasePriceCte } from "../marketing-compensation-purchase-price.js";
import { ZERO, names, text, issue, decimal, titlePercentageMessages, money, addIssue } from "./common.js";
import type { Candidate, CalculatedSource, BatchContext } from "./loaders.js";
import { loadByKeys, indexRows, hasReport } from "./loaders.js";

export function valueBatch(candidates: Candidate[], { purchaseTitle, available, readiness, receiptPrices, source }: BatchContext) {
  const itemKeys = new Set<string>(), branchKeys = new Set<string>();
  const showSales = candidates.some(c => c.salesOnly);
  const showCompensation = candidates.some(c => !c.salesOnly);
  let from = candidates[0].from, to = candidates[0].to;
  for (const c of candidates) {
    itemKeys.add(c.itemKey);
    if (c.branchKey !== null) branchKeys.add(c.branchKey);
    if (c.from < from) from = c.from;
    if (c.to > to) to = c.to;
  }
  const itemKeyList = [...itemKeys];
  const inScope = Prisma.sql`m.magazin_key = c."branchKey" and m.nomenklatura_key = c."itemKey"
    and m.characteristic = coalesce(c."characteristicKey", '') and m.date >= c."from" and m.date < c."to"`;
  const nonzero = Prisma.sql`(m.quantity <> 0 or m.quantity is null)`;
  const hasSales = Prisma.sql`coalesce(bool_or(kind = 'sale' and quantity > 0), false)`;
  const hasReturns = Prisma.sql`coalesce(bool_or((kind = 'return' and quantity <> 0) or (kind = 'sale' and quantity < 0)), false)`;
  const salesCte = Prisma.sql`
      reports as materialized (
        select r.ref_key, r.magazin_key, r.date${source.schemaColumn("r")} from ${source.table(names.reports)} r
        where r.posted is true and r.deletion_mark is not true and r.date >= ${from}::timestamp and r.date < ${to}::timestamp
          and r.magazin_key = any(${[...branchKeys]}::text[])
          and exists (select 1 from branch_windows w where w."branchKey" = r.magazin_key
            and r.date >= w."from" and r.date < w."to")
      ),
      movements as (
        select r.magazin_key, r.date, l.nomenklatura_key, coalesce(nullif(l.harakteristika_key, ${ZERO}), '') as characteristic,
          l.kolichestvo as quantity, ${showCompensation ? Prisma.sql`l.tsena` : Prisma.sql`null::numeric`} as price,
          ${showSales ? Prisma.sql`l.summa as amount,` : Prisma.empty} 'sale'::text as kind
        from ${source.table(names.sales)} l join reports r on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key${source.sameSchema("l", "r")}
        where l.nomenklatura_key = any(${itemKeyList}::text[])
        union all
        select r.magazin_key, r.date, l.nomenklatura_key, coalesce(nullif(l.harakteristika_key, ${ZERO}), ''),
          -abs(l.kolichestvo), ${showCompensation ? Prisma.sql`(to_jsonb(l)->>'tsena')::numeric` : Prisma.sql`null::numeric`},
          ${showSales ? Prisma.sql`-abs(l.summa),` : Prisma.empty} 'return'::text
        from ${source.table(names.returns)} l join reports r on coalesce(l._parent_ref_key, l.ref_key) = r.ref_key${source.sameSchema("l", "r")}
        where l.nomenklatura_key = any(${itemKeyList}::text[])
      )`;
  const badRetailPrice = Prisma.sql`m.price is null or m.price < 0 or m.price::text in ('NaN','Infinity','-Infinity')`;
  const retailPrice = Prisma.sql`case when not (m.unverified_return or ${badRetailPrice}) then m.price end`;
  const fallbackNeeded = Prisma.sql`p.known_price is null`;
  const pricedCte = !showCompensation ? Prisma.empty : purchaseTitle
      ? purchasePriceCte({ source, available, zero: ZERO, itemKeys, branchKeys, from, to,
        coverageSources: readiness.coverageSources, receiptPrices: receiptPrices ?? new Map() })
      : Prisma.sql`
        priced as (
          select m.*, ${retailPrice} as known_price, ${badRetailPrice} as missing_price from matched m
        )`;
  const unverifiedReturn = Prisma.sql`m.kind = 'return' and not exists (
    select 1 from jsonb_to_recordset(${JSON.stringify(readiness.returnPriceIntervals)}::jsonb) as i("from" text, "to" text)
    where m.date >= i."from"::timestamp and m.date < i."to"::timestamp)`;
  // Preserve flags and unknown quantities before netting. Price each physical
  // timestamp group before attributing it to any number of matching activities.
  const matched = purchaseTitle ? Prisma.sql`
        select m.magazin_key, m.date, m.nomenklatura_key, m.characteristic, sum(quantity) as quantity,
          bool_or(quantity is null) as missing_quantity, ${hasSales} as has_sales, ${hasReturns} as has_returns
        from movements m where ${nonzero} and exists (select 1 from candidates c where c."salesOnly" is not true and ${inScope})
        group by m.magazin_key, m.date, m.nomenklatura_key, m.characteristic
      ` : Prisma.sql`
        select c.id, m.*, ${unverifiedReturn} as unverified_return
        from candidates c join movements m on ${inScope} where c."salesOnly" is not true and ${nonzero}
      `;
  const attributed = purchaseTitle ? Prisma.sql`priced p join candidates c on
    p.magazin_key = c."branchKey" and p.nomenklatura_key = c."itemKey" and p.characteristic = coalesce(c."characteristicKey", '')
    and p.date >= c."from" and p.date < c."to"
    where c."salesOnly" is not true and p.known_price is not null` : Prisma.sql`priced`;
  const salesFields = showSales ? Prisma.sql`, null::text as sold, null::text as returned, null::text as net_amount` : Prisma.empty;
  const noFallback = purchaseTitle ? Prisma.sql`, null::boolean as retail_fallback, null::text as fallback_rate,
    null::boolean as fallback_conflict, null::text as fallback_from, null::text as fallback_to` : Prisma.empty;
  const compensationRows = Prisma.sql`
      select id, known_price::text as price, sum(quantity)::text as quantity,
        ${purchaseTitle ? Prisma.sql`bool_or(missing_quantity)` : Prisma.sql`bool_or(quantity is null)`} as missing_quantity,
        ${purchaseTitle ? Prisma.sql`bool_or(has_sales)` : hasSales} as has_sales,
        ${purchaseTitle ? Prisma.sql`bool_or(has_returns)` : hasReturns} as has_returns,
        bool_or(unverified_return) as unverified_return, bool_or(missing_price) as missing_price
        ${salesFields} ${noFallback}
      from ${attributed} group by id, known_price`;
  const fallbackRows = Prisma.sql`
      select id, (${retailPrice})::text as price, sum(quantity)::text as quantity,
        bool_or(quantity is null) as missing_quantity, ${hasSales} as has_sales, ${hasReturns} as has_returns,
        bool_or(unverified_return) as unverified_return, bool_or(${badRetailPrice}) as missing_price
        ${salesFields}, true as retail_fallback, fallback_rate, fallback_conflict, fallback_from::date::text, fallback_to::date::text
      from (
        select c.id, m.*, ${unverifiedReturn} as unverified_return, rule."discountPct" as fallback_rate,
          coalesce(rule.conflict, false) as fallback_conflict, greatest(c."from", rule."from") as fallback_from,
          least(c."to", rule."to") as fallback_to
        from priced p
        join movements m using (magazin_key, nomenklatura_key, characteristic, date)
        join candidates c on ${inScope} and c."salesOnly" is not true
        left join lateral jsonb_to_recordset(c."fallbackRates") as rule("from" timestamp, "to" timestamp, "discountPct" text, conflict boolean)
          on m.date >= rule."from" and m.date < rule."to"
        where ${fallbackNeeded} and ${nonzero}
      ) m
      group by id, ${retailPrice}, fallback_rate, fallback_conflict, fallback_from, fallback_to`;
  const salesRows = Prisma.sql`
      select c.id, null::text as price, sum(m.quantity)::text as quantity,
        bool_or(m.quantity is null or m.quantity::text in ('NaN','Infinity','-Infinity')) as missing_quantity,
        ${hasSales} as has_sales, ${hasReturns} as has_returns,
        false as unverified_return, false as missing_price,
        coalesce(sum(m.quantity) filter (where m.quantity > 0), 0)::text as sold,
        (-coalesce(sum(m.quantity) filter (where m.quantity < 0), 0))::text as returned,
        case when bool_and(m.amount is not null and m.amount::text not in ('NaN','Infinity','-Infinity'))
          then sum(m.amount)::text end as net_amount
        ${noFallback}
      from candidates c join movements m on ${inScope}
      where c."salesOnly" is true and ${nonzero} group by c.id`;
  return prisma.$queryRaw<CalculatedSource[]>`
      with candidates as materialized (
        select * from jsonb_to_recordset(${JSON.stringify(candidates, ["id", "branchKey", "itemKey", "characteristicKey", "from", "to", "salesOnly", "fallbackRates", "discountPct", "conflict"])}::jsonb)
          as c(id int, "branchKey" text, "itemKey" text, "characteristicKey" text, "from" timestamp, "to" timestamp,
            "salesOnly" boolean, "fallbackRates" jsonb)
      ), branch_windows as (
        select distinct "branchKey", "from", "to" from candidates where "branchKey" is not null
      ), ${salesCte}
      ${showCompensation ? Prisma.sql`, matched as materialized (${matched}), ${pricedCte} ${compensationRows}` : Prisma.empty}
      ${showCompensation && purchaseTitle ? Prisma.sql`union all ${fallbackRows}` : Prisma.empty}
      ${showSales ? Prisma.sql`${showCompensation ? Prisma.sql`union all` : Prisma.empty} ${salesRows}` : Prisma.empty}
  `;
}

export async function appendBatch(candidates: Candidate[], context: BatchContext) {
  const { daysByBranch, purchaseTitle, available } = context;
  const calculated = await valueBatch(candidates, context);
  calculated.sort((a, b) => a.id - b.id);
  const movedItems = new Set<string | null>();
  for (const source of calculated) movedItems.add(candidates[source.id].itemKey);
  const itemByKey = available.has(names.items) ? indexRows(await loadByKeys(names.items, Prisma.sql`ref_key, description, naimenovanie_polnoe,
    to_jsonb(catalog_nomenklatura)->>'shtrihkod' as shtrihkod, to_jsonb(catalog_nomenklatura)->>'barcode' as barcode`, Prisma.sql`ref_key`, movedItems)) : undefined;
  let sourceIndex = 0;
  for (const c of candidates) {
    const { branch } = c;
    if (!hasReport(c.branchKey === null ? undefined : daysByBranch.get(c.branchKey), c)) {
      addIssue(branch.issues, "missing_quantity", `Нет отчётов продаж филиала за интервал [${c.from}, ${c.to}); отсутствие движений не подтверждено.`);
    }
    while (calculated[sourceIndex]?.id === c.id) {
      const source = calculated[sourceIndex++];
      branch.hasSales ||= source.has_sales;
      branch.hasReturns ||= source.has_returns;
      const item = itemByKey?.get(c.itemKey);
      const issues: CompensationIssue[] = [];
      const barcode = text(item?.shtrihkod) ?? text(item?.barcode);
      const quantity = source.missing_quantity ? null : decimal(source.quantity);
      if (quantity === null) issues.push(issue("missing_quantity", "Количество движения не определено."));
      if (c.salesOnly) {
        const netAmount = decimal(source.net_amount);
        if (netAmount === null) issues.push(issue("missing_sales_amount", "Для части движений нет суммы продажи или возврата; сумма нетто не определена."));
        branch.rows.push({
          itemKey: c.itemKey, characteristicKey: c.characteristicKey,
          name: text(item?.naimenovanie_polnoe) ?? text(item?.description) ?? c.itemKey, barcode,
          price: null, discountPct: null, unitCompensation: null, compensation: null, quantity: quantity?.toNumber() ?? null,
          sales: { sold: quantity === null ? null : decimal(source.sold)?.toNumber() ?? null,
            returned: quantity === null ? null : decimal(source.returned)?.toNumber() ?? null, netAmount: netAmount === null ? null : money(netAmount) },
          from: c.from, to: c.to, issues
        });
        continue;
      }
      const rate = decimal(source.retail_fallback ? source.fallback_rate : c.discountPct);
      if (purchaseTitle && !source.retail_fallback) {
        const code = c.conflict ? "conflicting_percentage" : rate === null ? "missing_percentage" : null;
        if (code) issues.push(issue(code, titlePercentageMessages[code]));
      } else if (source.retail_fallback ? source.fallback_conflict : c.conflict) issues.push(issue("conflicting_percentage", "Для товара действуют пересекающиеся правила с разными процентами компенсации."));
      else if (rate === null) issues.push(issue("missing_percentage", "Нет корректного процентного префикса названия правила."));
      const price = decimal(source.price);
      if (source.missing_price) issues.push(issue("missing_price", "Нет корректной цены до скидки в строке продажи/возврата 1С."));
      if (source.unverified_return) issues.push(issue("return_price_unverified", "Цена возврата за этот день ещё не подтверждена сверкой источника и назначения."));
      const unit = price !== null && rate !== null ? price.mul(rate).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP) : null;
      const compensation = unit !== null && quantity !== null ? money(quantity.mul(unit)) : null;
      branch.rows.push({ itemKey: c.itemKey, characteristicKey: c.characteristicKey,
        name: text(item?.naimenovanie_polnoe) ?? text(item?.description) ?? c.itemKey, barcode,
        price: price?.toNumber() ?? null, discountPct: rate?.toNumber() ?? null,
        unitCompensation: unit?.toNumber() ?? null, quantity: quantity?.toNumber() ?? null, compensation,
        retailFallback: source.retail_fallback ? true : undefined,
        from: source.fallback_from ?? c.from, to: source.fallback_to ?? c.to, issues });
    }
  }
}
