// What the plan needs from the current 1C and the regular sync does not load: the "Нормативный запас" checkbox of items
// and the customer orders of the call center. Orders are kept as daily totals per store and their receipts as totals per
// retail report, without any customer data.
import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { odataConfig, odataGet, type ODataConfig } from "../../scripts/import-old-retail/odata.js";
import { addMonths } from "./calc.js";
import { orderDaysOf, type OrderDoc } from "./order-days.js";

export const FLAGS_TABLE = "nomenklatura_normativnyy_zapas";
export const ORDERS_TABLE = "zakazy_pokupateley_po_dnyam";
export const ORDER_CHECKS_TABLE = "cheki_zakazov_po_otchetam";
const EMPTY = "00000000-0000-0000-0000-000000000000";
/** The current 1C starts in January 2025. */
const FIRST_MONTH = "2025-01";
const EVERY_MS = 3_600_000;

const name = (table: string) => `"${config.LEGACY_SCHEMA}"."${table}"`;
const list = async <T>(source: ODataConfig, entity: string, fields: string, filter: string) =>
  ((await odataGet(source, `${encodeURIComponent(entity)}?$format=json&$select=${encodeURIComponent(fields)}&$filter=${encodeURIComponent(filter)}`)) as { value: T[] }).value;

async function syncFlags(source: ODataConfig) {
  const rows = await list<{ Ref_Key: string; НормативныйЗапас: boolean; НормативныйЗапасКарагандаМаркса?: number }>(source, "Catalog_Номенклатура",
    "Ref_Key,НормативныйЗапас,НормативныйЗапасКарагандаМаркса", "IsFolder eq false");
  if (!rows.some((row) => row.НормативныйЗапас)) throw new Error("no item has the normative stock checkbox: kept the previous copy");
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`delete from ${name(FLAGS_TABLE)}`),
    prisma.$executeRawUnsafe(`insert into ${name(FLAGS_TABLE)} (ref_key, normativnyy_zapas, normativnyy_zapas_karaganda_marksa)
      select ref_key, flag, marksa from jsonb_to_recordset($1::jsonb) as r(ref_key text, flag boolean, marksa numeric)`,
      JSON.stringify(rows.map((row) => ({ ref_key: row.Ref_Key, flag: row.НормативныйЗапас === true, marksa: row.НормативныйЗапасКарагандаМаркса ?? 0 }))))
  ]);
}

async function syncOrders(source: ODataConfig, month: string) {
  const from = `${month}-01`, to = `${addMonths(month, 1)}-01`;
  const docs = await list<OrderDoc>(source, "Document_ЗаказПокупателя",
    "Date,Posted,DeletionMark,Магазин_Key,СуммаДокумента,Отменено,Еменю,Налив_Вольт,Налив_Яндекс,Налив_chocofood,Налив_ПризнакАгрегатор",
    `Date ge datetime'${from}T00:00:00' and Date lt datetime'${to}T00:00:00'`);
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`delete from ${name(ORDERS_TABLE)} where day >= $1::date and day < $2::date`, from, to),
    prisma.$executeRawUnsafe(`insert into ${name(ORDERS_TABLE)} (day, magazin_key, agregator, orders, amount)
      select day, store, aggregator, orders, amount from jsonb_to_recordset($1::jsonb) as r(day date, store text, aggregator boolean, orders int, amount numeric)`,
      JSON.stringify(orderDaysOf(docs)))
  ]);
}

/** Receipts of customer orders, summed by the retail report they are part of: exactly what the report's sales owe to orders. */
async function syncOrderChecks(source: ODataConfig, month: string) {
  const docs = await list<{ Posted: boolean; DeletionMark: boolean; ВидОперации: string; СуммаДокумента: number; ОтчетОРозничныхПродажах_Key: string }>(source, "Document_ЧекККМ",
    "Posted,DeletionMark,ВидОперации,СуммаДокумента,ОтчетОРозничныхПродажах_Key",
    `Date ge datetime'${month}-01T00:00:00' and Date lt datetime'${addMonths(month, 1)}-01T00:00:00' and ЗаказПокупателя_Key ne guid'${EMPTY}'`);
  const reports = new Map<string, { report: string; checks: number; amount: number }>();
  for (const doc of docs) {
    const report = doc.ОтчетОРозничныхПродажах_Key;
    if (!doc.Posted || doc.DeletionMark || doc.ВидОперации !== "Продажа" || !report || report === EMPTY) continue;
    const at = reports.get(report) ?? { report, checks: 0, amount: 0 };
    at.checks++; at.amount += doc.СуммаДокумента; reports.set(report, at);
  }
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`delete from ${name(ORDER_CHECKS_TABLE)} where month = $1`, month),
    prisma.$executeRawUnsafe(`insert into ${name(ORDER_CHECKS_TABLE)} (month, otchet_key, checks, amount)
      select $1, report, checks, amount from jsonb_to_recordset($2::jsonb) as r(report text, checks int, amount numeric)`, month, JSON.stringify([...reports.values()]))
  ]);
}

/** Loads the checkbox and the orders: all months the first time, then the current and the previous one. */
export async function syncOneCExtras(today: string): Promise<void> {
  const source = odataConfig({ ...process.env, IMPORT_SOURCE: "current" });
  await prisma.$executeRawUnsafe(`create schema if not exists "${config.LEGACY_SCHEMA}"`);
  await prisma.$executeRawUnsafe(`create table if not exists ${name(FLAGS_TABLE)} (ref_key text primary key, normativnyy_zapas boolean not null, normativnyy_zapas_karaganda_marksa numeric, loaded_at timestamptz not null default now())`);
  await prisma.$executeRawUnsafe(`create table if not exists ${name(ORDERS_TABLE)} (day date, magazin_key text, agregator boolean, orders int not null, amount numeric not null, loaded_at timestamptz not null default now(), primary key (day, magazin_key, agregator))`);
  await prisma.$executeRawUnsafe(`create table if not exists ${name(ORDER_CHECKS_TABLE)} (month text, otchet_key text, checks int not null, amount numeric not null, loaded_at timestamptz not null default now(), primary key (month, otchet_key))`);
  await syncFlags(source);
  const current = today.slice(0, 7);
  for (const [table, last, sync] of [[ORDERS_TABLE, "to_char(max(day), 'YYYY-MM')", syncOrders], [ORDER_CHECKS_TABLE, "max(month)", syncOrderChecks]] as const) {
    const loaded = (await prisma.$queryRawUnsafe<{ month: string | null }[]>(`select ${last} as month from ${name(table)}`))[0]?.month;
    for (let month = loaded ? addMonths(loaded < current ? loaded : current, -1) : FIRST_MONTH; month <= current; month = addMonths(month, 1)) await sync(source, month);
  }
}

/** Hourly refresh inside the API; off without the 1C connection in the environment. */
export function startOneCExtras(today: () => string): void {
  const { CURRENT_RETAIL_ODATA_URL: url, CURRENT_RETAIL_ODATA_USER: user, CURRENT_RETAIL_ODATA_PASSWORD: password } = process.env;
  if (!config.LEGACY_SCHEMA || !url || !user || !password) return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await syncOneCExtras(today()); }
    catch (error) { console.error(`1C orders and normative flags were not refreshed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`); }
    finally { running = false; }
  };
  void run();
  setInterval(run, EVERY_MS).unref();
}
