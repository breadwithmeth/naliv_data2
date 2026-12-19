import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import { compensationReadiness } from "./marketing-compensation-fixture.js";
import { writeMarketingCompensationWorkbook } from "../src/services/marketing-compensation-workbook.js";
import { withCompensationSources } from "./marketing-compensation-integration-fixture.js";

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
