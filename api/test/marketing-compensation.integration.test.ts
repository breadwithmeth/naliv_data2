import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";
import { compensationReadiness } from "./marketing-compensation-fixture.js";
import type * as CompensationEngine from "../src/services/marketing-compensation.js";
import { decodePurchasePriceEvidence } from "../src/services/marketing-compensation-purchase-price.js";
import type { MarketingCompensationReport } from "../src/services/marketing-compensation-types.js";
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
        "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary (_parent_ref_key text, ref_key text, nomenklatura_key text, harakteristika_key text, kolichestvo numeric, tsena numeric)"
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

test("purchase-title prices exact movements by store, dimensions and timestamp and fails closed without proof", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  await withCompensationSources(async (tx, { getMarketingCompensationReport }) => {
    const returnPriceIntervals = [{ from: "2026-09-01", to: "2026-10-01" }];
    const fullRetail = [{ from: "2026-09-01", to: "2026-10-01" }];
    let retailCoverage = fullRetail;
    const priceSource = {
      key: "prices", entity: "Document_УстановкаЦенНоменклатуры", kind: "dated" as const, floor: "2026-08-01", required: true,
      tables: ["document_ustanovka_tsen_nomenklatury", "document_ustanovka_tsen_nomenklatury_tovary"]
    };
    const selected = { from: new Date("2026-09-01"), to: new Date("2026-10-01"), activityKey: "b", includeIncomplete: true };
    const readRetail = () => getMarketingCompensationReport({ ...selected, calculationMode: "retail-rule" },
      async () => compensationReadiness(retailCoverage, returnPriceIntervals));
    const first = {
      priceTypeKey: "purchase-1", itemKey: "i", characteristicKey: null, packagingKey: null,
      documentKeys: ["first"], effectiveAt: "2026-08-30T13:00:00", price: "600", currency: "KZT",
      verifiedThroughExclusive: "2026-09-30T12:00:00"
    };
    const second = { ...first, documentKeys: ["second"], effectiveAt: "2026-09-30T12:00:00", price: "500", verifiedThroughExclusive: "2026-10-01T00:00:00" };
    const valid = { version: 2, scopes: [first, second] };
    let evidence: unknown = valid;
    let priceCoverage = [{ from: "2026-08-01", to: "2026-09-01" }, { from: "2026-09-01", to: "2026-10-01" }];
    const read = (params: Omit<typeof selected, "activityKey"> & { activityKey?: string } = selected) => getMarketingCompensationReport(params, async () => {
      const readiness = compensationReadiness(retailCoverage);
      return { ...readiness, coverageSources: [...readiness.coverageSources, { source: priceSource, intervals: priceCoverage }] };
    }, decodePurchasePriceEvidence(JSON.stringify(evidence) ?? ""));
    const zero = "00000000-0000-0000-0000-000000000000";
    const summarize = async () => {
      const report = await read();
      return report.activities[0].branches[0];
    };
    const hasIssue = (row: { issues: Array<{ code: string }> }, code: string) => row.issues.some(i => i.code === code);
    const openWorkbook = async (report: MarketingCompensationReport) => {
      const output = new PassThrough();
      const [, bytes] = await Promise.all([writeMarketingCompensationWorkbook(report, output), buffer(output)]);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(bytes);
      return workbook;
    };

    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='Акция ноябрь 2026 25%' where ref_key='b'");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set date='2026-09-30 00:30' where ref_key='r'");
    await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah values ('return','2026-09-30 12:00','s1',true,false)");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set _parent_ref_key='return', harakteristika_key=''");
    await tx.$executeRawUnsafe("alter table catalog_magaziny add column vid_tsen_zakupa_key text");
    await tx.$executeRawUnsafe("update catalog_magaziny set vid_tsen_zakupa_key = case ref_key when 's1' then 'purchase-1' else 'purchase-2' end");
    for (const definition of [
      "catalog_vidy_tsen (ref_key text, description text, is_folder boolean, deletion_mark boolean)",
      "document_ustanovka_tsen_nomenklatury (ref_key text, date timestamp, posted boolean, deletion_mark boolean)",
      "document_ustanovka_tsen_nomenklatury_tovary (_parent_ref_key text, ref_key text, vid_tseny_key text, nomenklatura_key text, harakteristika_key text, upakovka_key text, tsena numeric)"
    ]) await tx.$executeRawUnsafe(`create temp table ${definition} on commit drop`);
    await tx.$executeRawUnsafe(`insert into catalog_vidy_tsen values
      ('purchase-1','Не искать по названию',null,false), ('purchase-2','закуп',null,false)`);
    await tx.$executeRawUnsafe(`insert into document_ustanovka_tsen_nomenklatury values
      ('first','2026-08-30 13:00',true,false), ('second','2026-09-30 12:00',true,false),
      ('unposted','2026-09-30 11:59',false,false), ('deleted','2026-09-30 11:59',true,true),
      ('future','2026-09-30 13:00',true,false), ('different','2026-09-30 11:59',true,false)`);
    await tx.$executeRawUnsafe(`insert into document_ustanovka_tsen_nomenklatury_tovary values
      (null,'first','purchase-1','i','${zero}',null,600), ('first',null,'purchase-1','i',null,'${zero}',600.00),
      ('second',null,'purchase-1','i','','',500), ('future',null,'purchase-1','i',null,null,99),
      ('unposted',null,'purchase-1','i',null,null,75), ('deleted',null,'purchase-1','i',null,null,76),
      ('different',null,'purchase-2','i',null,null,77), ('different',null,'purchase-1','i','other',null,78),
      ('different',null,'purchase-1','i',null,'case',79), ('different',null,'purchase-1','other',null,null,80)`);
    const purchased = await read();
    assert.equal(purchased.calculationMode, "purchase-title");
    const branch = purchased.activities[0].branches[0];
    assert.deepEqual(branch.rows.map(r => [r.price, r.discountPct, r.quantity, r.unitCompensation, r.compensation]),
      [[500, 25, -1, 125, -125], [600, 25, 2, 150, 300]]);
    assert.equal(purchased.totals.compensation, 175);
    assert.equal((await read({ ...selected, from: new Date("2026-09-30") })).totals.compensation, 175);
    assert.equal(branch.hasSales, true);
    assert.equal(branch.hasReturns, true);
    const retail = await readRetail();
    assert.equal(retail.totals.compensation, 120);
    for (const [report, total, mode, detail] of [
      [purchased, 175, /Закупочная цена и процент из названия акции/, [[500, 0.25, -1, -125], [600, 0.25, 2, 300]]],
      [retail, 120, /Прежний расчёт: розничная цена и процент из правила/, [[800, 0.1, -1, -80], [1000, 0.1, 2, 200]]]
    ] as const) {
      const workbook = await openWorkbook(report);
      const summary = workbook.getWorksheet("Компенсации")!;
      assert.match(summary.getCell("A2").text, mode);
      const totals: ExcelJS.CellValue[] = [];
      summary.eachRow(row => { if (row.getCell(1).text === "ОБЩИЙ ИТОГ") totals.push(row.getCell(5).value); });
      assert.deepEqual(totals, [total]);
      const items: ExcelJS.CellValue[][] = [];
      workbook.getWorksheet("Детализация")!.eachRow(row => {
        if (row.getCell(2).text === "Полное имя") items.push([3, 4, 6, 7].map(i => row.getCell(i).value));
      });
      assert.deepEqual(items, detail);
    }

    // The first batch has two certified as-of prices for 'i'; the last batch has a different SKU and proof.
    await tx.$executeRawUnsafe(`insert into information_register_nomenklatura_segmenta
      select 'seg','pad-' || n,null from generate_series(1,4096) n union all select 'seg','zz-late',null`);
    await tx.$executeRawUnsafe("insert into catalog_nomenklatura values ('zz-late','Последний',null,'002',false)");
    await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah_tovary values ('r',null,'zz-late',null,1,9999,9999)");
    await tx.$executeRawUnsafe("insert into document_ustanovka_tsen_nomenklatury_tovary values ('first',null,'purchase-1','zz-late',null,null,640)");
    const partialAcrossBatches = await summarize();
    assert.deepEqual(partialAcrossBatches.totals, { compensation: null, knownCompensation: 175, incompleteRows: 1 });
    assert.ok(partialAcrossBatches.rows.some(r => r.itemKey === "zz-late" && r.price === null && hasIssue(r, "purchase_price_unverified")));
    evidence = { version: 2, scopes: [...valid.scopes, { ...first, itemKey: "zz-late", price: "640" }] };
    assert.deepEqual((await summarize()).totals, { compensation: 335, knownCompensation: 335, incompleteRows: 0 });
    evidence = valid;
    await tx.$executeRawUnsafe("delete from information_register_nomenklatura_segmenta where nomenklatura_key like 'pad-%' or nomenklatura_key='zz-late'");

    await tx.$executeRawUnsafe("insert into document_ustanovka_tsen_nomenklatury values ('second-duplicate','2026-09-30 12:00',true,false)");
    await tx.$executeRawUnsafe("insert into document_ustanovka_tsen_nomenklatury_tovary values ('second-duplicate',null,'purchase-1','i',null,null,500)");
    const uncoveredRegistrar = await summarize();
    assert.equal(uncoveredRegistrar.totals.knownCompensation, 300);
    assert.ok(uncoveredRegistrar.rows.some(r => r.quantity === -1 && r.price === null && hasIssue(r, "purchase_price_unverified")));
    evidence = { version: 2, scopes: [first, { ...second, documentKeys: ["second", "second-duplicate"] }] };
    assert.equal((await summarize()).totals.compensation, 175);
    await tx.$executeRawUnsafe("delete from document_ustanovka_tsen_nomenklatury_tovary where _parent_ref_key='second-duplicate'");
    evidence = valid;

    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set date='2026-09-29 12:00' where ref_key='r'");
    retailCoverage = [{ from: "2026-09-01", to: "2026-09-30" }];
    const clipped = await read({ ...selected, from: new Date("2026-08-25"), to: new Date("2026-10-02") });
    assert.deepEqual(clipped.coverage, {
      status: "partial", requestedFrom: "2026-08-25", requestedToExclusive: "2026-10-02", from: "2026-09-01", toExclusive: "2026-09-30"
    });
    const coveredMovement = clipped.activities[0].branches[0];
    assert.deepEqual(coveredMovement.totals, { compensation: 300, knownCompensation: 300, incompleteRows: 0 });
    assert.deepEqual(coveredMovement.rows.map(r => [r.quantity, r.price, r.compensation]), [[2, 600, 300]]);
    assert.equal(coveredMovement.hasReturns, false);
    assert.equal((await readRetail()).totals.compensation, 200);
    retailCoverage = fullRetail;
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set date='2026-09-30 00:30' where ref_key='r'");

    for (const altered of [
      { ...second, price: "501" }, { ...second, currency: "USD" }, { ...second, documentKeys: ["other"] },
      { ...second, verifiedThroughExclusive: "2026-09-30T12:00:00" }, { ...second, characteristicKey: "other" },
      { ...second, packagingKey: "case" }, { ...second, effectiveAt: "2026-09-30T11:59:59" }
    ]) {
      evidence = { version: 2, scopes: [first, altered] };
      const unverified = await summarize();
      assert.deepEqual(unverified.totals, { compensation: null, knownCompensation: 300, incompleteRows: 1 }, JSON.stringify(altered));
      assert.ok(unverified.rows.some(r => r.quantity === -1 && r.price === null && hasIssue(r, "purchase_price_unverified")), JSON.stringify(altered));
    }
    evidence = { version: 2, scopes: [first] };
    const partialWorkbook = await openWorkbook(await read());
    const partialTotals: ExcelJS.CellValue[][] = [];
    partialWorkbook.getWorksheet("Компенсации")!.eachRow(row => {
      if (row.getCell(1).text === "ОБЩИЙ ИТОГ") partialTotals.push([row.getCell(5).value, row.getCell(6).value]);
    });
    assert.deepEqual(partialTotals, [[null, 300]]);
    const issueRows: string[] = [];
    partialWorkbook.getWorksheet("Диагностика")!.eachRow(row => {
      if (row.getCell(6).text === "purchase_price_unverified") issueRows.push(row.getCell(7).text);
    });
    assert.equal(issueRows.length, 1);
    assert.match(issueRows[0], /Закупочная цена не подтверждена/);
    evidence = undefined;
    const noEvidence = await summarize();
    assert.deepEqual(noEvidence.rows.map(r => [r.price, r.quantity]), [[null, 1]]);
    assert.equal(noEvidence.hasSales && noEvidence.hasReturns, true);
    assert.equal(noEvidence.totals.knownCompensation, 0);
    const projected = await read({ ...selected, includeIncomplete: false });
    assert.equal(projected.excludedIncompleteRows, 1);
    assert.ok(projected.excludedIncompleteDiagnostics?.some(d => hasIssue(d, "purchase_price_unverified")));
    evidence = valid;

    priceCoverage = [{ from: "2026-08-01", to: "2026-09-10" }, { from: "2026-09-11", to: "2026-10-01" }];
    const gap = await summarize();
    assert.deepEqual(gap.totals, { compensation: null, knownCompensation: -125, incompleteRows: 1 });
    assert.ok(gap.rows.some(r => r.quantity === 2 && r.price === null && hasIssue(r, "purchase_price_unverified")));
    priceCoverage = [{ from: "2026-08-01", to: "2026-10-01" }];

    await tx.$executeRawUnsafe("update document_ustanovka_tsen_nomenklatury_tovary set _parent_ref_key='future' where _parent_ref_key='second'");
    evidence = { version: 2, scopes: [{ ...first, verifiedThroughExclusive: "2026-10-01T00:00:00" }] };
    // An absent change must not invalidate another store's key or reset to retail price.
    await tx.$executeRawUnsafe("delete from document_ustanovka_tsen_nomenklatury_tovary where vid_tseny_key='purchase-2'");
    await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_tovary where _parent_ref_key='other'");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set magazin_key='s2' where ref_key='return'");
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set dlya_vseh_magazinov=true where ref_key='b'");
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya_skidki_natsenki set magazin_key=null where _parent_ref_key='b'");
    const otherStore = (await read()).activities[0].branches.find(b => b.key === "s2")!;
    assert.ok(otherStore.rows.some(r => r.quantity === -1 && r.price === null && hasIssue(r, "missing_purchase_price")));
    assert.equal(otherStore.hasReturns, true);
    assert.equal((await readRetail()).activities[0].branches.find(b => b.key === "s2")!.rows.find(r => r.quantity === -1)?.compensation, -80);
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya_skidki_natsenki set magazin_key='s1' where _parent_ref_key='b'");
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set magazin_key='s1' where ref_key='return'");
    await tx.$executeRawUnsafe("update document_ustanovka_tsen_nomenklatury_tovary set _parent_ref_key='second' where _parent_ref_key='future' and tsena=500");
    evidence = valid;

    await tx.$executeRawUnsafe("insert into document_ustanovka_tsen_nomenklatury_tovary values ('second',null,'purchase-1','i',null,null,510)");
    const conflict = await summarize();
    assert.equal(conflict.totals.knownCompensation, 300);
    assert.ok(conflict.rows.some(r => r.quantity === -1 && r.price === null && hasIssue(r, "ambiguous_purchase_price")));
    await tx.$executeRawUnsafe("delete from document_ustanovka_tsen_nomenklatury_tovary where tsena=510");
    for (const price of [null, "0", "-1", "NaN", "Infinity"]) {
      await tx.$executeRawUnsafe("update document_ustanovka_tsen_nomenklatury_tovary set tsena=$1::numeric where _parent_ref_key='second'", price);
      const malformed = await summarize();
      assert.equal(malformed.totals.knownCompensation, 300);
      assert.ok(malformed.rows.some(r => r.quantity === -1 && r.price === null && hasIssue(r, "missing_purchase_price")));
    }
    await tx.$executeRawUnsafe("update document_ustanovka_tsen_nomenklatury_tovary set tsena=500 where _parent_ref_key='second'");
    await tx.$executeRawUnsafe("update catalog_vidy_tsen set is_folder=true where ref_key='purchase-1'");
    assert.ok((await summarize()).rows.every(r => r.price === null && hasIssue(r, "missing_purchase_price_type")));
    await tx.$executeRawUnsafe("update catalog_vidy_tsen set is_folder=false where ref_key='purchase-1'");
    await tx.$executeRawUnsafe("update catalog_vidy_tsen set deletion_mark=true where ref_key='purchase-1'");
    assert.ok((await summarize()).rows.every(r => r.price === null && hasIssue(r, "missing_purchase_price_type")));
    await tx.$executeRawUnsafe("update catalog_vidy_tsen set deletion_mark=false where ref_key='purchase-1'");
    await tx.$executeRawUnsafe("update catalog_magaziny set vid_tsen_zakupa_key=null where ref_key='s1'");
    assert.ok((await summarize()).rows.every(r => r.price === null && hasIssue(r, "missing_purchase_price_type")));
    await tx.$executeRawUnsafe("update catalog_magaziny set vid_tsen_zakupa_key='purchase-1' where ref_key='s1'");

    await tx.$executeRawUnsafe("alter table document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary drop column tsena");
    assert.equal((await summarize()).totals.compensation, 175);
    assert.equal((await readRetail()).totals.knownCompensation, 200);

    for (const [title, expected] of [["0%", 0], ["Акция 100%", 700], ["Акция 12,5% и повтор 12.50%", 87.5]] as const) {
      await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii=$1 where ref_key='b'", title);
      assert.equal((await summarize()).totals.compensation, expected);
    }
    for (const [title, code] of [[null, "missing_percentage"], ["25% и 30%", "conflicting_percentage"]] as const) {
      await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii=$1, number='25%' where ref_key='b'", title);
      const unknown = await read();
      assert.equal(unknown.totals.compensation, null);
      assert.ok(unknown.activities[0].branches[0].rows.every(r => r.discountPct === null && hasIssue(r, code)));
      assert.ok(hasIssue(unknown.activities[0], code));
    }

    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='10%' where ref_key='b'");
    await tx.$executeRawUnsafe("update document_ustanovka_tsen_nomenklatury_tovary set tsena=1.251 where _parent_ref_key='second'");
    evidence = { version: 2, scopes: [first, { ...second, price: "1.251" }] };
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set kolichestvo=0.5");
    const rounded = (await summarize()).rows.find(r => r.quantity === -0.5)!;
    assert.deepEqual([rounded.unitCompensation, rounded.compensation], [0.13, -0.07]);

    await tx.$executeRawUnsafe("update document_ustanovka_tsen_nomenklatury_tovary set tsena=600 where _parent_ref_key='second'");
    evidence = { version: 2, scopes: [first, { ...second, price: "600" }] };
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary set kolichestvo=2");
    const netZero = await summarize();
    assert.deepEqual(netZero.rows.map(r => [r.price, r.quantity, r.compensation]), [[600, 0, 0]]);
    assert.equal(netZero.hasSales, true);
    assert.equal(netZero.hasReturns, true);

    // Both promotions receive the same certified movement and retain their own rate.
    // The return at the excluded boundary must not contribute to either scope.
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set date='2026-09-29 12:00' where ref_key='r'");
    retailCoverage = [{ from: "2026-09-01", to: "2026-09-30" }];
    const pooledPurchase = await read({ from: selected.from, to: selected.to, includeIncomplete: true });
    for (const [key, rate, known] of [["a", 26, 312], ["b", 10, 120]] as const) {
      const rows = pooledPurchase.activities.find(a => a.key === key)!.branches.find(b => b.key === "s1")!.rows;
      assert.deepEqual(rows.map(r => [r.price, r.discountPct, r.quantity, r.compensation]), [[600, rate, 2, known]]);
    }
    assert.deepEqual(pooledPurchase.totals, { compensation: 432, knownCompensation: 432, incompleteRows: 0 });
    retailCoverage = fullRetail;
    await tx.$executeRawUnsafe("update document_otchet_o_roznichnyh_prodazhah set date='2026-09-30 00:30' where ref_key='r'");

    await tx.$executeRawUnsafe("drop table document_ustanovka_tsen_nomenklatury_tovary");
    const unsynced = await summarize();
    assert.ok(unsynced.rows.some(r => r.price === null && hasIssue(r, "purchase_price_unverified")));
    await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_tovary where _parent_ref_key='r' and harakteristika_key is null");
    await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary");
    await tx.$executeRawUnsafe("update document_marketingovaya_aktsiya set naimenovanie_aktsii='Недействительный диапазон 25–30%' where ref_key='b'");
    const noMovements = await summarize();
    retailCoverage = [{ from: "2026-09-02", to: "2026-09-30" }];
    const unverifiedInactivity = await summarize();
    assert.deepEqual(unverifiedInactivity.rows, []);
    assert.equal(unverifiedInactivity.totals.compensation, null);
    assert.ok(hasIssue(unverifiedInactivity, "missing_quantity"));
    retailCoverage = fullRetail;
    assert.deepEqual(noMovements.rows, []);
    assert.equal(noMovements.hasSales || noMovements.hasReturns, false);
    assert.equal((await read()).totals.compensation, 0);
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

