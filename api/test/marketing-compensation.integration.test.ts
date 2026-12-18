import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";
import { compensationReadiness } from "./marketing-compensation-fixture.js";
import type * as CompensationEngine from "../src/services/marketing-compensation.js";
import { decodeReceiptPrices } from "../src/services/marketing-compensation-purchase-price.js";
import { writeMarketingCompensationWorkbook } from "../src/services/marketing-compensation-workbook.js";

// Real PostgreSQL TEMP fixtures only: source records are never changed.
async function withCompensationSources(run: (
  tx: Prisma.TransactionClient, engine: typeof CompensationEngine, client: Pick<Prisma.TransactionClient, "$queryRaw">
) => Promise<void>) {
  process.env.DATABASE_URL = process.env.ANALYTICS_TEST_DATABASE_URL;
  process.env.PGSCHEMA = "pg_temp";
  process.env.REPORT_CACHE_TTL_SECONDS = "0";
  process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
  process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
  process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
  process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
  process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
  // Exercise configuration's module-loading boundary after selecting the connection-local TEMP schema.
  const { prisma } = await import("../src/prisma.js");
  const { config } = await import("../src/config.js");
  const engine = await import("../src/services/marketing-compensation.js");
  config.PGSCHEMA = "pg_temp";
  const original = prisma.$queryRaw;
  try {
    await prisma.$transaction(async tx => {
      for (const definition of [
        "document_marketingovaya_aktsiya (ref_key text, number text, naimenovanie_aktsii text, data_nachala_deystviya timestamp, data_okonchaniya_deystviya timestamp, dlya_vseh_magazinov boolean, posted boolean, deletion_mark boolean)",
        "document_marketingovaya_aktsiya_skidki_natsenki (_parent_ref_key text, ref_key text, skidka_natsenka_key text, magazin_key text, data_nachala timestamp, data_okonchaniya timestamp)",
        "document_marketingovaya_aktsiya_magaziny (_parent_ref_key text, ref_key text, magazin_key text)",
        "catalog_skidki_natsenki (ref_key text, description text, sposob_predostavleniya text, znachenie_skidki_natsenki numeric, segment_nomenklatury_predostavleniya_key text, deletion_mark boolean)",
        "catalog_segmenty_nomenklatury (ref_key text, description text, deletion_mark boolean)",
        "information_register_nomenklatura_segmenta (segment_key text, nomenklatura_key text, harakteristika_key text)",
        "catalog_magaziny (ref_key text, description text, deletion_mark boolean)",
        "catalog_nomenklatura (ref_key text, description text, naimenovanie_polnoe text, shtrihkod text, deletion_mark boolean)",
        "document_otchet_o_roznichnyh_prodazhah (ref_key text, date timestamp, magazin_key text, posted boolean, deletion_mark boolean)",
        "document_otchet_o_roznichnyh_prodazhah_tovary (_parent_ref_key text, ref_key text, nomenklatura_key text, harakteristika_key text, kolichestvo numeric, tsena numeric, summa numeric)",
        "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary (_parent_ref_key text, ref_key text, nomenklatura_key text, harakteristika_key text, kolichestvo numeric, tsena numeric, summa numeric)"
      ]) await tx.$executeRawUnsafe(`create temp table ${definition} on commit drop`);
      await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya values
        ('a','26','Акция 26%','2026-09-02','2026-09-30',false,true,false),
        ('b','2','Вторая активность','2026-09-02','2026-09-30',false,true,false),
        ('outside','4','Другой период','2026-10-01','2026-10-31',false,true,false)`);
      await tx.$executeRawUnsafe(`insert into catalog_magaziny values ('s1','Один',false),('s2','Два',false)`);
      await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values ('i','Краткое','Полное имя','001234',false)`);
      await tx.$executeRawUnsafe(`insert into catalog_segmenty_nomenklatury values ('seg','Состав',false)`);
      await tx.$executeRawUnsafe(`insert into information_register_nomenklatura_segmenta values ('seg','i',null),('seg','i',null)`);
      await tx.$executeRawUnsafe(`insert into catalog_skidki_natsenki values ('d','10% в строке','Подарок',99,'seg',false)`);
      await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_skidki_natsenki values
        ('','a','d',null,'2026-09-02','2026-09-30'),('','a','d',null,'2026-09-02','2026-09-30'),
        ('b',null,'d','s1','2026-09-02','2026-09-30')`);
      await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_magaziny values
        (null,'a','s1'),('00000000-0000-0000-0000-000000000000','a','s2')`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
        ('before','2026-09-01','s1',true,false),('r','2026-09-30 23:59:59','s1',true,false),
        ('other','2026-09-10','s2',true,false),('end','2026-10-01','s1',true,false),('deleted','2026-09-20','s1',true,true)`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
        ('before',null,'i',null,1000,1,1000),('r',null,'i',null,2,1000,1800),('other',null,'i',null,3,500,1500),
        ('end',null,'i',null,1000,1,1000),('deleted',null,'i',null,1000,1,1000),('r',null,'i','other',1000,1,1000)`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values ('r',null,'i',null,1,800)`);
      prisma.$queryRaw = tx.$queryRaw.bind(tx) as typeof prisma.$queryRaw;
      await run(tx, engine, prisma);
    }, { timeout: 60000 });
  } finally { prisma.$queryRaw = original; await prisma.$disconnect(); }
}

function observeValuationBatches(prisma: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const original = prisma.$queryRaw;
  const batches: number[] = [];
  prisma.$queryRaw = ((...args: Parameters<typeof original>) => {
    for (const value of args.slice(1)) {
      if (typeof value !== "string" || !value.startsWith('[{"id":')) continue;
      const rows = JSON.parse(value);
      if (rows[0]?.itemKey) batches.push(rows.length);
    }
    return original.apply(prisma, args);
  }) as typeof original;
  return { batches, restore: () => { prisma.$queryRaw = original; } };
}

test("retail-rule compensation uses rule prefixes and exact movement prices with certified returns", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport, getMarketingCompensationActivities }) => {
      const september = [{ from: "2026-09-01", to: "2026-10-01" }];
      const certified = async () => compensationReadiness(september, september);
      const unverified = async () => compensationReadiness(september);
      const params = { from: new Date("2026-09-01"), to: new Date("2026-10-01"), calculationMode: "retail-rule" as const };
      const selected = { ...params, activityKey: "b", includeIncomplete: true };
      const read = () => getMarketingCompensationReport(selected, certified);
      assert.deepEqual((await getMarketingCompensationActivities(params)).activities.map(a => a.key).sort(), ["a", "b"]);
      const result = await getMarketingCompensationReport(params, certified);
      assert.equal(result.calculationMode, "retail-rule");
      const s1 = result.activities.find(a => a.key === "a")!.branches.find(b => b.key === "s1")!;
      assert.deepEqual(s1.rows.map(r => [r.price, r.quantity, r.unitCompensation, r.compensation]), [[800, -1, 80, -80], [1000, 2, 100, 200]]);
      assert.equal(s1.hasSales, true);
      assert.equal(s1.hasReturns, true);
      assert.equal(s1.rows[0].name, "Полное имя");
      assert.equal(s1.rows[0].barcode, "001234");
      assert.equal(s1.totals.compensation, 120);
      assert.equal(result.totals.compensation, 390);
      for (const [description, rate] of [[" 18,57% в строке", 18.57], ["10,5% правило", 10.5], ["10.5%", 10.5], ["0%", 0], ["100%", 100]] as const) {
        await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description=$1", description);
        assert.equal((await read()).activities[0].branches[0].rows[0].discountPct, rate);
      }
      for (const description of ["процент 10%", "-5%", "+5%", "101%", "100.01%", "26", "NaN%", "Infinity%", null]) {
        await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description=$1", description);
        const unknown = await read();
        assert.equal(unknown.totals.compensation, null);
        assert.ok(unknown.activities[0].branches[0].rows.every(r => r.discountPct === null && r.issues.some(i => i.code === "missing_percentage")));
      }
      await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description='10% правило'");
      const notCertified = await getMarketingCompensationReport(selected, unverified);
      assert.equal(notCertified.totals.compensation, null);
      assert.equal(notCertified.totals.knownCompensation, 200);
      assert.ok(notCertified.activities[0].branches[0].rows.some(r => r.issues.some(i => i.code === "return_price_unverified")));
      const defaultNotCertified = await getMarketingCompensationReport({ ...selected, includeIncomplete: false }, unverified);
      assert.equal(defaultNotCertified.excludedIncompleteRows, 1);
      assert.deepEqual(defaultNotCertified.activities[0].branches[0].rows.map(row => row.price), [1000]);
      // Negative and positive source return quantities both mean a return.
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set kolichestvo=-1");
      assert.equal((await read()).totals.compensation, 120);
      // Same-price full return still belongs to the sales block, not return-only.
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set kolichestvo=2,tsena=1000");
      const netZero = (await read()).activities[0].branches[0];
      assert.deepEqual(netZero.rows.map(r => [r.quantity, r.compensation]), [[0, 0]]);
      assert.equal(netZero.hasSales, true);
      assert.equal(netZero.hasReturns, true);
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_tovary set kolichestvo=0 where _parent_ref_key='r' and harakteristika_key is null");
      const onlyReturn = (await read()).activities[0].branches[0];
      assert.equal(onlyReturn.hasSales, false);
      assert.equal(onlyReturn.hasReturns, true);
      assert.equal(onlyReturn.totals.compensation, -200);
      // Negative sale-table movements are adjustments with their original sign.
      await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_tovary set kolichestvo=-0.15,tsena=1 where _parent_ref_key='r' and harakteristika_key is null");
      const fractional = (await read()).activities[0].branches[0];
      assert.equal(fractional.hasReturns, true);
      assert.equal(fractional.hasSales, false);
      assert.equal(fractional.rows[0].compensation, -0.02);
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_tovary set kolichestvo=2,tsena=0 where _parent_ref_key='r' and harakteristika_key is null");
      assert.equal((await read()).totals.compensation, 0);
      for (const price of [null, -1, "NaN", "Infinity"]) {
        await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_tovary set tsena=$1::numeric where _parent_ref_key='r' and harakteristika_key is null", price);
        const missing = (await read()).activities[0].branches[0].rows[0];
        assert.equal(missing.price, null);
        assert.equal(missing.compensation, null);
        assert.ok(missing.issues.some(i => i.code === "missing_price"));
      }
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_tovary set tsena=1000,kolichestvo=null where _parent_ref_key='r' and harakteristika_key is null");
      assert.equal((await read()).totals.compensation, null);
      await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_tovary set kolichestvo=2 where _parent_ref_key='r' and harakteristika_key is null");
      await tx.$executeRawUnsafe("update catalog_nomenklatura set shtrihkod=null");
      const noBarcode = await read();
      assert.equal(noBarcode.totals.compensation, 200);
      assert.deepEqual(noBarcode.activities[0].branches[0].rows[0].issues, []);
      assert.equal(noBarcode.activities[0].branches[0].rows[0].barcode, null);
      await tx.$executeRawUnsafe("delete from catalog_nomenklatura");
      const noCard = await getMarketingCompensationReport({ ...selected, includeIncomplete: false }, certified);
      assert.deepEqual(noCard.activities[0].branches[0].rows.map(r => [r.itemKey, r.name, r.barcode, r.compensation, r.issues]),
        [["i", "i", null, 200, []]]);
      await tx.$executeRawUnsafe("drop table catalog_nomenklatura");
      const noCatalog = await getMarketingCompensationReport({ ...selected, includeIncomplete: false }, certified);
      assert.deepEqual(noCatalog.activities[0].branches[0].rows, noCard.activities[0].branches[0].rows);
      assert.equal(noCatalog.totals.compensation, 200);
      await tx.$executeRawUnsafe("delete from catalog_magaziny where ref_key='s1'");
      const noBranchCard = await getMarketingCompensationReport({ ...selected, includeIncomplete: false }, certified);
      assert.equal(noBranchCard.totals.compensation, 200);
      assert.deepEqual(noBranchCard.activities[0].branches.map(b => [b.key, b.totals.compensation, b.issues]), [["s1", 200, []]]);
      await tx.$executeRawUnsafe("insert into catalog_magaziny values ('s1','Один',false)");
      // A later price must become another row, not overwrite the first group.
      await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah_tovary values ('r',null,'i',null,1,800,720)");
      assert.deepEqual((await read()).activities[0].branches[0].rows.map(r => r.compensation), [80, 200]);
      await tx.$executeRawUnsafe("insert into catalog_skidki_natsenki values ('conflict','20%','Процент',10,'seg',false)");
      await tx.$executeRawUnsafe("insert into document_marketingovaya_aktsiya_skidki_natsenki values ('b',null,'conflict','s1','2026-09-02','2026-09-30')");
      const conflict = await read();
      assert.equal(conflict.totals.compensation, null);
      assert.equal(conflict.activities[0].branches[0].rows[0].quantity, 1);
      assert.ok(conflict.activities[0].branches[0].rows[0].issues.some(i => i.code === "conflicting_percentage"));
      await tx.$executeRawUnsafe("delete from document_marketingovaya_aktsiya_skidki_natsenki where skidka_natsenka_key='conflict'");
      // No matching movements is known zero even with a malformed prefix.
      await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description='нет процента' where ref_key='d'");
      await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_tovary where _parent_ref_key='r' and harakteristika_key is null");
      const absent = await read();
      assert.equal(absent.totals.compensation, 0);
      assert.equal(absent.activities[0].branches[0].rows.length, 0);
      assert.ok(absent.activities[0].issues.some(i => i.code === "missing_percentage"));
      // Before deployment DDL, missing return column is safe and unknown.
      await tx.$executeRawUnsafe("alter table document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary drop column tsena");
      await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values ('r',null,'i',null,1)");
      assert.equal((await getMarketingCompensationReport(selected, unverified)).totals.compensation, null);
      // Unknown store of a relevant SKU blocks even an otherwise empty scope.
      await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah values ('unknown','2026-09-15',null,true,false)");
      // Unassigned scope is independent of branch, movement quantity and the assigned-store price join.
      await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah_tovary values ('unknown',null,'i','other',0,1000,0)");
      assert.ok(!(await read()).issues.some(i => i.code === "missing_branch"));
      await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah_tovary values ('unknown',null,'i','00000000-0000-0000-0000-000000000000',0,1000,0)");
      const unknownStore = await read();
      assert.equal(unknownStore.totals.compensation, null);
      assert.ok(unknownStore.issues.some(i => i.code === "missing_branch"));
      assert.equal(unknownStore.activities[0].issues.filter(i => i.code === "missing_branch").length, 1);
      await tx.$executeRawUnsafe("drop table information_register_nomenklatura_segmenta");
      const unsynced = await read();
      assert.equal(unsynced.totals.compensation, null);
      assert.ok(unsynced.issues.some(i => i.code === "missing_source"));
  });
});

test("compensation uses retained membership when its optional refresh is unavailable", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    const period = [{ from: "2026-09-01", to: "2026-10-01" }];
    const retail = compensationReadiness(period, period);
    const membership = "information_register_nomenklatura_segmenta";
    const rules = "document_marketingovaya_aktsiya_skidki_natsenki";
    const readiness = async () => ({
      ...retail,
      coverageSources: [...retail.coverageSources, {
        source: { key: membership, entity: "InformationRegister_НоменклатураСегмента",
          kind: "membership" as const, required: false, tables: [membership] },
        intervals: []
      }],
      sources: [{ table: membership, status: "unavailable" as const, verifiedThrough: null }]
    });
    const params = { from: new Date(period[0].from), to: new Date(period[0].to), activityKey: "b", calculationMode: "retail-rule" as const };

    const report = await getMarketingCompensationReport(params, readiness);
    assert.deepEqual(report.totals, { compensation: 120, knownCompensation: 120, incompleteRows: 0 });
    assert.deepEqual(report.activities[0].branches[0].rows.map(r => [r.price, r.quantity, r.compensation]),
      [[800, -1, -80], [1000, 2, 200]]);

    await tx.$executeRawUnsafe("insert into catalog_segmenty_nomenklatury values ('unloaded','Без состава',false)");
    await tx.$executeRawUnsafe("insert into catalog_skidki_natsenki values ('unloaded','10% правило',null,null,'unloaded',false)");
    await tx.$executeRawUnsafe("insert into document_marketingovaya_aktsiya_skidki_natsenki values ('b',null,'unloaded','s1',null,null)");
    const incomplete = await getMarketingCompensationReport(params, readiness);
    assert.deepEqual(incomplete.totals, { compensation: null, knownCompensation: 120, incompleteRows: 0 });
    assert.ok(incomplete.activities[0].issues.some(i => i.code === "empty_segment"));

    const pending = await getMarketingCompensationReport(params, async () => {
      const current = await readiness();
      return { ...current, sources: [...current.sources, { table: rules, status: "partial", verifiedThrough: null }] };
    });
    assert.equal(pending.totals.compensation, null);
    assert.ok(pending.issues.some(i => i.code === "missing_source" && i.message.includes(rules)));

    await tx.$executeRawUnsafe(`drop table ${membership}`);
    const missing = await getMarketingCompensationReport(params, readiness);
    assert.equal(missing.totals.compensation, null);
    assert.ok(missing.issues.some(i => i.code === "missing_source" && i.message.includes(membership)));
  });
});

test("compensation calculates only the first contiguous certified overlap despite later replicated movements", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
      ('covered','2026-09-10','s1',true,false),('gap','2026-09-11','s1',true,false)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
      ('covered',null,'i',null,2,100,200),('gap',null,'i',null,9,100,900)`);
    const retail = [{ from: "2026-09-10", to: "2026-09-11" }, { from: "2026-09-12", to: "2026-10-01" }];
    // Return-price evidence across the whole month must not certify missing retail movements.
    const readiness = async () => compensationReadiness(retail, [{ from: "2026-09-01", to: "2026-10-01" }], "reloading");
    const report = await getMarketingCompensationReport({
      from: new Date("2026-08-31"), to: new Date("2026-10-02"), activityKey: "b", calculationMode: "retail-rule"
    }, readiness);
    assert.deepEqual(report.coverage, {
      status: "partial", requestedFrom: "2026-08-31", requestedToExclusive: "2026-10-02", from: "2026-09-10", toExclusive: "2026-09-11"
    });
    assert.deepEqual([report.from, report.to, report.totals.compensation], ["2026-09-10", "2026-09-11", 20]);
    const branch = report.activities[0].branches[0];
    assert.deepEqual(branch.rows.map(row => [row.from, row.to, row.compensation]), [["2026-09-10", "2026-09-11", 20]]);
    assert.equal(branch.hasReturns, false);
  });
});

