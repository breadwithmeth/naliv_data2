import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { createReloadReadinessReader, readReloadReadiness, type ReloadReadinessState } from "./reload-readiness.js";

type Executor = Pick<Prisma.TransactionClient, "$queryRaw" | "$queryRawUnsafe">;
/**
 * Documents dated in [from, liveFrom) are read from LEGACY_SCHEMA, later ones from PGSCHEMA. Both schemas hold
 * April and May 2026, so a document and its lines must always come from the same side of `liveFrom`.
 */
export type LegacyHistory = { from: string; liveFrom: string };
export type HistoryReadiness = ReloadReadinessState & { readonly legacyHistory?: LegacyHistory };

/** Amounts are cast because the two schemas store some of them with different numeric types. */
const number = (column: string) => `${column}::numeric as ${column}`;
const soldLines = ["_parent_ref_key", "ref_key", "nomenklatura_key", "harakteristika_key", "sklad_key", number("kolichestvo"), number("tsena"), number("summa")];
const documents: Record<string, { header: string[]; lines: Record<string, string[]> }> = {
  document_otchet_o_roznichnyh_prodazhah: {
    header: ["ref_key", "date", "magazin_key", "posted", "deletion_mark", number("summa_dokumenta")],
    lines: { tovary: ["_id", ...soldLines], vozvraschennye_tovary: soldLines }
  },
  document_chek_kkm: {
    header: ["ref_key", "date", "magazin_key", "posted", "deletion_mark"],
    lines: { tovary: ["_parent_ref_key", "nomenklatura_key", "shtrihkod"] }
  },
  document_postuplenie_tovarov: {
    header: ["ref_key", "date", "magazin_key", "sklad_key", "zakaz_postavschiku_key", "posted", "deletion_mark"],
    lines: { tovary: ["_parent_ref_key", "ref_key", "line_number", "nomenklatura_key", number("kolichestvo"), number("summa")] }
  },
  document_zakaz_postavschiku: {
    header: ["ref_key", "date", "magazin_key", "sklad_key", "data_postupleniya", "zakryt", "posted", "deletion_mark"],
    lines: { tovary: ["_parent_ref_key", "nomenklatura_key", number("kolichestvo")] }
  }
};
const headers = new Map<string, string[]>(Object.entries(documents).map(([name, { header }]) => [name, header]));
const lineTables = new Map<string, string[]>(Object.entries(documents).flatMap(([name, { lines }]) =>
  Object.entries(lines).map(([part, columns]) => [`${name}_${part}`, columns] as const)));
const COST_TABLES = ["document_ustanovka_sebestoimosti", "document_ustanovka_sebestoimosti_tovary"];

const quoted = (schema: string, name: string) => `"${schema.replaceAll('"', '""')}"."${name}"`;
export const legacyTable = (name: string) => Prisma.raw(quoted(config.LEGACY_SCHEMA, name));

export type SourceTables = {
  table: (name: string) => Prisma.Sql;
  /** Extra join condition that keeps lines with the header of their own schema; empty without history. */
  sameSchema: (line: string, header: string) => Prisma.Sql;
  /**
   * Restricts lines to the listed headers inside the index. Lines are found by item, and an item's legacy lines go
   * back to 2019: without this every one of them is read from the table before the header rejects it.
   */
  onlyOf: (line: string, headerKeys: Prisma.Sql) => Prisma.Sql;
  /** Header column needed by `sameSchema` when headers pass through a CTE; starts with a comma. */
  schemaColumn: (header: string) => Prisma.Sql;
};

/** Without history every name is the plain live table, so reports of the live period run unchanged queries. */
export function sourceTables(history: LegacyHistory | null): SourceTables {
  const live = (name: string) => Prisma.raw(quoted(config.PGSCHEMA, name));
  if (!history) return { table: live, sameSchema: () => Prisma.empty, onlyOf: () => Prisma.empty, schemaColumn: () => Prisma.empty };
  const both = (name: string, columns: string[], livePart = Prisma.empty, legacyPart = Prisma.empty) => {
    const select = Prisma.raw(columns.join(", "));
    return Prisma.sql`(select ${select}, false as is_legacy from ${live(name)} ${livePart}
      union all select ${select}, true from ${legacyTable(name)} ${legacyPart})`;
  };
  return {
    table: name => {
      const header = headers.get(name), lines = lineTables.get(name);
      // Line branches carry no filter: that keeps their indexes usable from a join.
      return header ? both(name, header, Prisma.sql`where date >= ${history.liveFrom}::timestamp`, Prisma.sql`where date >= ${history.from}::timestamp and date < ${history.liveFrom}::timestamp`)
        : lines ? both(name, lines) : live(name);
    },
    sameSchema: (line, header) => Prisma.raw(` and ${line}.is_legacy = ${header}.is_legacy`),
    onlyOf: (line, headerKeys) => Prisma.sql` and ${Prisma.raw(line)}."_parent_ref_key" = any(array(${headerKeys}))`,
    schemaColumn: header => Prisma.raw(`, ${header}.is_legacy`)
  };
}

