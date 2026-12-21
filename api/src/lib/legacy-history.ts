import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
let cached: { at: number; liveFrom: string | null } | null = null;

/**
 * First day of the live schema's retail checks. Earlier history lives in the legacy schema;
 * null when there is no legacy schema (or nothing live), so reports read the live schema alone.
 */
export async function legacyCutoff(): Promise<string | null> {
  if (config.LEGACY_SCHEMA === "") return null;
  if (cached && Date.now() - cached.at < 60_000) return cached.liveFrom;
  const has = await prisma.$queryRaw<unknown[]>`select 1 from information_schema.tables
    where table_schema = ${config.LEGACY_SCHEMA} and table_name = 'document_chek_kkm'`;
  const first = has.length ? await prisma.$queryRawUnsafe<{ day: string | null }[]>(
    `select to_char(min(date), 'YYYY-MM-DD') as day from ${quote(config.PGSCHEMA)}.document_chek_kkm where posted is true and deletion_mark is not true`) : [];
  cached = { at: Date.now(), liveFrom: has.length ? first[0]?.day ?? null : null };
  return cached.liveFrom;
}

/**
 * A table of documents as one relation: live rows plus legacy rows dated before the cutoff.
 * `dateColumn` filters header tables; tabular parts (no date) are joined through their parent, so they are taken whole.
 */
export function withHistory(name: string, cutoff: string | null, dateColumn: string | null): Prisma.Sql {
  const live = `${quote(config.PGSCHEMA)}.${quote(name)}`;
  if (!cutoff) return Prisma.raw(live);
  const legacy = `${quote(config.LEGACY_SCHEMA)}.${quote(name)}`;
  const where = dateColumn ? ` where ${dateColumn} < '${cutoff}'::timestamp` : "";
  return Prisma.raw(`(select * from ${live} union all select * from ${legacy}${where})`);
}