test("a promotion ending mid-period includes its last day and ignores out-of-scope rules", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set data_okonchaniya_deystviya='2026-09-15' where ref_key='b'");
    await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_skidki_natsenki values
      ('b',null,'old-rule','s1','2026-09-02','2026-09-07'),
      ('b',null,'late-rule','s1','2026-09-16','2026-09-30')`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
      ('last','2026-09-15 23:59:59','s1',true,false),('late','2026-09-16','s1',true,false)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
      ('last',null,'i',null,2,100,200),('late',null,'i',null,9,100,900)`);
    const retail = [{ from: "2026-09-08", to: "2026-10-01" }];
    const report = await getMarketingCompensationReport({
      from: new Date("2026-09-01"), to: new Date("2026-10-01"), activityKey: "b", calculationMode: "retail-rule"
    }, async () => compensationReadiness(retail, retail));
    assert.deepEqual(report.totals, { compensation: 20, knownCompensation: 20, incompleteRows: 0 });
    const [activity] = report.activities;
    assert.deepEqual([activity.from, activity.to, activity.issues], ["2026-09-08", "2026-09-16", []]);
    assert.deepEqual(activity.branches[0].rows.map(r => [r.quantity, r.compensation]), [[2, 20]]);
  });
});

test("sales-only promotions with a plus and no percent stay visible without blocking financial subtotals", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    await tx.$executeRawUnsafe("insert into catalog_skidki_natsenki values ('gift','Подарок','Подарок',null,'seg',false)");
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya_skidki_natsenki set skidka_natsenka_key='gift' where _parent_ref_key='b'");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set summa=700");
    const period = [{ from: "2026-09-01", to: "2026-10-01" }];
    const params = { from: new Date(period[0].from), to: new Date(period[0].to), calculationMode: "retail-rule" as const };
    const read = (overrides: { activityKey?: string; includeIncomplete?: boolean } = {}) =>
      getMarketingCompensationReport({ ...params, ...overrides }, async () => compensationReadiness(period, period), new Map());
    for (const title of ["Акция +1", "+2", "Пиво + 3", "3+1 (Астана)", "4 + 1"]) {
      await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii=$1 where ref_key='b'", title);
      const report = await read();
      const bonus = report.activities.find(a => a.key === "b")!;
      assert.equal(bonus?.salesOnly, true);
      assert.deepEqual(bonus.issues, []);
      assert.deepEqual(bonus.branches[0].rows.map(r => [r.sales, r.quantity, r.compensation, r.issues]),
        [[{ sold: 2, returned: 1, netAmount: 1100 }, 1, null, []]]);
      assert.deepEqual(report.totals, { compensation: 270, knownCompensation: 270, incompleteRows: 0 });
    }
    const included = await read({ includeIncomplete: true });
    assert.equal(included.activities.find(a => a.key === "b")!.branches[0].rows[0].sales?.netAmount, 1100);
    assert.deepEqual(included.totals, { compensation: 270, knownCompensation: 270, incompleteRows: 0 });
    const purchase = await getMarketingCompensationReport({ ...params, calculationMode: "purchase-title", activityKey: "b" },
      async () => compensationReadiness(period), new Map());
    assert.equal(purchase.activities[0].salesOnly, true);
    assert.equal(purchase.excludedIncompleteRows, 0);
    assert.equal(purchase.activities[0].branches[0].rows[0].sales?.netAmount, 1100);
    const stream = new PassThrough();
    const [, bytes] = await Promise.all([writeMarketingCompensationWorkbook(purchase, stream), buffer(stream)]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const summary = workbook.getWorksheet("Компенсации")!;
    const salesRows: ExcelJS.CellValue[][] = [];
    workbook.getWorksheet("Продажи без процента")!.eachRow(row => {
      if (row.getCell(2).text === "Полное имя") salesRows.push([1, 3, 4, 5, 6].map(i => row.getCell(i).value));
    });
    assert.deepEqual(salesRows, [["001234", 2, 1, 1, 1100]]);
    const bonusBlocks: ExcelJS.CellValue[][] = [];
    summary.eachRow(row => {
      if (row.getCell(2).text === "4 + 1") bonusBlocks.push([row.getCell(4).value, row.getCell(5).value]);
    });
    assert.deepEqual(bonusBlocks, [["Продажи без процента", null]]);
    assert.equal(workbook.getWorksheet("Корректировки"), undefined);
    workbook.getWorksheet("Детализация")!.eachRow(row => {
      assert.notEqual(row.getCell(2).text, "Полное имя");
      assert.doesNotMatch(row.getCell(1).text, /продаж и возвратов не было/);
    });

    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set summa=null");
    const unknown = (await read({ activityKey: "b" })).activities[0].branches[0].rows[0];
    assert.equal(unknown.sales?.netAmount, null);
    assert.equal(unknown.quantity, 1);
    assert.ok(unknown.issues.some(i => i.code === "missing_sales_amount"));

    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='4+1 и 10％' where ref_key='b'");
    const percentTitle = (await read({ activityKey: "b", includeIncomplete: true })).activities[0];
    assert.notEqual(percentTitle.salesOnly, true);
    assert.ok(percentTitle.branches[0].rows.every(r => !r.sales));
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='4+1' where ref_key='b'");
    await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description='10% скидка' where ref_key='gift'");
    const percentRule = (await read({ activityKey: "b" })).activities[0];
    assert.notEqual(percentRule.salesOnly, true);
    assert.equal(percentRule.totals.compensation, 120);
  });
});

