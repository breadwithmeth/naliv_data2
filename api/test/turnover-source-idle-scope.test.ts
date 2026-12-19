import assert from "node:assert/strict";
import { test } from "node:test";
import { withTurnoverFixture } from "./turnover-integration-fixture.js";

test("turnover source boundaries retain historical daily cost, returns, gaps, units and net transit", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async (t) => {
  await withTurnoverFixture(t, async ({
    tx, params, report, item, turnover, getTurnoverOptions, turnoverQuerySchema, priceSourceEvidence, readFixture,
    getTurnoverReport, getTurnoverPreview, getTurnoverRow, recordQueries }) => {
    await t.test("idle closing stock requires verified, scoped absence of retail and incoming goods lines", async () => {
      await tx.$executeRawUnsafe("savepoint idle_stock_activity");
      try {
        await tx.$executeRawUnsafe(`update catalog_magaziny set description='One г.Павлодар Альфа' where ref_key='s1'`);
        await tx.$executeRawUnsafe(`insert into catalog_magaziny values ('s1-old','Old г.Павлодар Альфа')`);
        await tx.$executeRawUnsafe(`insert into catalog_sklady values ('w1-back','Other warehouse','s1-old')`);
        await tx.$executeRawUnsafe(`insert into catalog_nomenklatura
          select sku,'Idle evidence ' || sku,'folder',false,null,sku,null,null,'u1' from (values
          ('idle'),('net-zero'),('return-only'),('closed-order'),('standalone'),('alias'),('warehouse'),
          ('other-warehouse'),('conflicting-location'),('unresolved'),('other-store'),('excluded-store'),
          ('zero-stock'),('negative-stock'),('unknown-stock')) n(sku)`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
          select day,'w1',ref_key,'',5
          from pg_temp.catalog_nomenklatura cross join generate_series('2026-08-01'::timestamp,'2026-08-04',interval '1 day') day
          where description like 'Idle evidence %' and ref_key not in ('zero-stock','negative-stock','unknown-stock')`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
          ('2026-08-01','w1','zero-stock','',5), ('2026-08-04','w1','negative-stock','',-5),
          ('2026-08-04','w1','unknown-stock','',null),
          ('2026-08-02','w2','excluded-store','',null), ('2026-08-04','w2','excluded-store','',4)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-08-01','net-zero','','w1',2,200),
          ('rr-s2-2026-08-01','excluded-store','','w2',2,200),
          ('rr-s1-2026-08-04','idle','','w1',1,100)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
          ('rr-s1-2026-08-01','net-zero','','w1',2,200),
          ('rr-s1-2026-08-02','return-only','','w1',1,100),
          ('rr-s2-2026-08-01','excluded-store','','w2',2,200)`);
        await tx.$executeRawUnsafe("insert into document_zakaz_postavschiku_tovary values ('closed','closed-order',2)");
        await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov values
          ('idle-before','2026-07-31 23:59:59',false,true,null,'s1','w1'),
          ('idle-after','2026-08-04',false,true,null,'s1','w1'),
          ('idle-deleted','2026-08-02',true,true,null,'s1','w1'),
          ('idle-unposted','2026-08-02',false,false,null,'s1','w1'),
          ('idle-closed','2026-08-01',false,true,'closed','s1','w1'),
          ('idle-standalone','2026-08-02',false,true,null,'s1','w1'),
          ('idle-alias','2026-08-02',false,true,null,'s1-old',null),
          ('idle-warehouse','2026-08-02',false,true,null,null,'w1'),
          ('idle-other-warehouse','2026-08-02',false,true,null,'s1','w1-back'),
          ('idle-conflict','2026-08-02',false,true,null,'s2','w1'),
          ('idle-unresolved','2026-08-02',false,true,null,'unknown-shop',null),
          ('idle-other-store','2026-08-02',false,true,null,'s2','w2')`);
        await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov_tovary values
          ('idle-before','idle',2), ('idle-after','idle',2), ('idle-deleted','idle',2), ('idle-unposted','idle',2),
          ('idle-closed','closed-order',2), ('idle-standalone','standalone',null), ('idle-alias','alias',2),
          ('idle-warehouse','warehouse',2), ('idle-other-warehouse','other-warehouse',2),
          ('idle-conflict','conflicting-location',2), ('idle-unresolved','unresolved',2), ('idle-other-store','other-store',2)`);
        const certified = {
          status: "reloading" as const, from: "2026-06-01", toExclusive: "2026-08-04",
          completedJobs: 1, totalJobs: 2, sources: [], databaseBytes: 1, pauseAtBytes: 12_000_000_000,
          binding: "turnover-idle-stock-fixture", returnPriceIntervals: [],
          coverageSources: [
            { key: "retail", entity: "Document_ОтчетОРозничныхПродажах", tables: ["document_otchet_o_roznichnyh_prodazhah",
              "document_otchet_o_roznichnyh_prodazhah_tovary", "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"] },
            { key: "receipts", entity: "Document_ЧекККМ", tables: ["document_chek_kkm", "document_chek_kkm_tovary"] },
            { key: "document_postuplenie_tovarov", entity: "Document_ПоступлениеТоваров",
              tables: ["document_postuplenie_tovarov", "document_postuplenie_tovarov_tovary"] }
          ].map((source) => ({
            source: { ...source, kind: "dated" as const, floor: "2026-06-01", required: true },
            intervals: [{ from: "2026-06-01", to: "2026-08-04" }]
          }))
        };
        const reader = async () => certified;
        const request = { ...params, mode: "quantity" as const, search: "Idle evidence" };
        const report = await getTurnoverReport(request, reader);
        assert.deepEqual(report.rows.filter((row) => row.idleStock).map((row) => row.sku).sort(),
          ["excluded-store", "idle", "other-store"]);
        assert.equal(report.rows.find((row) => row.sku === "net-zero")!.periodSales.quantity, 0);
        assert.equal(report.rows.find((row) => row.sku === "return-only")!.periodSales.quantity, -1);
        assert.equal(report.rows.find((row) => row.sku === "closed-order")!.openOrderQty, 0);
        assert.equal(report.rows.find((row) => row.sku === "zero-stock")!.closingQty, 0);
        assert.equal(report.rows.find((row) => row.sku === "unknown-stock")!.closingQty, null);
        const scoped = await getTurnoverReport({ ...request, warehouse: "w1" }, reader);
        assert.deepEqual(scoped.rows.filter((row) => row.idleStock).map((row) => row.sku).sort(),
          ["excluded-store", "idle", "other-store", "other-warehouse"]);
        const withLaterComparison = await getTurnoverReport({
          ...request, sku: "idle", comparisonFrom: "2026-08-04", comparisonTo: "2026-08-07"
        }, reader);
        assert.equal(withLaterComparison.rows[0]!.idleStock, true, "Retail movement at the exclusive end does not veto the selected period");

        for (const kind of ["retail", "receipts", "document_postuplenie_tovarov"]) {
          const gap = async () => ({
            ...certified, coverageSources: certified.coverageSources.map((source) => source.source.key === kind
              ? { ...source, intervals: [{ from: "2026-06-01", to: "2026-08-02" }, { from: "2026-08-03", to: "2026-08-04" }] } : source)
          });
          const unverified = await getTurnoverReport({ ...request, sku: "idle" }, gap);
          assert.equal(unverified.rows[0]!.periodSales.quantity, 0, "Existing retail report values are unchanged");
          assert.notEqual(unverified.rows[0]!.idleStock, true, `An interval gap in ${kind} is not evidence of inactivity`);
          assert.ok(unverified.warnings.some((warning) => /Нельзя подтвердить отсутствие продаж/.test(warning)));
        }
        const headersOnly = await getTurnoverReport({ ...request, sku: "idle" }, async () => ({
          ...certified, coverageSources: certified.coverageSources.map((entry) => entry.source.key === "document_postuplenie_tovarov"
            ? { ...entry, source: { ...entry.source, tables: ["document_postuplenie_tovarov"] } } : entry)
        }));
        assert.notEqual(headersOnly.rows[0]!.idleStock, true, "The receipt header ledger does not verify its goods lines");
        const shortened = await getTurnoverReport({ ...request, sku: "idle", to: "2026-08-31" }, async () => ({
          ...certified, status: "ready",
          sources: ["document_otchet_o_roznichnyh_prodazhah", "document_chek_kkm", "accumulation_register_tovary_na_skladah_balance"]
            .map((table) => ({ table, status: "verified" as const, verifiedThrough: "2026-08-04" }))
        }));
        assert.equal(shortened.coverage.requestedTo, "2026-08-31");
        assert.equal(shortened.params.to, "2026-08-04");
        assert.equal(shortened.rows[0]!.idleStock, true);

        const sample = { ...request, store: ["s1", "s2"], profile: "sample" as const };
        const idle = await getTurnoverReport({ ...sample, sku: "idle", includeIncomplete: false }, reader);
        assert.equal(idle.rows[0]!.closingQty, 5);
        assert.equal(idle.rows[0]!.idleStock, true);
        const hidden = await getTurnoverReport({ ...sample, sku: "excluded-store", includeIncomplete: false }, reader);
        assert.equal(hidden.rows.length, 0, "An idle store must not admit an otherwise incomplete SKU with network activity");
        assert.equal(hidden.totals.overall.closingQty, null);
        const partial = await getTurnoverReport({ ...sample, sku: "excluded-store" }, reader);
        assert.equal(partial.rows[0]!.periodSales.quantity, 0);
        assert.equal(partial.rows[0]!.closingQty, 9);
        assert.notEqual(partial.rows[0]!.idleStock, true);
        const purchaseWithoutStoreRow = await getTurnoverReport({ ...sample, search: "Idle evidence other-store" }, reader);
        assert.equal(purchaseWithoutStoreRow.rows[0]!.closingQty, 5);
        assert.notEqual(purchaseWithoutStoreRow.rows[0]!.idleStock, true, "A purchase counts even without a stock/sales row at its store");
        const category = await getTurnoverReport({ ...request, store: ["s1","s2"], groupBy: "category", search: "Idle evidence other-store" }, reader);
        assert.notEqual(category.rows[0]!.idleStock, true, "A merchandise status must not assert inactivity for an entire category");
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values ('2026-08-04','w2','idle','',-5)`);
        const netZero = await getTurnoverReport({ ...sample, sku: "idle", includeIncomplete: false }, reader);
        assert.equal(netZero.rows.length, 0, "Opposing balances leave no idle stock across these stores");
        await tx.$executeRawUnsafe(`update pg_temp.accumulation_register_tovary_na_skladah_balance set kolichestvo_balance=-2
          where sklad_key='w2' and nomenklatura_key='idle'`);
        const netPositive = await getTurnoverReport({ ...sample, sku: "idle", includeIncomplete: false }, reader);
        assert.equal(netPositive.rows[0]!.closingQty, 3);
        assert.equal(netPositive.totals.overall.closingQty, 3);
        assert.equal(netPositive.rows[0]!.idleStock, true);
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'s1','idle','',10,1), ('2026-07-01',true,'s1','idle','offset',50,1)`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
          select day,'w1','idle','offset',-1 from generate_series('2026-08-01'::timestamp,'2026-08-04',interval '1 day') day`);
        const zeroMoney = await getTurnoverReport({ ...request, sku: "idle", mode: "money", includeIncomplete: false, excludeZero: true }, reader);
        assert.equal(zeroMoney.rows[0]!.closingQty, 4);
        assert.equal(zeroMoney.rows[0]!.closingCost, 0);
        assert.equal(zeroMoney.rows[0]!.idleStock, true);

        await tx.$executeRawUnsafe(`insert into document_chek_kkm values
          ('idle-unclosed','2026-08-02 13:00',false,true,'s1-old',null),
          ('idle-unassigned','2026-08-02 14:00',false,true,null,null),
          ('idle-unposted-check','2026-08-02',false,false,'s1',null),
          ('idle-deleted-check','2026-08-02',true,true,'s1',null),
          ('idle-later-check','2026-08-04',false,true,'s1',null)`);
        await tx.$executeRawUnsafe(`insert into document_chek_kkm_tovary values
          ('idle-unclosed','idle',null), ('idle-unassigned','excluded-store',null),
          ('idle-unposted-check','other-store',null), ('idle-deleted-check','other-store',null),
          ('idle-later-check','other-store',null)`);
        const mixedShift = await getTurnoverReport({ ...request, warehouse: "w1" }, reader);
        for (const sku of ["idle", "excluded-store"]) {
          const row = mixedShift.rows.find((candidate) => candidate.sku === sku)!;
          assert.equal(row.periodSales.quantity, 0, "The retail report remains the only source of reported sales");
          assert.notEqual(row.idleStock, true, "A posted cheque line vetoes inactivity, even when its warehouse is unknown");
        }
        assert.equal(mixedShift.rows.find((row) => row.sku === "other-store")!.idleStock, true);

        await tx.$executeRawUnsafe(`delete from document_otchet_o_roznichnyh_prodazhah where ref_key='rr-s1-2026-08-02'`);
        const openShift = await getTurnoverReport({ ...request, sku: "idle" }, reader);
        assert.equal(openShift.rows[0]!.periodSales.quantity, null);
        assert.notEqual(openShift.rows[0]!.idleStock, true);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint idle_stock_activity");
        await tx.$executeRawUnsafe("release savepoint idle_stock_activity");
      }
    });
    await t.test("an open period is analysed through the last certified day and says so", async () => {
      const ready = (through: string) => async () => ({
        status: "ready" as const, from: "2026-06-01", toExclusive: through, completedJobs: 1, totalJobs: 1,
        databaseBytes: 1, pauseAtBytes: 12_000_000_000, binding: "turnover-open-period",
        sources: ["document_otchet_o_roznichnyh_prodazhah", "document_chek_kkm", "accumulation_register_tovary_na_skladah_balance"]
          .map((table) => ({ table, status: "verified" as const, verifiedThrough: through })),
        coverageSources: [], returnPriceIntervals: []
      });
      // Route-validated month requests must not turn the default comparison into an explicit one.
      for (const profile of ["sample", "summary"] as const) {
        const query = turnoverQuerySchema.parse({ ...params, to: "2026-08-31", sku: "i1", profile, sort: "name", mode: "quantity", includeIncomplete: false });
        const open = await getTurnoverReport(query, ready("2026-08-04"));
        assert.equal(open.params.to, "2026-08-04");
        assert.equal(open.coverage.requestedTo, "2026-08-31");
        assert.deepEqual(open.comparison, { from: "2026-07-29", to: "2026-08-01", days: 3 });
        assert.equal(open.rows[0]!.periodSales.quantity, 3);
        assert.ok(open.warnings.some((warning) => /Период сокращён до последнего загруженного/.test(warning)));
        const detail = await getTurnoverRow({ ...query, auditGroup: open.rows[0]!.key }, ready("2026-08-04"));
        assert.deepEqual(detail.row.daily.map(day => day.date), ["2026-08-01", "2026-08-02", "2026-08-03"]);
      }
      const explicit = turnoverQuerySchema.parse({ ...params, to: "2026-08-31", sku: "i1", comparisonFrom: "2026-07-02", comparisonTo: "2026-08-01" });
      const compared = await getTurnoverReport(explicit, ready("2026-08-04"));
      assert.equal(compared.params.to, "2026-08-31");
      assert.equal(compared.coverage.requestedTo, null);
      assert.deepEqual(compared.comparison, { from: "2026-07-02", to: "2026-08-01", days: 30 });
      // Without a ready ledger, or when nothing would remain, the request is analysed as asked.
      const asked = await getTurnoverReport({ ...params, to: "2026-08-31", sku: "i1" });
      assert.equal(asked.params.to, "2026-08-31");
      assert.equal(asked.coverage.requestedTo, null);
      const tooShort = await getTurnoverReport({ ...params, from: "2026-08-03", to: "2026-08-31", profile: "sample", sku: "i1" }, ready("2026-08-04"));
      assert.equal(tooShort.params.to, "2026-08-31");
      const shopTooShort = await getTurnoverReport({ ...params, from: "2026-08-03", to: "2026-08-31", profile: "summary", sort: "name", sku: "i1" }, ready("2026-08-04"));
      assert.equal(shopTooShort.params.to, "2026-08-31");
    });
    await t.test("sample reports consolidate each SKU across shops and warehouses and recompute turnover", async () => {
      await tx.$executeRawUnsafe("savepoint consolidated_sample");
      try {
        await tx.$executeRawUnsafe("insert into catalog_sklady values ('w1-extra','Second warehouse in One','s1')");
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
          ('2026-08-01','w1-extra','i1','',1), ('2026-08-02','w1-extra','i1','',2),
          ('2026-08-03','w1-extra','i1','',4), ('2026-08-04','w1-extra','i1','',6),
          ('2026-08-01','w2','i1','',30), ('2026-08-02','w2','i1','',40),
          ('2026-08-03','w2','i1','',50)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-08-01','i1','','w1-extra',1,100),
          ('rr-s1-2026-08-02','i1','','w1-extra',2,200),
          ('rr-s2-2026-08-01','i1','','w2',10,1000)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
          ('rr-s2-2026-08-02','i1','','w2',2,200)`);
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'s2','i1','',3,1)`);
        const request = { from: params.from, to: params.to, profile: "sample" as const, sku: "i1", includeIncomplete: true };
        const consolidated = await getTurnoverReport(request);
        assert.deepEqual(consolidated.rows.map((row) => row.sku), ["i1"]);
        const total = consolidated.rows[0]!;
        assert.equal(total.article, "A1");
        assert.equal(total.openingQty, 41);
        assert.equal(total.closingQty, 42);
        assert.deepEqual(total.daily.map((day) => day.quantity), [54, 62, 42]);
        // The first closing uses store One's old price 10; later closings use 20.
        assert.deepEqual(total.daily.map((day) => day.stockCost), [260, 390, 500]);
        assert.equal(total.averageQty, 55);
        assert.equal(total.averageCost, 385);
        assert.equal(total.periodSales.quantity, 14);
        assert.equal(total.periodSales.cost, 64);
        assert.equal(total.turnoverQty, 14 / 55);
        assert.equal(total.turnoverCost, 64 / 385);
        assert.equal(total.turnoverQtyDays, 3 / (14 / 55));
        assert.equal(consolidated.totals.overall.closingQty, 42);
        assert.equal(consolidated.totals.overall.periodSales.quantity, 14);
        const oneShop = await getTurnoverReport({ ...request, store: ["s1"] });
        assert.deepEqual(oneShop.rows[0]!.daily.map((day) => day.quantity), [14, 12, 22]);
        assert.equal(oneShop.rows[0]!.periodSales.quantity, 6);
        assert.equal(oneShop.rows[0]!.periodSales.cost, 40);
        assert.equal(oneShop.totals.overall.closingQty, 22);
        assert.equal(oneShop.totals.overall.periodSales.quantity, 6);
        const oneWarehouse = await getTurnoverReport({ ...request, warehouse: "w1" });
        assert.deepEqual(oneWarehouse.rows[0]!.daily.map((day) => day.quantity), [12, 8, 16]);
        assert.equal(oneWarehouse.rows[0]!.periodSales.quantity, 3);
        assert.equal(oneWarehouse.rows[0]!.periodSales.cost, 10);
        assert.equal(oneWarehouse.totals.overall.closingQty, 16);
        assert.equal(oneWarehouse.totals.overall.periodSales.quantity, 3);
        const detail = await getTurnoverRow({ ...request, auditGroup: total.key });
        assert.equal(detail.row.periodSales.quantity, 14);
        assert.deepEqual(detail.row.daily.map((day) => day.quantity), [54, 62, 42]);
        await assert.rejects(getTurnoverRow({ ...request, sku: "i2", auditGroup: total.key }), /Строка/);
        const otherProducts = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", includeIncomplete: true });
        assert.equal(otherProducts.rows.filter((row) => row.sku === "i1").length, 1);
        assert.equal(otherProducts.rows.find((row) => row.sku === "i2")!.closingQty, 5);
        assert.equal(otherProducts.rows.find((row) => row.sku === "i3")!.closingQty, 7);
        assert.deepEqual(["i1", "i2"].map(sku => otherProducts.rows.find(row => row.sku === sku)!.unit), ["шт", "шт"]);
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-08-02',true,'s2','i1','',0,2)`);
        const missingCost = (await getTurnoverReport(request)).rows[0]!;
        assert.equal(missingCost.periodSales.quantity, 14);
        assert.equal(missingCost.periodSales.cost, null);
        assert.equal(missingCost.averageCost, null);
        assert.equal(missingCost.turnoverCost, null);
        await tx.$executeRawUnsafe("delete from accumulation_register_tovary_na_skladah_balance where balance_period='2026-08-03'");
        const missingStock = (await getTurnoverReport(request)).rows[0]!;
        assert.deepEqual(missingStock.daily.map((day) => day.quantity), [54, null, 42]);
        assert.equal(missingStock.averageQty, null);
        assert.equal(missingStock.turnoverQty, null);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint consolidated_sample");
        await tx.$executeRawUnsafe("release savepoint consolidated_sample");
      }
    });
    await t.test("consolidated SKU details do not add shops absent from the original population", async () => {
      await tx.$executeRawUnsafe("insert into catalog_magaziny values ('office','Office without retail history')");
      try {
        const request = { from: params.from, to: params.to, profile: "sample" as const, search: "Item One", includeIncomplete: true };
        const sample = await getTurnoverReport(request);
        assert.deepEqual(sample.rows.map((row) => row.sku), ["i1"]);
        assert.equal(sample.rows[0]!.periodSales.quantity, 3);
        const detail = await getTurnoverRow({ ...request, auditGroup: sample.rows[0]!.key });
        assert.equal(detail.row.periodSales.quantity, 3);
        assert.deepEqual(detail.row.daily.map((day) => day.quantity), [12, 8, 36]);
      } finally {
        await tx.$executeRawUnsafe("delete from catalog_magaziny where ref_key='office'");
      }
    });
    await t.test("physical stores merge duplicate legal entities, exclude offices by default and keep SKU/search populations equal", async () => {
      await tx.$executeRawUnsafe("savepoint physical_scope");
      try {
        await tx.$executeRawUnsafe(`insert into catalog_magaziny values
          ('d1','ИП One г.Тест ул.Мира 1'), ('d2','ИП Two г.Тест ул.Мира 1'), ('office2','Офис Тест')`);
        await tx.$executeRawUnsafe(`insert into catalog_sklady values
          ('dw1','Склад d1','d1'), ('dw2','Склад d2','d2'), ('ow','Офисный склад','office2'),
          ('unused','Караганда Пивоварня - не использовать','d1')`);
        await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values
          ('office-item','Office Only','folder',false,null,'OFF','0ff1ce',null,'u1')`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
          ('rd1-2026-08-01','2026-08-01','d1',false,true),
          ('rd1-2026-08-02','2026-08-02','d1',false,true),
          ('rd1-2026-08-03','2026-08-03','d1',false,true)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rd1-2026-08-01','i1','','dw1',2,200),
          ('rd1-2026-08-02','i1','','dw1',4,400),
          ('rd1-2026-08-03','i1','','dw1',3,300)`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
          ('2026-08-01','dw1','i1','',10), ('2026-08-02','dw1','i1','',12),
          ('2026-08-03','dw1','i1','',8), ('2026-08-04','dw1','i1','',16),
          ('2026-08-01','dw2','i1','',20), ('2026-08-02','dw2','i1','',24),
          ('2026-08-03','dw2','i1','',16), ('2026-08-04','dw2','i1','',32),
          ('2026-08-01','ow','office-item','',5), ('2026-08-04','ow','office-item','',5)`);
        const options = await getTurnoverOptions();
        const physical = options.stores.find((store) => store.name === "г.Тест ул.Мира 1")!;
        assert.ok(physical);
        assert.equal(options.stores.filter((store) => store.name.includes("г.Тест")).length, 1);
        assert.equal(options.stores.some((store) => store.name === "Офис Тест"), false);
        assert.equal(options.warehouses.some((warehouse) => warehouse.key === "dw1" && warehouse.storeKey === physical.key), true);
        assert.equal(options.warehouses.some((warehouse) => warehouse.key === "unused"), false);
        const merged = await getTurnoverReport({ from: params.from, to: params.to, store: [physical.key], profile: "sample", mode: "quantity", includeIncomplete: true });
        assert.deepEqual(merged.rows.map((row) => row.sku), ["i1"]);
        const row = merged.rows[0]!;
        assert.equal(row.storeName, "г.Тест ул.Мира 1");
        assert.equal(row.openingQty, 30);
        assert.equal(row.closingQty, 48);
        assert.deepEqual(row.daily.map((day) => day.quantity), [36, 24, 48]);
        assert.equal(row.periodSales.quantity, 9);
        assert.equal(row.averageQty, 33);
        assert.equal(row.turnoverQty, 9 / 33);
        assert.equal(row.turnoverQtyDays, 11);
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'d1','i1','',10,1), ('2026-08-02 12:00',true,'d1','i1','',20,2)`);
        await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti values
          ('cost-d2','2026-07-01','d2',false,true), ('cost-d2-next','2026-08-03','d2',false,true),
          ('cost-global','2026-08-03',null,false,true)`);
        await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti_tovary values
          ('cost-d2',1,'i1','',30), ('cost-d2-next',1,'i1','',40), ('cost-global',1,'i1','',1)`);
        const preview = await getTurnoverPreview({ from: params.from, to: params.to, store: [physical.key], profile: "sample", mode: "quantity" });
        assert.deepEqual(preview.rows.map(row => row.sku), ["i1"]);
        const valued = preview.rows[0]!;
        assert.deepEqual(valued.daily.map(day => day.stockCost), [840, 640, 1600],
          "the legal entity with stock only must contribute at its own cost, not the seller's price");
        assert.equal(valued.averageCost, 930);
        assert.equal(valued.periodSales.cost, 120);
        assert.equal(valued.turnoverCostDays, 23.25);
        const retailOnly = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", search: "Office Only", includeIncomplete: true });
        assert.equal(retailOnly.rows.length, 0);
        const withOffice = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", search: "Office Only", storeScope: "all", includeIncomplete: true });
        assert.equal(withOffice.rows.length, 1);
        assert.equal(withOffice.rows[0]!.closingQty, 5);
        assert.equal(withOffice.rows[0]!.periodSales.quantity, null);
        const exactSku = await getTurnoverReport({ ...params, profile: "sample", mode: "quantity", sku: "i1" });
        const search = await getTurnoverReport({ ...params, profile: "sample", mode: "quantity", search: "Item One" });
        assert.equal(exactSku.rows.length, 1);
        assert.equal(search.rows.length, 1);
        assert.equal(exactSku.rows[0]!.periodSales.quantity, search.rows[0]!.periodSales.quantity);
        assert.deepEqual(exactSku.rows[0]!.daily, search.rows[0]!.daily);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint physical_scope");
        await tx.$executeRawUnsafe("release savepoint physical_scope");
      }
    });
    await t.test("zero filter removes only rows zero every day, keeping null and stock-only rows", async () => {
      await tx.$executeRawUnsafe("savepoint zero_filter");
      try {
        await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values
          ('zero-item','Zero Item','folder',false,null,'Z','ZERO',null,'u1')`);
        await tx.$executeRawUnsafe("insert into document_otchet_o_roznichnyh_prodazhah_tovary values ('rr-s1-2026-08-01','zero-item','','w1',0,0)");
        const visible = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", mode: "quantity", search: "Zero Item", includeIncomplete: true });
        assert.equal(visible.rows.length, 1);
        assert.equal(visible.rows[0]!.periodSales.quantity, 0);
        const hidden = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", mode: "quantity", search: "Zero Item", excludeZero: true, includeIncomplete: true });
        assert.equal(hidden.rows.length, 0);
        assert.equal(visible.totals.overall.periodSales.quantity, 0);
        assert.equal(hidden.totals.overall.periodSales.quantity, null);
        assert.deepEqual(hidden.totals.byUnit, []);
        const hiddenMoney = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", mode: "money", search: "Zero Item", excludeZero: true, includeIncomplete: true });
        assert.equal(hiddenMoney.rows.length, 0);
        const stockOnly = await getTurnoverReport({ from: params.from, to: params.to, profile: "sample", mode: "quantity", search: "Litres", excludeZero: true, includeIncomplete: true });
        assert.equal(stockOnly.rows.length, 1);
        assert.equal(stockOnly.rows[0]!.closingQty, 7);
        const missing = await getTurnoverReport({ from: "2026-05-20", to: "2026-05-23", profile: "sample", mode: "quantity", sku: "i1", store: ["s1"], excludeZero: true, includeIncomplete: true });
        assert.equal(missing.rows.length, 1);
        assert.equal(missing.rows[0]!.daily.every((day) => day.quantity === null), true);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint zero_filter");
        await tx.$executeRawUnsafe("release savepoint zero_filter");
      }
    });
  });
});
