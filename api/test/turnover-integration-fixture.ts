import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { Prisma } from "@prisma/client";
import type { TurnoverNorms } from "../src/services/turnover-types.js";
import { verifiedTurnoverPriceSources } from "./turnover-price-source-fixture.js";
import type { ReloadReadinessState } from "../src/services/reload-readiness.js";

export const norms: TurnoverNorms = {
  minDays: 3, staleDays: 30, criticalStaleDays: 60, excessDays: 45,
  stopDays: 60, changePct: 20, targetDays: 30, highStockCost: null, leadTimeDays: null
};

export function localFixtureDatabaseUrl(): string {
  const value = process.env.ANALYTICS_TEST_DATABASE_URL!;
  const url = new URL(value);
  assert.ok(url.protocol === "postgresql:" && url.hostname === "127.0.0.1"
    && url.port !== "" && url.port !== "5432" && url.pathname === "/nalivdata" && url.search === "",
    "Set ANALYTICS_TEST_DATABASE_URL to the isolated loopback nalivdata fixture on a nondefault port");
  return value;
}

type TurnoverModule = typeof import("../src/services/turnover.js");
type Reader = () => Promise<ReloadReadinessState>;

export interface TurnoverFixture {
  t: TestContext;
  tx: Prisma.TransactionClient;
  params: { from: string; to: string; store: string[]; includeIncomplete: boolean };
  report: Awaited<ReturnType<TurnoverModule["getTurnoverReport"]>>;
  item: Awaited<ReturnType<TurnoverModule["getTurnoverReport"]>>["rows"][number];
  turnover: TurnoverModule;
  getTurnoverOptions: TurnoverModule["getTurnoverOptions"];
  turnoverQuerySchema: TurnoverModule["turnoverQuerySchema"];
  priceSourceEvidence: ReturnType<typeof verifiedTurnoverPriceSources>;
  readFixture: Reader;
  getTurnoverReport: (request: Parameters<TurnoverModule["getTurnoverReport"]>[0], read?: Reader) => ReturnType<TurnoverModule["getTurnoverReport"]>;
  getTurnoverPreview: (request: Parameters<TurnoverModule["getTurnoverPreview"]>[0], read?: Reader) => ReturnType<TurnoverModule["getTurnoverPreview"]>;
  getTurnoverRow: (request: Parameters<TurnoverModule["getTurnoverRow"]>[0], read?: Reader) => ReturnType<TurnoverModule["getTurnoverRow"]>;
  recordQueries: <T>(run: () => Promise<T>) => Promise<{ result: T; counts: { movements: number; priceDirectory: number; prices: number } }>;
}