test("bonus-only rules classify a promotion whose title does not say how it works", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    await tx.$executeRawUnsafe(`insert into catalog_skidki_natsenki values
      ('gift1','Подарок (пиво 1+1)','Подарок',null,'seg',false),
      ('gift2','Пиво 4 + 1','Подарок',null,'seg',false)`);
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya_skidki_natsenki set skidka_natsenka_key='gift1' where _parent_ref_key='b'");
    await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_skidki_natsenki values
      ('b',null,'gift2','s1','2026-09-02','2026-09-30'),
      ('b',null,'d','s1','2026-10-01','2026-10-02')`);
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set summa=700");
    const period = [{ from: "2026-09-01", to: "2026-10-01" }];
    const read = (calculationMode: "purchase-title" | "retail-rule", includeIncomplete = false) =>
      getMarketingCompensationReport({ from: new Date(period[0].from), to: new Date(period[0].to),
        activityKey: "b", calculationMode, includeIncomplete }, async () => compensationReadiness(period, period), new Map());
    for (const mode of ["purchase-title", "retail-rule"] as const) {
      const report = await read(mode);
      const activity = report.activities[0];
      assert.equal(activity?.salesOnly, true);
      assert.deepEqual(activity.branches[0].rows.map(r => [r.quantity, r.sales, r.compensation]),
        [[1, { sold: 2, returned: 1, netAmount: 1100 }, null]]);
      assert.equal(report.totals.incompleteRows, 0);
    }
    for (const otherRule of ["10％ на товар", "Подарок", null]) {
      await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description=$1 where ref_key='gift2'", otherRule);
      const report = await read("purchase-title", true);
      assert.notEqual(report.activities[0].salesOnly, true);
      assert.ok(report.totals.incompleteRows > 0);
    }
  });
});

test("only the confirmed non-compensation programs stay out of the activity selector and calculation", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationActivities, getMarketingCompensationReport }) => {
    const period = [{ from: "2026-09-01", to: "2026-10-01" }];
    const params = { from: new Date(period[0].from), to: new Date(period[0].to), calculationMode: "retail-rule" as const, includeIncomplete: true };
    const readiness = async () => compensationReadiness(period, period);
    for (const title of ["Накопительная система Бонусные Баллы", "Оптовые цены Темиртау Мира 104", " Бонусные баллы "]) {
      await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii=$1 where ref_key='b'", title);
      assert.deepEqual((await getMarketingCompensationActivities(params)).activities.map(a => a.key), ["a"]);
      const report = await getMarketingCompensationReport(params, readiness);
      assert.deepEqual(report.activities.map(a => a.key), ["a"]);
      assert.deepEqual(report.totals, { compensation: 270, knownCompensation: 270, incompleteRows: 0 });
      assert.deepEqual((await getMarketingCompensationReport({ ...params, activityKey: "b" }, readiness)).activities, []);
    }
    for (const title of ["Бонусные баллы 10%", null]) {
      await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii=$1 where ref_key='b'", title);
      assert.equal((await getMarketingCompensationReport({ ...params, activityKey: "b" }, readiness)).totals.compensation, 120);
    }
  });
});

test("purchase-title uses exact receipt prices strictly before each movement and retains the calculated subtotal", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    const period = [{ from: "2026-09-01", to: "2026-10-01" }];
    let retail = period;
    let returnPrices = period;
    let receipts = [{ from: "2026-08-01", to: "2026-10-01" }];
    const source = {
      key: "document_postuplenie_tovarov", entity: "Document_ПоступлениеТоваров", kind: "dated" as const,
      floor: "2026-08-01", required: true, tables: ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"]
    };
    const params = { from: new Date(period[0].from), to: new Date(period[0].to), activityKey: "b", includeIncomplete: true };
    const read = (settings = params) => getMarketingCompensationReport(settings, async () => ({
      ...compensationReadiness(retail, returnPrices),
      coverageSources: [...compensationReadiness(retail).coverageSources, { source, intervals: receipts }]
    }), decodeReceiptPrices(snapshot.map(doc => JSON.stringify(doc)).join("\n")));
    const date = { first: "2026-08-30T13:00:00", second: "2026-09-30T12:00:00" };
    const zero = "00000000-0000-0000-0000-000000000000";
    const line = (price: string | null, sum: string, characteristic: string | null = zero, pack: string | null = zero) => ({
      LineNumber: "1", Номенклатура_Key: "i", Характеристика_Key: characteristic, Упаковка_Key: pack,
      Количество: 3, Сумма: sum, Цена: price
    });
    const make = (key: string, tick: string, price: string, sum: string, store = "s1", characteristic = zero, pack = zero) => ({
      Ref_Key: key, Date: tick, Posted: true, DeletionMark: false, Магазин_Key: store, Товары: [line(price, sum, characteristic, pack)]
    });
    const first = make("first", date.first, "6379.33", "19137.99");
    const second = make("second", date.second, "5110.31", "15330.93");
    const variant = make("variant", "2026-09-29T12:00:00", "40", "120", "s1", "other");
    const pack = make("pack", "2026-09-29T13:00:00", "41", "123", "s1", zero, "case");
    const otherStore = make("other", "2026-09-29T13:00:00", "42", "126", "s2");
    const full = [first, second, variant, pack, otherStore];
    let snapshot = full;
    for (const definition of [
      "document_postuplenie_tovarov (ref_key text, date timestamp, magazin_key text, posted boolean, deletion_mark boolean)",
      "document_postuplenie_tovarov_tovary (_parent_ref_key text, ref_key text, line_number bigint, nomenklatura_key text, kolichestvo numeric, summa numeric)"
    ]) await tx.$executeRawUnsafe(`create temp table ${definition} on commit drop`);
    await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov values
      ('first','2026-08-30 13:00','s1',true,false),('second','2026-09-30 12:00','s1',true,false),
      ('unposted','2026-09-30 11:59','s1',false,false),('deleted','2026-09-30 11:59','s1',true,true),
      ('future','2026-09-30 13:00','s1',true,false),('variant','2026-09-29 12:00','s1',true,false),
      ('pack','2026-09-29 13:00','s1',true,false),('other','2026-09-29 13:00','s2',true,false)`);
    await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov_tovary values
      (null,'first',1,'i',3,19137), ('second',null,1,'i',3,15330), ('unposted',null,1,'i',1,1),
      ('deleted',null,1,'i',1,1), ('future',null,1,'i',1,1), ('variant',null,1,'i',3,120),
      ('pack',null,1,'i',3,123), ('other',null,1,'i',3,126)`);
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='Акция ноябрь 2026 25%' where ref_key='b'");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set date='2026-09-30 12:00' where ref_key='r'");
    await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah values ('return','2026-09-30 12:00:01','s1',true,false)");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set _parent_ref_key='return'");
    const report = await read();
    const branch = report.activities[0].branches[0];
    assert.deepEqual(branch.rows.map(r => [r.price, r.discountPct, r.quantity, r.unitCompensation, r.compensation]),
      [[5110.31, 25, -1, 1277.58, -1277.58], [6379.33, 25, 2, 1594.83, 3189.66]]);
    assert.deepEqual(report.totals, { compensation: 1912.08, knownCompensation: 1912.08, incompleteRows: 0 });
    assert.equal(branch.hasSales && branch.hasReturns, true);
    assert.equal((await read({ ...params, from: new Date("2026-09-30") })).totals.compensation, 1912.08);

    snapshot = [first, variant, pack, otherStore];
    const replacement = await read({ ...params, includeIncomplete: false });
    // The newest receipt is absent from the exact export: the same store's replica amount / quantity prices it.
    assert.deepEqual(replacement.totals, { compensation: 1912.16, knownCompensation: 1912.16, incompleteRows: 0 });
    assert.deepEqual(replacement.activities[0].branches[0].rows.map(r => [r.retailFallback, r.price, r.discountPct, r.compensation]),
      [[undefined, 5110, 25, -1277.5], [undefined, 6379.33, 25, 3189.66]]);
    const stream = new PassThrough();
    const [, bytes] = await Promise.all([writeMarketingCompensationWorkbook(replacement, stream), buffer(stream)]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const summary = workbook.getWorksheet("Компенсации")!;
    assert.match(summary.getCell("A2").text, /Цена поступления/);
    const detail = workbook.getWorksheet("Детализация")!;
    const bases: ExcelJS.CellValue[][] = [];
    detail.eachRow(row => {
      if (row.getCell(2).text === "Полное имя") bases.push([row.getCell(3).value, row.getCell(7).value, row.getCell(8).value]);
    });
    assert.deepEqual(bases, [[5110, -1277.5, null], [6379.33, 3189.66, null]]);
    const totals: ExcelJS.CellValue[][] = [];
    summary.eachRow(r => { if (r.getCell(1).text === "ОБЩИЙ ИТОГ") totals.push([r.getCell(5).value, r.getCell(6).value]); });
    assert.deepEqual(totals, [[1912.16, null]]);
    // Retail replacement remains only when the store has no earlier receipt at all.
    await tx.$executeRawUnsafe("update document_postuplenie_tovarov set posted=false where ref_key in ('first','second','variant','pack')");
    returnPrices = [];
    const unverifiedReturn = await read({ ...params, includeIncomplete: false });
    assert.deepEqual(unverifiedReturn.totals, { compensation: null, knownCompensation: 200, incompleteRows: 1 });
    assert.ok(unverifiedReturn.excludedIncompleteDiagnostics?.some(d => d.issues.some(i => i.code === "return_price_unverified")));
    returnPrices = period;
    await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description='Скидка без ставки' where ref_key='d'");
    const noRuleRate = await read();
    assert.deepEqual(noRuleRate.totals, { compensation: null, knownCompensation: 0, incompleteRows: 2 });
    assert.ok(noRuleRate.activities[0].branches[0].rows.some(r => r.retailFallback && r.issues.some(i => i.code === "missing_percentage")));
    await tx.$executeRawUnsafe("update catalog_skidki_natsenki set description='10% в строке' where ref_key='d'");
    await tx.$executeRawUnsafe("update document_postuplenie_tovarov set posted=true where ref_key in ('first','second','variant','pack')");

    snapshot = full;
    receipts = [{ from: "2026-08-01", to: "2026-09-01" }, { from: "2026-09-02", to: "2026-10-01" }];
    // The sale's last receipt predates the coverage gap, so the replica's latest same-store receipt (pack: 123 / 3) prices it.
    assert.deepEqual((await read()).totals, { compensation: -1257.08, knownCompensation: -1257.08, incompleteRows: 0 });
    receipts = [{ from: "2026-08-01", to: "2026-10-01" }];
    await tx.$executeRawUnsafe("insert into document_postuplenie_tovarov_tovary values ('second',null,2,'i',3,15000)");
    snapshot = [first, { ...second, Товары: [...second.Товары, { ...line("5000", "15000"), LineNumber: "2" }] }, variant, pack, otherStore];
    const conflict = await read();
    // Conflicting exact prices are unconfirmed; the same store's replica receipt (30330 / 6) prices the return instead.
    assert.deepEqual(conflict.totals, { compensation: 1925.91, knownCompensation: 1925.91, incompleteRows: 0 });
    assert.ok(conflict.activities[0].branches[0].rows.some(r => !r.retailFallback && r.price === 5055 && r.discountPct === 25));
    await tx.$executeRawUnsafe("delete from document_postuplenie_tovarov_tovary where line_number=2");

    snapshot = [first, { ...second, Товары: [line("5100", "15300")] }, variant, pack, otherStore];
    assert.deepEqual((await read()).totals, replacement.totals, "changed receipt must not use stale imported price");
    snapshot = full;
    await tx.$executeRawUnsafe("update document_postuplenie_tovarov set posted=false where ref_key in ('first','variant','pack')");
    const noEarlierReceipt = await read();
    assert.deepEqual(noEarlierReceipt.totals, { compensation: -1077.58, knownCompensation: -1077.58, incompleteRows: 0 });
    assert.ok(noEarlierReceipt.activities[0].branches[0].rows.some(r =>
      r.quantity === 2 && r.price === 1000 && r.discountPct === 10 && r.retailFallback));
    await tx.$executeRawUnsafe("update document_postuplenie_tovarov set posted=true where ref_key in ('first','variant','pack')");
    await tx.$executeRawUnsafe("update document_postuplenie_tovarov_tovary set kolichestvo=0,summa=2555 where _parent_ref_key='second'");
    snapshot = [first, { ...second, Товары: [{ ...line("5110.31", "2555.155"), Количество: "0.5" }] }, variant, pack, otherStore];
    assert.deepEqual((await read()).totals, report.totals, "a fractional receipt can be the latest exact purchase price");
    snapshot = [first, variant, pack, otherStore];
    // The replica keeps only 0 of a fractional quantity: its price is unusable, so the previous same-store receipt (pack 123 / 3) prices the return.
    assert.deepEqual((await read()).totals, { compensation: 3179.41, knownCompensation: 3179.41, incompleteRows: 0 });
    await tx.$executeRawUnsafe("update document_postuplenie_tovarov_tovary set kolichestvo=3,summa=15330 where _parent_ref_key='second'");
    snapshot = full;

    const folder = await mkdtemp(join(tmpdir(), "naliv-receipt-binding-"));
    const path = join(folder, "receipts.jsonl");
    const savedPath = process.env.COMPENSATION_RECEIPT_PRICE_PATH;
    process.env.COMPENSATION_RECEIPT_PRICE_PATH = path;
    let binding = "fixture:3659";
    const readFileReport = () => getMarketingCompensationReport(params, async () => ({
      ...compensationReadiness(period, period), binding,
      coverageSources: [...compensationReadiness(period).coverageSources, { source, intervals: receipts }]
    }));
    try {
      const exported = full.map(doc => JSON.stringify(doc)).join("\n");
      await writeFile(path, exported);
      await writeFile(`${path}.manifest.json`, JSON.stringify({
        binding, sha256: createHash("sha256").update(exported).digest("hex")
      }));
      assert.equal((await readFileReport()).totals.compensation, 1912.08);
      binding = "fixture:3660";
      const stale = await readFileReport();
      // No archive price is confirmed, so every row is priced from the same store's replica receipts.
      assert.equal(stale.totals.compensation, -1257);
      assert.deepEqual(stale.activities[0].branches[0].rows.map(r => [r.retailFallback, r.price]), [[undefined, 41], [undefined, 5110]]);
      binding = "fixture:3659";
      await writeFile(path, exported.replace("5110.31", "5110.32"));
      assert.equal((await readFileReport()).totals.compensation, -1257, "mismatched archive bytes cannot supply an exact price");
    } finally {
      if (savedPath === undefined) delete process.env.COMPENSATION_RECEIPT_PRICE_PATH;
      else process.env.COMPENSATION_RECEIPT_PRICE_PATH = savedPath;
      await rm(folder, { recursive: true, force: true });
    }

    await tx.$executeRawUnsafe("alter table document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary drop column tsena");
    assert.equal((await read()).totals.compensation, 1912.08);
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='25% и 30%' where ref_key='b'");
    assert.ok((await read()).activities[0].branches[0].rows.every(r => r.discountPct === null && r.compensation === null));

    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='0%' where ref_key='b'");
    assert.equal((await read()).totals.compensation, 0);
    retail = [{ from: "2026-09-01", to: "2026-09-30" }];
    const clipped = await read();
    assert.equal(clipped.coverage.toExclusive, "2026-09-30");
    assert.equal(clipped.activities[0].branches[0].hasReturns, false);
  });
});

test("retail fallback uses the rule active on each movement and leaves unusable rows in diagnostics", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya_skidki_natsenki set data_okonchaniya='2026-09-18' where _parent_ref_key='b'");
    await tx.$executeRawUnsafe("insert into catalog_skidki_natsenki values ('replacement','20% сезон',null,null,'seg',false)");
    await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_skidki_natsenki
      values ('b',null,'replacement','s1','2026-09-16','2026-09-30')`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
      ('early','2026-09-10','s1',true,false),('unpriced','2026-09-11','s1',true,false),
      ('overlap','2026-09-17','s1',true,false),('late','2026-09-25','s1',true,false)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
      ('early',null,'i',null,1,1000,null),('unpriced',null,'i',null,1,null,null),
      ('overlap',null,'i',null,1,1000,null),('late',null,'i',null,1,1000,null)`);
    const period = [{ from: "2026-09-01", to: "2026-10-01" }];
    const report = await getMarketingCompensationReport({
      from: new Date(period[0].from), to: new Date(period[0].to), activityKey: "b"
    }, async () => compensationReadiness(period, period), new Map());
    assert.deepEqual(report.totals, { compensation: null, knownCompensation: 540, incompleteRows: 2 });
    assert.deepEqual(report.activities[0].branches[0].rows.map(r =>
      [r.from, r.to, r.retailFallback, r.price, r.discountPct, r.quantity, r.compensation]), [
      ["2026-09-02", "2026-09-16", true, 1000, 10, 1, 100],
      ["2026-09-19", "2026-10-01", true, 800, 20, -1, -160],
      ["2026-09-19", "2026-10-01", true, 1000, 20, 3, 600]
    ]);
    assert.deepEqual(report.excludedIncompleteDiagnostics?.flatMap(d => d.row
      ? d.issues.filter(i => i.code !== "incomplete_calculation").map(i => i.code) : []).sort(),
      ["conflicting_percentage", "missing_price"]);
  });
});

test("one October promotion batches complete overlapping scopes without losing known money or duplicating diagnostics", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }, prisma) => {
    // One activity, one branch, and enough distinct items to require multiple valuation queries.
    await tx.$executeRawUnsafe(`insert into information_register_nomenklatura_segmenta
      select 'seg','item-' || lpad(n::text,5,'0'),null from generate_series(1,4200) n`);
    await tx.$executeRawUnsafe(`insert into catalog_segmenty_nomenklatury values ('overlap','Пересечение',false)`);
    await tx.$executeRawUnsafe(`insert into information_register_nomenklatura_segmenta values ('overlap','item-04200',null)`);
    await tx.$executeRawUnsafe(`insert into catalog_skidki_natsenki values ('extra','20%',null,null,'overlap',false)`);
    await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_skidki_natsenki values
      ('outside',null,'d','s1',null,null),('outside',null,'d','s1',null,null),
      ('outside',null,'extra','s1','2026-10-15','2026-10-15')`);
    await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values
      ('item-00001','One',null,'01',false),('item-04200','Last',null,'42',false)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
      ('mid','2026-10-15','s1',true,false),('orphan','2026-10-15',null,true,false)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
      ('mid',null,'item-00001',null,2,10.55,null),('mid',null,'item-04200',null,1,100,null),
      ('orphan',null,'item-00001',null,0,null,null),('orphan',null,'item-04200',null,0,null,null)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
      ('mid',null,'item-00001',null,2,10.55)`);
    const { batches, restore } = observeValuationBatches(prisma);
    const params = { from: new Date("2026-10-01"), to: new Date("2026-11-01"), activityKey: "outside",
      calculationMode: "retail-rule" as const, includeIncomplete: true };
    try {
      const october = [{ from: "2026-10-01", to: "2026-11-01" }];
      const report = await getMarketingCompensationReport(params, async () => compensationReadiness(october, october));
      assert.ok(batches.length > 1 && batches.every(n => n <= 4096), `candidate batches: ${batches}`);
      const activity = report.activities[0], branch = activity.branches[0];
      // Existing October 1 sale of 'i': 1000 × 0.10; otherwise a net-zero movement and an unknown overlap.
      assert.deepEqual(report.totals, { compensation: null, knownCompensation: 100, incompleteRows: 1 });
      assert.equal(activity.issues.filter(i => i.code === "missing_branch").length, 1);
      assert.equal(report.issues.filter(i => i.code === "missing_branch").length, 1);
      assert.ok(branch.hasSales && branch.hasReturns);
      assert.deepEqual(branch.rows.filter(r => r.itemKey === "item-00001").map(r => [r.unitCompensation, r.quantity, r.compensation]), [[1.06, 0, 0]]);
      const overlap = branch.rows.filter(r => r.itemKey === "item-04200");
      assert.equal(overlap.length, 1);
      assert.deepEqual([overlap[0].from, overlap[0].to, overlap[0].compensation], ["2026-10-15", "2026-10-16", null]);
      assert.ok(overlap[0].issues.some(i => i.code === "conflicting_percentage"));
      let reads = 0;
      await assert.rejects(getMarketingCompensationReport(params, async () => ({
        ...compensationReadiness(october, october), binding: String(++reads)
      })), {statusCode: 503});
    } finally {
      restore();
    }
  });
});

test("consecutive promotions share bounded valuation queries without sharing financial scopes", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }, prisma) => {
    await tx.$executeRawUnsafe(`update document_marketingovaya_aktsiya set naimenovanie_aktsii = upper(ref_key)
      where ref_key in ('a','b')`);
    await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya values
      ('c','3','C','2026-09-02','2026-09-30',false,true,false)`);
    await tx.$executeRawUnsafe(`insert into catalog_segmenty_nomenklatury values ('large','Большой состав',false)`);
    await tx.$executeRawUnsafe(`insert into catalog_skidki_natsenki values
      ('large-rate','25%',null,null,'large',false),('unknown-rate','Без процента',null,null,'seg',false)`);
    await tx.$executeRawUnsafe(`update document_marketingovaya_aktsiya_skidki_natsenki
      set skidka_natsenka_key='large-rate' where _parent_ref_key='b'`);
    await tx.$executeRawUnsafe(`insert into document_marketingovaya_aktsiya_skidki_natsenki values
      ('c',null,'unknown-rate','s1','2026-09-10','2026-09-10'),('c',null,'unknown-rate','s2','2026-09-10','2026-09-10')`);
    await tx.$executeRawUnsafe(`insert into information_register_nomenklatura_segmenta
      select 'large','pad-' || n,null from generate_series(1,4096) n
      union all values ('large','i',null),('large','zz-late',null)`);
    await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values ('zz-late','Поздний товар',null,'002',false)`);
    await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values ('r',null,'zz-late',null,4,200,null)`);
    const params = { from: new Date("2026-09-01"), to: new Date("2026-10-01"), calculationMode: "retail-rule" as const };
    const september = [{ from: "2026-09-01", to: "2026-10-01" }];
    const certified = async () => compensationReadiness(september, september);
    const { batches, restore } = observeValuationBatches(prisma);
    try {
      const report = await getMarketingCompensationReport({ ...params, includeIncomplete: true }, certified);
      // A has two candidates, B crosses the 4096 limit, C joins B's tail.
      assert.deepEqual(batches, [4096, 6]);
      assert.deepEqual(report.activities.map(a => a.key), ["a", "b", "c"]);
      const [a, b, c] = report.activities;
      assert.deepEqual(a.branches.find(branch => branch.key === "s1")!.rows.map(r => [r.itemKey, r.discountPct, r.compensation]),
        [["i", 10, -80], ["i", 10, 200]]);
      assert.deepEqual(b.branches[0].rows.map(r => [r.itemKey, r.discountPct, r.compensation]),
        [["zz-late", 25, 200], ["i", 25, -200], ["i", 25, 500]]);
      assert.deepEqual(c.branches.find(branch => branch.key === "s2")!.rows.map(r => [r.from, r.to, r.quantity, r.compensation]),
        [["2026-09-10", "2026-09-11", 3, null]]);
      assert.deepEqual(c.branches.find(branch => branch.key === "s1")!.issues.map(i => i.code), ["missing_quantity"]);
      assert.deepEqual(report.activities.map(a => a.totals.compensation), [270, 500, null]);
      assert.deepEqual(report.totals, { compensation: null, knownCompensation: 770, incompleteRows: 1 });
      const projected = await getMarketingCompensationReport({ ...params, includeIncomplete: false }, certified);
      assert.deepEqual(projected.activities, [a, b]);
      assert.deepEqual(projected.totals, report.totals);
      assert.equal(projected.excludedIncompleteRows, 1);
      assert.equal(projected.excludedIncompleteBlocks, 2);
      assert.ok(projected.excludedIncompleteDiagnostics?.some(d => d.activity.key === "c" && d.branch?.key === "s2"
        && d.row?.itemKey === "i" && d.issues.some(i => i.code === "missing_percentage")));
    } finally {
      restore();
    }
  });
});

