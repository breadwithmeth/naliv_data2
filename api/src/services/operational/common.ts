import { Prisma } from "@prisma/client";
import { config } from "../../config.js";

export function quoteIdent(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function qualifiedTable(tableName: string) {
  return Prisma.raw(`${quoteIdent(config.PGSCHEMA)}.${quoteIdent(tableName)}`);
}

export function displayStoreName(name: string | null, key: string) {
  return name?.trim() || (key === "Без магазина" ? key : `Магазин ${key}`);
}
