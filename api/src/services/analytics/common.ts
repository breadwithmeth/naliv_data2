import { config } from "../../config.js";
import { prisma } from "../../prisma.js";

export const numericTypes = new Set([
  "smallint",
  "integer",
  "bigint",
  "decimal",
  "numeric",
  "real",
  "double precision",
  "money"
]);

export const temporalTypes = new Set([
  "date",
  "timestamp without time zone",
  "timestamp with time zone",
  "time without time zone",
  "time with time zone"
]);

export const textTypes = new Set([
  "text",
  "character varying",
  "character",
  "uuid",
  "USER-DEFINED"
]);

export type DbColumn = {
  name: string;
  dataType: string;
  nullable: boolean;
  isNumeric: boolean;
  isTemporal: boolean;
  isText: boolean;
};

export type DbTable = {
  name: string;
  kind: string;
  estimatedRows: number | null;
  totalBytes: number;
};

export type DataGroupKey =
  | "documents"
  | "documentLines"
  | "catalogs"
  | "balances"
  | "other";

export type DataGroup = {
  key: DataGroupKey;
  tableCount: number;
  estimatedRows: number | null;
  totalBytes: number;
  columnCount: number;
  numericColumnCount: number;
  temporalColumnCount: number;
  sampleTables: string[];
};

export type SchemaColumn = {
  table_name: string;
  column_name: string;
  data_type: string;
};

export const dataGroupOrder: DataGroupKey[] = [
  "documents",
  "documentLines",
  "catalogs",
  "balances",
  "other"
];

export const serviceColumns = [
  "_id",
  "_loaded_at",
  "_parent_ref_key",
  "_parent_line_index"
];

export function quoteIdent(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function qualifiedTable(tableName: string) {
  return `${quoteIdent(config.PGSCHEMA)}.${quoteIdent(tableName)}`;
}

export async function assertTableExists(tableName: string) {
  const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
    select c.relname as table_name
    from pg_class c
    where c.relnamespace = to_regnamespace(${config.PGSCHEMA})
      and c.relname = ${tableName}
      and c.relkind in ('r', 'p', 'v', 'm')
    limit 1
  `;

  if (rows.length === 0) {
    throw Object.assign(new Error("Таблица не найдена"), { statusCode: 404 });
  }
}
