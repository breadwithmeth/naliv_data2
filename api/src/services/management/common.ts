import { Prisma } from "@prisma/client";
import { config } from "../../config.js";

export type ManagementMetricParams = {
  from?: Date;
  to?: Date;
  limit: number;
};

export function quoteIdent(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function qualifiedTable(tableName: string) {
  return Prisma.raw(`${quoteIdent(config.PGSCHEMA)}.${quoteIdent(tableName)}`);
}

export function dateFilters(alias: string, params: ManagementMetricParams) {
  const ref = Prisma.raw(alias);
  const filters: Prisma.Sql[] = [
    Prisma.sql`${ref}.date is not null`,
    Prisma.sql`${ref}.deletion_mark is not true`,
    Prisma.sql`${ref}.posted = true`
  ];
  if (params.from) {
    filters.push(Prisma.sql`${ref}.date >= ${params.from}`);
  }
  if (params.to) {
    filters.push(Prisma.sql`${ref}.date < ${params.to}`);
  }
  return Prisma.join(filters, " and ");
}

export function storeName(description: string | null, key: string) {
  if (description?.trim()) {
    return description;
  }
  return key === "Без магазина" ? key : `Магазин ${key}`;
}