const RETAIL_KEYS = ["retail", "receipts"];
type CoverageSource = ReloadReadinessState["coverageSources"][number];
/** Start of the contiguous verified days that reach the source horizon, or null when the horizon itself is not verified. */
function verifiedStart({ source, intervals }: CoverageSource): string | null {
  if (!source.floor) return null;
  let run: { from: string; to: string } | undefined;
  for (const interval of intervals) {
    if (run && interval.from <= run.to) { if (interval.to > run.to) run.to = interval.to; }
    else if (run && run.from <= source.floor && run.to > source.floor) break;
    else run = { ...interval };
  }
  return run && run.from <= source.floor && run.to > source.floor ? run.from : null;
}

/**
 * Adds the legacy period to the retail, cheque and supplier receipt horizons. Those days are complete copies but were
 * not compared with 1C line by line: consumers must show `legacyHistory` next to figures that include them.
 */
export function withLegacyHistory(state: ReloadReadinessState, from: string | null): HistoryReadiness {
  const starts = RETAIL_KEYS.map(key => {
    const source = state.coverageSources.find(value => value.source.key === key);
    return source && !source.source.unavailable ? verifiedStart(source) : null;
  });
  if (!from || starts.some(start => start === null)) return state;
  const liveFrom = starts.sort().at(-1)!;
  if (from >= liveFrom) return state;
  const legacy = { from, to: liveFrom };
  return {
    ...state, binding: `${state.binding}:legacy:${from}:${liveFrom}`, legacyHistory: { from, liveFrom },
    coverageSources: state.coverageSources.map(entry => ![...RETAIL_KEYS, "document_postuplenie_tovarov"].includes(entry.source.key) ? entry
      : { source: { ...entry.source, floor: from }, intervals: [legacy, ...entry.intervals.filter(({ to }) => to > liveFrom)] }),
    returnPriceIntervals: [legacy, ...state.returnPriceIntervals],
    priceSourceEvidence: state.priceSourceEvidence, stockEntryCostAvailable: state.stockEntryCostAvailable,
    stockEntryCostBackfillVerified: state.stockEntryCostBackfillVerified, stockEntryCostCoverage: state.stockEntryCostCoverage,
    stockEntryHistoricalReceiptCoverage: state.stockEntryHistoricalReceiptCoverage
  };
}

/** First whole day of the legacy retail reports, or null when the schema is switched off or incomplete. */
async function legacyStart(db: Pick<Executor, "$queryRaw">): Promise<string | null> {
  if (!config.LEGACY_SCHEMA) return null;
  const names = [...headers.keys(), ...lineTables.keys(), ...COST_TABLES];
  const [{ present }] = await db.$queryRaw<[{ present: boolean }]>`
    select count(*) = ${names.length} as present from information_schema.tables
    where table_schema = ${config.LEGACY_SCHEMA} and table_name = any(${names}::text[])`;
  if (!present) return null;
  const [first] = await db.$queryRaw<{ day: string | null }[]>`
    select to_char(min(date) + interval '1 day', 'YYYY-MM-DD') as day from ${legacyTable("document_otchet_o_roznichnyh_prodazhah")}
    where posted = true and deletion_mark is not true`;
  return first?.day ?? null;
}

/** Reload readiness of the reports that can read the legacy period: turnover and marketing. */
export async function readHistoryReadiness(db: Executor = prisma): Promise<HistoryReadiness> {
  return withLegacyHistory(await readReloadReadiness(db), await legacyStart(db));
}
export const getHistoryReadiness: () => Promise<HistoryReadiness> = createReloadReadinessReader(readHistoryReadiness);

/** Days before the first day of a report in which legacy documents are still looked up, e.g. for the last sale of an item. */
const LEGACY_LOOKBACK_DAYS = 365;

/** The legacy period is needed only by a request that starts before the live documents. */
export function historyFor(readiness: { legacyHistory?: LegacyHistory }, earliest: string): LegacyHistory | null {
  const history = readiness.legacyHistory;
  if (!history || earliest >= history.liveFrom) return null;
  const lookback = new Date(Date.parse(earliest) - LEGACY_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  return { from: lookback > history.from ? lookback : history.from, liveFrom: history.liveFrom };
}
