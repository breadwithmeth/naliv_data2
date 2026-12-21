import { Prisma } from "@prisma/client";
import { config } from "../../config.js";

export type SalesPeriod = "day" | "week" | "month";

export type SalesReportParams = {
  period: SalesPeriod;
  from?: Date;
  to?: Date;
  storeLimit: number;
};

export function quoteIdent(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function qualifiedTable(tableName: string) {
  return Prisma.raw(`${quoteIdent(config.PGSCHEMA)}.${quoteIdent(tableName)}`);
}

export function checkFilters(params: SalesReportParams) {
  const filters: Prisma.Sql[] = [
    Prisma.sql`c.date is not null`,
    Prisma.sql`c.deletion_mark is not true`,
    Prisma.sql`c.posted = true`,
    Prisma.sql`coalesce(c.summa_dokumenta, 0) <> 0`
  ];

  if (params.from) {
    filters.push(Prisma.sql`c.date >= ${params.from}`);
  }
  if (params.to) {
    filters.push(Prisma.sql`c.date < ${params.to}`);
  }
  return Prisma.join(filters, " and ");
}

export function retailReportFilters(params: SalesReportParams) {
  const filters: Prisma.Sql[] = [
    Prisma.sql`r.date is not null`,
    Prisma.sql`r.deletion_mark is not true`,
    Prisma.sql`r.posted = true`
  ];
  if (params.from) {
    filters.push(Prisma.sql`r.date >= ${params.from}`);
  }
  if (params.to) {
    filters.push(Prisma.sql`r.date < ${params.to}`);
  }
  return Prisma.join(filters, " and ");
}

export function checksCte(params: SalesReportParams) {
  const checksTable = qualifiedTable("document_chek_kkm");
  const itemsTable = qualifiedTable("document_chek_kkm_tovary");
  const whereSql = checkFilters(params);
  const unknownStore = "Без магазина";
  const emptyRef = "00000000-0000-0000-0000-000000000000";

  return Prisma.sql`
    with selected_checks as materialized (
      select
        c.ref_key,
        c.date,
        coalesce(c.summa_dokumenta, 0)::float8 as document_amount,
        (coalesce(c.vid_operatsii, '') like '%Возврат%' or coalesce(c.vid_operatsii, '') like '%возврат%') as is_return,
        c.otchet_o_roznichnyh_prodazhah_key,
        c.magazin_key
      from ${checksTable} c
      where ${whereSql}
    ),
    selected_check_items as materialized (
      select
        c.ref_key,
        c.is_return,
        t.nomenklatura_key,
        case when c.is_return
          then -coalesce(t.kolichestvo, 0)
          else coalesce(t.kolichestvo, 0)
        end as quantity,
        case when c.is_return
          then -coalesce(t.summa, 0)
          else coalesce(t.summa, 0)
        end as revenue
      from ${itemsTable} t
      join selected_checks c on c.ref_key = t."_parent_ref_key"
    ),
    item_totals as (
      select ref_key as parent_ref_key, sum(quantity)::float8 as item_quantity
      from selected_check_items
      group by ref_key
    ),
    checks as materialized (
      select
        c.ref_key,
        c.date as sale_at,
        case when c.is_return then 0 else c.document_amount end::float8 as gross_revenue,
        case when c.is_return then c.document_amount else 0 end::float8 as return_amount,
        case when c.is_return then -c.document_amount else c.document_amount end::float8 as revenue,
        c.is_return,
        i.item_quantity,
        nullif(c.otchet_o_roznichnyh_prodazhah_key, ${emptyRef}) as retail_report_key,
        coalesce(nullif(c.magazin_key, ''), ${unknownStore}) as store_key
      from selected_checks c
      left join item_totals i on i.parent_ref_key = c.ref_key
    )
  `;
}

export function displayStoreName(name: string | null, key: string) {
  if (name && name !== key) {
    return name;
  }

  if (key === "Без магазина") {
    return key;
  }

  return `Магазин ${key}`;
}

export function retailReportCte(params: SalesReportParams) {
  const reportsTable = qualifiedTable("document_otchet_o_roznichnyh_prodazhah");
  const reportItemsTable = qualifiedTable("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnItemsTable = qualifiedTable(
    "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"
  );
  const whereSql = retailReportFilters(params);

  return Prisma.sql`
    selected_retail_reports as materialized (
      select r.ref_key, r.date, r.magazin_key
      from ${reportsTable} r
      where ${whereSql}
    ),
    retail_items as (
      select
        r.date as sale_at,
        ri.nomenklatura_key,
        nullif(r.magazin_key, '') as magazin_key,
        coalesce(ri.kolichestvo, 0)::float8 as sold_qty,
        coalesce(ri.summa, 0)::float8 as line_revenue
      from ${reportItemsTable} ri
      join selected_retail_reports r on r.ref_key = ri."_parent_ref_key"
      where ri.nomenklatura_key is not null
      union all
      select
        r.date as sale_at,
        ri.nomenklatura_key,
        nullif(r.magazin_key, '') as magazin_key,
        -coalesce(ri.kolichestvo, 0)::float8 as sold_qty,
        -coalesce(ri.summa, 0)::float8 as line_revenue
      from ${returnItemsTable} ri
      join selected_retail_reports r on r.ref_key = ri."_parent_ref_key"
      where ri.nomenklatura_key is not null
    )
  `;
}