export async function withTurnoverFixture(
  t: TestContext,
  body: (fixture: TurnoverFixture) => Promise<void>
): Promise<void> {
  process.env.DATABASE_URL = localFixtureDatabaseUrl();
  process.env.PGSCHEMA = "pg_temp";
  process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
  process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
  process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
  process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
  process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
  // These tests replace the report transaction with a passthrough: no extra snapshot connections.
  process.env.TURNOVER_PARALLEL_BATCHES ??= "1";
  // These imports must follow isolated database configuration: the singleton
  // client captures DATABASE_URL on first module evaluation.
  const { prisma } = await import("../src/prisma.js");
  const { config } = await import("../src/config.js");
  const turnover = await import("../src/services/turnover.js");
  const { getTurnoverOptions, turnoverQuerySchema } = turnover;
  const priceSourceEvidence = verifiedTurnoverPriceSources("2000-01-01", "2100-01-01");
  const readFixture = async (): Promise<ReloadReadinessState> => ({
    status: "needs_preparation", from: null, toExclusive: null, totalJobs: 0, completedJobs: 0,
    databaseBytes: 1, pauseAtBytes: 12_000_000_000, binding: "fixture:turnover",
    sources: [], coverageSources: [], returnPriceIntervals: [], priceSourceEvidence
  });
  // Price certification is independent of the warehouse/retail coverage supplied by individual cases.
  type Reader = typeof readFixture;
  const withPriceEvidence = (reader: Reader): Reader => async () => {
    const state = await reader();
    return { ...state, priceSourceEvidence: state.priceSourceEvidence ?? priceSourceEvidence };
  };
  const getTurnoverReport = (request: Parameters<typeof turnover.getTurnoverReport>[0], read = readFixture) =>
    turnover.getTurnoverReport(request, withPriceEvidence(read));
  const getTurnoverPreview = (request: Parameters<typeof turnover.getTurnoverPreview>[0], read = readFixture) =>
    turnover.getTurnoverPreview(request, withPriceEvidence(read));
  const getTurnoverRow = (request: Parameters<typeof turnover.getTurnoverRow>[0], read = readFixture) =>
    turnover.getTurnoverRow(request, withPriceEvidence(read));
  const originalQuery = prisma.$queryRaw;
  const originalTransaction = prisma.$transaction;
  const originalUnsafeQuery = prisma.$queryRawUnsafe;
  const originalSchema = config.PGSCHEMA;
  config.PGSCHEMA = "pg_temp";
  try {
    await prisma.$transaction(async (tx) => {
      const [target] = await tx.$queryRaw<Array<{ name: string }>>`select current_database() as name`;
      assert.equal(target.name, "nalivdata", "Temporary turnover fixtures are authorized only in nalivdata");
      const definitions = [
        "catalog_magaziny (ref_key text, description text, deletion_mark boolean default false, vid_tsen_zakupa_key text)",
        "catalog_vidy_tsen (ref_key text, description text, deletion_mark boolean default false, is_folder boolean default false)",
        "catalog_sklady (ref_key text, description text, magazin_key text, deletion_mark boolean default false)",
        "catalog_marki (ref_key text, description text)",
        "catalog_tovarnye_gruppy (ref_key text, description text, parent_key text)",
        "catalog_bazovye_edinitsy_izmereniya (ref_key text, description text, naimenovanie_polnoe text)",
        "catalog_nomenklatura (ref_key text, description text, parent_key text, is_folder boolean, artikul text, code text, tovarnaya_gruppa_key text, marka_key text, edinitsa_izmereniya_key text)",
        "accumulation_register_tovary_na_skladah_balance (balance_period timestamp, sklad_key text, nomenklatura_key text, harakteristika_key text, kolichestvo_balance numeric)",
        "document_otchet_o_roznichnyh_prodazhah (ref_key text, date timestamp, magazin_key text, deletion_mark boolean, posted boolean)",
        "document_otchet_o_roznichnyh_prodazhah_tovary (\"_parent_ref_key\" text, nomenklatura_key text, harakteristika_key text, sklad_key text, kolichestvo numeric, summa numeric)",
        "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary (\"_parent_ref_key\" text, nomenklatura_key text, harakteristika_key text, sklad_key text, kolichestvo numeric, summa numeric)",
        "information_register_sebestoimost_nomenklatury_record_type (period timestamp, active boolean, magazin_key text, nomenklatura_key text, harakteristika_key text, tsena numeric, line_number bigint, recorder text)",
        "document_ustanovka_sebestoimosti (ref_key text, date timestamp, magazin_key text, deletion_mark boolean, posted boolean)",
        "document_ustanovka_sebestoimosti_tovary (\"_parent_ref_key\" text, \"_parent_line_index\" bigint, nomenklatura_key text, harakteristika_key text, tsena numeric, ref_key text, line_number bigint)",
        "document_ustanovka_tsen_nomenklatury (ref_key text, date timestamp, deletion_mark boolean, posted boolean, valyuta text)",
        "document_ustanovka_tsen_nomenklatury_tovary (\"_parent_ref_key\" text, \"_parent_line_index\" bigint, nomenklatura_key text, harakteristika_key text, vid_tseny_key text, upakovka_key text, tsena numeric, ref_key text, line_number bigint, valyuta text)",
        "document_pereschet_tovarov (ref_key text, date timestamp, magazin_key text, deletion_mark boolean, posted boolean)",
        "document_pereschet_tovarov_tovary (\"_parent_ref_key\" text, \"_parent_line_index\" bigint, nomenklatura_key text, harakteristika_key text, upakovka_key text, tsena numeric, kolichestvo numeric, kolichestvo_fakt numeric, summa numeric, summa_fakt numeric, ref_key text, line_number bigint)",
        "document_oprihodovanie_tovarov (ref_key text, date timestamp, magazin_key text, deletion_mark boolean, posted boolean)",
        "document_oprihodovanie_tovarov_tovary (\"_parent_ref_key\" text, nomenklatura_key text, harakteristika_key text, kolichestvo numeric, tsena numeric, ref_key text)",
        "document_zakaz_postavschiku (ref_key text, date timestamp, magazin_key text, sklad_key text, deletion_mark boolean, posted boolean, zakryt boolean, data_postupleniya timestamp)",
        "document_zakaz_postavschiku_tovary (\"_parent_ref_key\" text, nomenklatura_key text, kolichestvo numeric)",
        "document_postuplenie_tovarov (ref_key text, date timestamp, deletion_mark boolean, posted boolean, zakaz_postavschiku_key text, magazin_key text, sklad_key text)",
        "document_postuplenie_tovarov_tovary (\"_parent_ref_key\" text, nomenklatura_key text, kolichestvo numeric, summa numeric)",
        "document_chek_kkm (ref_key text, date timestamp, deletion_mark boolean, posted boolean, magazin_key text, otchet_o_roznichnyh_prodazhah_key text)",
        "document_chek_kkm_tovary (\"_parent_ref_key\" text, nomenklatura_key text, shtrihkod text)"
      ];
      for (const definition of definitions) await tx.$executeRawUnsafe(`create temp table ${definition} on commit drop`);
      await tx.$executeRawUnsafe("insert into catalog_magaziny values ('s1','One'), ('s2','Two')");
      await tx.$executeRawUnsafe("insert into catalog_sklady values ('w1','Warehouse One','s1'), ('w2','Warehouse Two','s2')");
      await tx.$executeRawUnsafe("insert into catalog_bazovye_edinitsy_izmereniya values ('u1','шт','Штука'), ('u2','шт','Штука'), ('u3','л','Литр')");
      await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values
        ('folder','Group',null,true,null,null,null,null,null),
        ('i1','Item One','folder',false,'A1','001',null,null,'u1'),
        ('i2','Missing Cost','folder',false,null,'002',null,null,'u2'),
        ('i3','Litres','folder',false,null,'003',null,null,'u3'),
        ('i4','Historic Assortment','folder',false,null,'004',null,null,'u1'),
        ('i5','Historic Returns Only','folder',false,null,'005',null,null,'u1')`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah
        select 'rr-' || s || '-' || day::date, day, s, false, true
        from generate_series('2026-06-01'::timestamp,'2026-08-03'::timestamp,interval '1 day') day
        cross join (values ('s1'),('s2')) stores(s)`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
        ('rr-s1-2026-08-01','i1','','w1',2,200),
        ('rr-s1-2026-08-02','i1','','w1',4,400),
        ('rr-s2-2026-06-01','i1','','w2',1,100)`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
        ('rr-s1-2026-08-02','i1','','w1',1,100),
        ('rr-s1-2026-08-03','i1','','w1',-2,-200),
        ('rr-s1-2026-06-03','i5','','w1',1,100)`);
      await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
        ('2026-08-01','w1','i1','',10), ('2026-08-02','w1','i1','',12),
        ('2026-08-03','w1','i1','',8), ('2026-08-04','w1','i1','',16),
        ('2026-08-04','w1','i2','',5), ('2026-08-04','w1','i3','',7),
        ('2026-08-04','w2','i1','',20), ('2026-06-03','w1','i4','',1)`);
      await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
        ('2026-07-01',true,'s1','i1','',10,1),
        ('2026-08-02 12:00',true,'s1','i1','',20,2),
        ('2026-08-05',true,'s1','i1','',900,3)`);
      await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti values
        ('cost-other','2026-07-01','s2',false,true)`);
      await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti_tovary values
        ('cost-other',1,'i2','',999)`);
      await tx.$executeRawUnsafe(`insert into document_zakaz_postavschiku values
        ('o1','2026-08-01','s1','w1',false,true,false,'2026-08-06'),
        ('future','2026-08-05','s1','w1',false,true,false,'2026-08-06'),
        ('closed','2026-08-01','s1','w1',false,true,true,'2026-08-06')`);
      await tx.$executeRawUnsafe(`insert into document_zakaz_postavschiku_tovary values
        ('o1','i1',10), ('future','i1',100), ('closed','i1',100)`);
      await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov (ref_key,date,deletion_mark,posted,zakaz_postavschiku_key) values
        ('r1','2026-08-02',false,true,'o1'), ('future-receipt','2026-08-05',false,true,'o1')`);
      await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov_tovary values
        ('r1','i1',3), ('future-receipt','i1',7)`);
      await tx.$executeRawUnsafe("insert into document_chek_kkm values ('c1','2026-08-01',false,true,'s1','rr-s1-2026-08-01')");
      await tx.$executeRawUnsafe("insert into document_chek_kkm_tovary values ('c1','i1','460123')");
      let queryCounts: { movements: number; priceDirectory: number; prices: number } | undefined;
      const rawSource = tx.$queryRaw.bind(tx);
      function querySource<T>(query: Parameters<typeof tx.$queryRaw>[0], ...values: unknown[]) {
        if (queryCounts) {
          const sql = "sql" in query ? query.sql : query.join(" ");
          if (sql.includes("'stock', coalesce")) queryCounts.movements++;
          if (sql.includes('"catalog_vidy_tsen"')) queryCounts.priceDirectory++;
          if (["information_register_sebestoimost_nomenklatury_record_type", "document_ustanovka_sebestoimosti",
            "document_ustanovka_tsen_nomenklatury", "document_pereschet_tovarov"].some(table => sql.includes(`"${table}"`))) {
            queryCounts.prices++;
          }
        }
        return rawSource<T>(query, ...values);
      }
      async function recordQueries<T>(run: () => Promise<T>) {
        const counts = { movements: 0, priceDirectory: 0, prices: 0 };
        queryCounts = counts;
        try {
          return { result: await run(), counts };
        } finally {
          queryCounts = undefined;
        }
      }
      prisma.$queryRaw = querySource;
      prisma.$queryRawUnsafe = tx.$queryRawUnsafe.bind(tx) as typeof prisma.$queryRawUnsafe;
      // The fixture already owns the snapshot and the session-local tables.
      const sourceDb = { ...tx, $queryRaw: querySource };
      prisma.$transaction = (async (run: (client: typeof tx) => Promise<unknown>) => run(sourceDb)) as typeof originalTransaction;
      const params = { from: "2026-08-01", to: "2026-08-04", store: ["s1"], includeIncomplete: true };
      const report = await getTurnoverReport(params);
      const item = report.rows.find((row) => row.sku === "i1")!;
      await body({ t, tx, params, report, item, turnover, getTurnoverOptions, turnoverQuerySchema, priceSourceEvidence, readFixture,
        getTurnoverReport, getTurnoverPreview, getTurnoverRow, recordQueries });
    }, { timeout: 60_000 });
  } finally {
    prisma.$queryRaw = originalQuery;
    prisma.$transaction = originalTransaction;
    prisma.$queryRawUnsafe = originalUnsafeQuery;
    config.PGSCHEMA = originalSchema;
    await prisma.$disconnect();
  }
}
