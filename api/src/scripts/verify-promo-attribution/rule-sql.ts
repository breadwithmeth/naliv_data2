export const EMPTY_REF = "00000000-0000-0000-0000-000000000000";
export const UNKNOWN_STORE = "Без магазина";

// Segment composition mirrors the 1C data-composition schema: each item of the
// "ФормированиеСегмента" variant is an element whose xsi:type attribute is
// d6p1:CatalogRef.Номенклатура and whose text is the item UUID. Only the
// segments used by the selected promotions are parsed, and the promotion
// windows come from the same tables the service reads.
export function buildRuleSql(schema: string): string {
  return `
  promo as (
    select a.ref_key, a.number, a.naimenovanie_aktsii, a.dlya_vseh_magazinov,
           a.data_nachala_deystviya, a.data_okonchaniya_deystviya
    from ${schema}.document_marketingovaya_aktsiya a
    where a.deletion_mark is not true and a.posted = true
  ),
  promo_store as (
    select distinct m."_parent_ref_key" as promo_key, m.magazin_key as store_key
    from ${schema}.document_marketingovaya_aktsiya_magaziny m
    where m.magazin_key is not null and m.magazin_key <> '${EMPTY_REF}'
  ),
  all_store as (
    select distinct m.ref_key as store_key
    from ${schema}.catalog_magaziny m
    where m.deletion_mark is not true and m.ref_key <> '${EMPTY_REF}'
  ),
  rule as (
    select
      p.ref_key as promo_key,
      s.ref_key as discount_key,
      round(coalesce(s.znachenie_skidki_natsenki, 0)::numeric, 2)::float8 as pct,
      greatest(coalesce(d.data_nachala, p.data_nachala_deystviya),
               coalesce(p.data_nachala_deystviya, d.data_nachala)) as window_start,
      least(coalesce(d.data_okonchaniya, p.data_okonchaniya_deystviya),
            coalesce(p.data_okonchaniya_deystviya, d.data_okonchaniya)) as window_end,
      nullif(d.magazin_key, '${EMPTY_REF}') as rule_store_key,
      p.dlya_vseh_magazinov,
      seg.shema_komponovki_dannyh_base64_data as segment_schema
    from promo p
    join ${schema}.document_marketingovaya_aktsiya_skidki_natsenki d
      on d."_parent_ref_key" = p.ref_key
    join ${schema}.catalog_skidki_natsenki s on s.ref_key = d.skidka_natsenka_key
    left join ${schema}.catalog_segmenty_nomenklatury seg
      on seg.ref_key = s.segment_nomenklatury_predostavleniya_key
    where s.sposob_predostavleniya = 'Процент'
      and coalesce(s.znachenie_skidki_natsenki, 0) > 0
      and greatest(coalesce(d.data_nachala, p.data_nachala_deystviya),
                   coalesce(p.data_nachala_deystviya, d.data_nachala))
        < least(coalesce(d.data_okonchaniya, p.data_okonchaniya_deystviya),
                coalesce(p.data_okonchaniya_deystviya, d.data_okonchaniya))
  ),
  rule_store as (
    select r.promo_key, r.discount_key, store.store_key
    from rule r
    cross join lateral (
      select coalesce(
        case when r.rule_store_key is not null then array[r.rule_store_key] end,
        case when r.dlya_vseh_magazinov then (select array_agg(store_key) from all_store) end,
        (select array_agg(store_key) from promo_store ps where ps.promo_key = r.promo_key)
      ) as store_keys
    ) chosen
    cross join lateral unnest(coalesce(chosen.store_keys, array[]::text[])) as store(store_key)
  ),
  rule_item as (
    select r.promo_key, r.discount_key, matches.match[1]::text as item_key
    from rule r
    cross join lateral regexp_matches(
      convert_from(decode(r.segment_schema, 'base64'), 'UTF8'),
      'd6p1:CatalogRef\\.Номенклатура[^>]*>\\s*([0-9a-fA-F-]{36})\\s*<',
      'g'
    ) as matches(match)
    where r.segment_schema is not null
  ),
  line as materialized (
    select
      t."_id" as line_id,
      t."_parent_ref_key" as report_key,
      r.date as document_date,
      coalesce(nullif(r.magazin_key, ''), '${UNKNOWN_STORE}') as store_key,
      t.nomenklatura_key as item_key,
      coalesce(t.kolichestvo, 0)::float8 as quantity,
      coalesce(t.summa, 0)::float8 as revenue,
      (t.kolichestvo * t.tsena)::float8 as list_revenue
    from ${schema}.document_otchet_o_roznichnyh_prodazhah r
    join ${schema}.document_otchet_o_roznichnyh_prodazhah_tovary t
      on t."_parent_ref_key" = r.ref_key
    where r.date is not null
      and r.deletion_mark is not true
      and r.posted = true
      and r.summa_dokumenta > 0
      and r.date >= $1
      and r.date < $2
      and coalesce(t.kolichestvo, 0) > 0
      and coalesce(t.tsena, 0) > 0
      and t.nomenklatura_key is not null
      and t.summa < t.kolichestvo * t.tsena
  ),
  matched as (
    select
      l.line_id, l.report_key, l.document_date, l.store_key, l.item_key,
      l.quantity, l.revenue, l.list_revenue,
      pick.promo_key, pick.pct
    from line l
    cross join lateral (
      select r.promo_key, r.pct
      from rule r
      join rule_store rs
        on rs.promo_key = r.promo_key and rs.discount_key = r.discount_key
       and rs.store_key = l.store_key
      join rule_item ri
        on ri.promo_key = r.promo_key and ri.discount_key = r.discount_key
       and ri.item_key = l.item_key
      where l.document_date >= r.window_start
        and l.document_date < r.window_end
        and abs((1 - l.revenue / l.list_revenue) * 100 - r.pct) <= $3
      order by r.pct desc, r.promo_key
      limit 1
    ) pick
  )`;
}
