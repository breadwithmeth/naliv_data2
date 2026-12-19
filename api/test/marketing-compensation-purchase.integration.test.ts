import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import { compensationReadiness } from "./marketing-compensation-fixture.js";
import { decodeReceiptPrices } from "../src/services/marketing-compensation-purchase-price.js";
import { writeMarketingCompensationWorkbook } from "../src/services/marketing-compensation-workbook.js";
import { withCompensationSources, observeValuationBatches } from "./marketing-compensation-integration-fixture.js";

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
