import assert from "node:assert/strict";
import { test } from "node:test";
import { norms, withTurnoverFixture } from "./turnover-integration-fixture.js";

test("turnover source boundaries retain historical daily cost, returns, gaps, units and net transit", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async (t) => {
  await withTurnoverFixture(t, async ({
    tx, params, report, item, turnover, getTurnoverOptions, turnoverQuerySchema, priceSourceEvidence, readFixture,
    getTurnoverReport, getTurnoverPreview, getTurnoverRow, recordQueries }) => {
    await t.test("an assortment Boolean is never interpreted as a numeric stock minimum", async () => {
      await tx.$executeRawUnsafe("alter table catalog_nomenklatura add column normativnyy_zapas boolean");
      await tx.$executeRawUnsafe("update catalog_nomenklatura set normativnyy_zapas=true where ref_key='i1'");
      const smallTarget = await getTurnoverReport({ ...params, norms: { defaults: { ...norms, targetDays: 0.1 }, categories: {} } });
      const excess = smallTarget.rows.find((row) => row.sku === "i1")!.excessQty!;
      assert.ok(Math.abs(excess - 15.978571428571428) < 1e-10, `Unexpected excess from a Boolean flag: ${excess}`);
    });
    await t.test("different unit references sharing a suffix never merge daily quantities", async () => {
      const firstUnit = "11111111-1111-1111-1111-18c04d810b1b";
      const secondUnit = "22222222-2222-2222-2222-18c04d810b1b";
      await tx.$executeRawUnsafe("update catalog_bazovye_edinitsy_izmereniya set ref_key=$1 where ref_key='u1'", firstUnit);
      await tx.$executeRawUnsafe("update catalog_bazovye_edinitsy_izmereniya set ref_key=$1 where ref_key='u2'", secondUnit);
      await tx.$executeRawUnsafe("update catalog_nomenklatura set edinitsa_izmereniya_key=$1 where edinitsa_izmereniya_key='u1'", firstUnit);
      await tx.$executeRawUnsafe("update catalog_nomenklatura set edinitsa_izmereniya_key=$1 where edinitsa_izmereniya_key='u2'", secondUnit);
      const units = await getTurnoverReport(params);
      assert.equal(units.daily.filter((day) => day.date === "2026-08-03").length, 3);
      const lastDay = units.daily.filter(day => day.date === "2026-08-03");
      assert.equal(new Set(lastDay.map(day => day.unitKey)).size, 3);
      assert.deepEqual(lastDay.map(day => day.unit).sort(), ["л", "шт", "шт"]);
    });
    await t.test("SKU filtering preserves warehouse-derived store day coverage", async () => {
      await tx.$executeRawUnsafe("insert into catalog_magaziny values ('s3','Warehouse-derived store')");
      await tx.$executeRawUnsafe("insert into catalog_sklady values ('w3','Third warehouse','s3')");
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah
        select 'blank-' || day::date, day, '', false, true
        from generate_series('2026-08-01'::timestamp,'2026-08-03'::timestamp,interval '1 day') day`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary
        select 'blank-' || day::date,'i1','','w3',1,100
        from generate_series('2026-08-01'::timestamp,'2026-08-03'::timestamp,interval '1 day') day`);
      await tx.$executeRawUnsafe("insert into accumulation_register_tovary_na_skladah_balance values ('2026-08-04','w3','i2','',5)");
      const broad = await getTurnoverReport({ ...params, store: ["s3"] });
      const selected = await getTurnoverReport({ ...params, store: ["s3"], sku: "i2" });
      assert.equal(broad.rows.find((row) => row.sku === "i2")!.periodSales.quantity, 0);
      assert.equal(selected.rows.find((row) => row.sku === "i2")!.periodSales.quantity, 0);
    });
    await t.test("summary profile skips costs, barcodes and unused daily transport", async () => {
      const summary = await getTurnoverReport({ ...params, profile: "summary", mode: "quantity" });
      assert.ok(summary.rows.length > 0);
      assert.equal(summary.rows.every((row) => row.barcodes.length === 0), true,
        JSON.stringify(summary.rows.filter((row) => row.barcodes.length > 0).map((row) => ({ sku: row.sku, barcodes: row.barcodes }))));
      assert.equal(summary.rows.every((row) => row.openingCost === null && row.closingCost === null), true,
        JSON.stringify(summary.rows.filter((row) => row.openingCost !== null || row.closingCost !== null)
          .map((row) => ({ sku: row.sku, openingCost: row.openingCost, closingCost: row.closingCost }))));
      assert.equal(summary.rows.every((row) => row.windows.length === 1 && row.windows[0]!.days === 14), true,
        JSON.stringify(summary.rows.map((row) => row.windows.map((window) => window.days))));
      assert.equal(summary.daily.length, 0);
      const searched = await getTurnoverReport({ ...params, profile: "summary", search: "Litres" });
      assert.deepEqual(searched.rows.map((row) => row.sku), ["i3"]);
      const fullSearch = await getTurnoverReport({ ...params, profile: "full", search: "Litres" });
      assert.deepEqual(fullSearch.rows.map((row) => row.sku), ["i3"]);
      const byDay = await getTurnoverReport({ ...params, profile: "summary", groupBy: "day" });
      assert.ok(byDay.daily.length > 0);
    });
    await t.test("sample profile retains daily rows and requires the example layout", async () => {
      const sample = await getTurnoverReport({ ...params, profile: "sample", mode: "quantity" });
      assert.ok(sample.rows.length > 0);
      assert.equal(sample.rows.every((row) => row.daily.length === 3), true);
      assert.equal(sample.rows.every((row) => row.barcodes.length === 0), true);
      const valued = sample.rows.find(row => row.sku === "i1")!;
      assert.equal(valued.openingCost, 100);
      assert.equal(valued.closingCost, 320);
      assert.equal(valued.periodSales.cost, 10);
      assert.equal(sample.daily.length, 0);
      assert.equal(turnoverQuerySchema.safeParse({ ...params, profile: "sample", groupBy: "store" }).success, false);
      assert.equal(turnoverQuerySchema.safeParse({ ...params, profile: "sample", to: "2026-08-02" }).success, false);
    });
    await t.test("fast options expose stores, warehouses and folder categories", async () => {
      const options = await getTurnoverOptions();
      const one = options.stores.find((store) => store.name === "One")!;
      assert.ok(one);
      assert.ok(options.warehouses.some((warehouse) => warehouse.key === "w1" && warehouse.storeKey === one.key));
      assert.ok(options.categories.some((category) => category.key === "folder"));
    });
    await tx.$executeRawUnsafe("insert into catalog_nomenklatura (ref_key,description,parent_key,is_folder) values ('child','Child Group','folder',true)");
    await tx.$executeRawUnsafe("update catalog_nomenklatura set parent_key='child' where ref_key='i1'");
    const inheritedPolicy = {
      defaults: norms,
      categories: { folder: { staleDays: 10, criticalStaleDays: 20 }, child: { criticalStaleDays: 25 } }
    };
    assert.equal(turnoverQuerySchema.safeParse({ ...params, norms: inheritedPolicy }).success, true);
    const inherited = await getTurnoverReport({ ...params, norms: inheritedPolicy });
    assert.equal(inherited.rows.find((row) => row.sku === "i1")!.periodSales.quantity, 3);
    assert.equal(inherited.rows.find((row) => row.sku === "i1")!.categoryKey, "child");
    assert.equal(inherited.rows.find((row) => row.sku === "i1")!.rootGroupKey, "folder");
    assert.equal(inherited.rows.find((row) => row.sku === "i1")!.rootGroupName, "Group");
    const inheritedSample = await getTurnoverReport({ ...params, norms: inheritedPolicy, profile: "sample" });
    assert.equal(inheritedSample.rows.find((row) => row.sku === "i1")!.rootGroupKey, "folder");
    assert.equal(inheritedSample.rows.find((row) => row.sku === "i1")!.categoryKey, "child");
    assert.equal(inheritedSample.rows.find((row) => row.sku === "i1")!.periodSales.quantity, 3);
    await t.test("name order groups roots and stores independently of turnover without changing the population or totals", async () => {
      await tx.$executeRawUnsafe("savepoint presentation_order");
      try {
        await tx.$executeRawUnsafe("update catalog_nomenklatura set description=case ref_key when 'i1' then 'Сортировка Я' else 'Сортировка А' end where ref_key in ('i1','i2')");
        await tx.$executeRawUnsafe("update catalog_magaziny set description=case ref_key when 's1' then 'Я магазин' else 'А магазин' end");
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
          ('2026-08-01','w2','i2','',10), ('2026-08-02','w2','i2','',10),
          ('2026-08-03','w2','i2','',10), ('2026-08-04','w2','i2','',10)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-08-01','i2','','w1',100,1000), ('rr-s2-2026-08-01','i2','','w2',100,1000)`);
        for (const profile of ["sample", "summary", "full"] as const) {
          const request = { from: params.from, to: params.to, mode: "both" as const, profile, search: "Сортировка", includeIncomplete: true };
          const metrics = await getTurnoverReport(request);
          const ordered = await getTurnoverReport({ ...request, sort: "name" });
          if (profile === "summary") {
            assert.ok(ordered.rows.every(row => row.daily.length === 3));
            assert.equal(ordered.totals.overall.daily.length, 3);
            assert.deepEqual({
              ...ordered.totals, overall: { ...ordered.totals.overall, daily: [] },
              byStore: [],
              byUnit: ordered.totals.byUnit.map(total => ({ ...total, daily: [] }))
            }, metrics.totals);
          } else assert.deepEqual(ordered.totals, metrics.totals);
          assert.deepEqual(new Set(ordered.rows.map(row => row.key)), new Set(metrics.rows.map(row => row.key)));
          assert.ok(ordered.rows.every(row => row.rootGroupKey === "folder" && row.rootGroupName === "Group"));
          if (profile === "sample") {
            assert.deepEqual(ordered.rows.map(row => row.name), ["Сортировка А", "Сортировка Я"]);
            assert.ok(ordered.rows[0]!.turnoverQty! > ordered.rows[1]!.turnoverQty!);
          } else {
            assert.deepEqual(ordered.rows.map(row => [row.storeName, row.name]), [
              ["А магазин", "Сортировка А"], ["А магазин", "Сортировка Я"],
              ["Я магазин", "Сортировка А"], ["Я магазин", "Сортировка Я"]
            ]);
          }
        }
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint presentation_order");
        await tx.$executeRawUnsafe("release savepoint presentation_order");
      }
    });
    await t.test("multiple categories union folder descendants and product groups without duplicating sales", async () => {
      await tx.$executeRawUnsafe("insert into catalog_tovarnye_gruppy (ref_key,description) values ('g2','Second product group')");
      await tx.$executeRawUnsafe("update catalog_nomenklatura set tovarnaya_gruppa_key='g2' where ref_key='i2'");
      try {
        const selection = { ...params, category: ["child", "g2"] };
        const selected = await getTurnoverReport(selection);
        assert.deepEqual(selected.rows.map((row) => row.sku).sort(), ["i1", "i2"]);
        assert.equal(selected.rows.find((row) => row.sku === "i1")!.periodSales.quantity, 3);
        assert.equal(selected.rows.find((row) => row.sku === "i1")!.periodSales.cost, 10);
        const overlap = await getTurnoverReport({ ...params, category: ["folder", "child", "folder"] });
        assert.equal(selected.totals.overall.closingQty, 21);
        assert.equal(selected.totals.overall.periodSales.revenue, 300);
        assert.deepEqual(overlap.rows.map((row) => row.sku).sort(), ["i1", "i2", "i3", "i4", "i5"]);
        assert.equal(overlap.rows.find((row) => row.sku === "i1")!.periodSales.quantity, 3);
        const unrestricted = await getTurnoverReport({ ...params, category: [] });
        assert.deepEqual(unrestricted.rows.map((row) => row.sku).sort(), ["i1", "i2", "i3", "i4", "i5"]);
        const single = await getTurnoverReport({ ...params, category: ["child"] });
        assert.deepEqual(single.rows.map((row) => row.sku), ["i1"]);
        assert.equal(single.totals.overall.closingQty, 16);
        assert.equal(single.totals.overall.periodSales.quantity, 3);
        const detail = await getTurnoverRow({ ...selection, auditGroup: item.key });
        assert.equal(detail.row.sku, "i1");
        await assert.rejects(getTurnoverRow({ ...params, category: ["g2"], auditGroup: item.key }), /Строка/);
        assert.deepEqual(turnoverQuerySchema.parse({ ...params, category: ["g2", "child", "g2"] }).category, ["child", "g2"]);
        assert.deepEqual(turnoverQuerySchema.parse({ ...params, category: "child" }).category, ["child"]);
        assert.deepEqual(turnoverQuerySchema.parse({ ...params, category: [" g2 ", "child", "g2"] }).category, ["child", "g2"]);
        assert.deepEqual(turnoverQuerySchema.parse({ ...params, category: [] }).category, []);
        assert.deepEqual(turnoverQuerySchema.parse(params).category, []);
      } finally {
        await tx.$executeRawUnsafe("update catalog_nomenklatura set tovarnaya_gruppa_key=null where ref_key='i2'");
        await tx.$executeRawUnsafe("delete from catalog_tovarnye_gruppy where ref_key='g2'");
      }
    });
    await t.test("unknown categories union with folder selections without widening exact SKU filters", async () => {
      await tx.$executeRawUnsafe("update catalog_nomenklatura set parent_key='00000000-0000-0000-0000-000000000000' where ref_key='i2'");
      try {
        const unknown = await getTurnoverReport({ ...params, category: ["__unknown__"] });
        assert.deepEqual(unknown.rows.map((row) => row.sku), ["i2"]);
        const selected = await getTurnoverReport({ ...params, category: ["child", "__unknown__"] });
        assert.deepEqual(selected.rows.map((row) => row.sku).sort(), ["i1", "i2"]);
        assert.equal(selected.rows.find((row) => row.sku === "i1")!.periodSales.quantity, 3);
        assert.equal((await getTurnoverReport({ ...params, category: ["__unknown__"], sku: "i1" })).rows.length, 0);
        await assert.rejects(getTurnoverRow({ ...params, category: ["__unknown__"], auditGroup: item.key }), /Строка/);
      } finally {
        await tx.$executeRawUnsafe("update catalog_nomenklatura set parent_key='folder' where ref_key='i2'");
      }
    });
    await t.test("real category trees keep homonyms distinct and exclude nested branches from every turnover population", async () => {
      await tx.$executeRawUnsafe("savepoint turnover_catalog_scope");
      try {
        const before = await getTurnoverReport(params);
        await tx.$executeRawUnsafe("insert into catalog_bazovye_edinitsy_izmereniya values ('scope-unit','шт','Штука')");
        await tx.$executeRawUnsafe(`insert into catalog_nomenklatura (ref_key,description,parent_key,is_folder,tovarnaya_gruppa_key,edinitsa_izmereniya_key) values
          ('outer','Напитки','',true,null,null),
          ('kept','Соки','outer',true,null,null),
          ('separate','Соки','00000000-0000-0000-0000-000000000000',true,null,null),
          ('cycle-a','Цикл А','cycle-b',true,null,null),
          ('cycle-b','Цикл Б','cycle-a',true,null,null),
          ('bar','Бар','outer',true,null,null),
          ('bar-child','Соки','bar',true,null,null),
          ('bar-grandchild','Холодные','bar-child',true,null,null),
          ('household','Хоз. товары и расходники',null,true,null,null),
          ('kitchen','ЕДА (КУХНЯ)','kitchen-child',true,null,null),
          ('kitchen-child','Полуфабрикаты','kitchen',true,null,null),
          ('bar-item','Другой напиток','bar-grandchild',false,'group-safe-child','scope-unit'),
          ('household-item','Прочий товар','household',false,null,'scope-unit'),
          ('kitchen-item','Горячее','kitchen-child',false,null,'scope-unit'),
          ('group-item','Другой товар','separate',false,'group-blocked-child','scope-unit'),
          ('container','Красный белый 20х44мм контейнер','kept',false,null,'scope-unit'),
          ('juice','Сок с трубочкой','kept',false,'group-safe-child','scope-unit'),
          ('other-juice','Сок другой','separate',false,null,'scope-unit'),
          ('cycle-item','Чай','cycle-b',false,null,'scope-unit')`);
        await tx.$executeRawUnsafe(`insert into catalog_tovarnye_gruppy values
          ('group-safe','Напитки',null),
          ('group-safe-child','Соки','group-safe'),
          ('group-blocked','ЕДА (КУХНЯ)',null),
          ('group-blocked-child','Соки','group-blocked')`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
          select '2026-08-04'::timestamp,'w1',sku,'',qty from (values
            ('bar-item',100),('household-item',100),('kitchen-item',100),('group-item',100),('container',100),
            ('juice',4),('other-juice',5),('cycle-item',6)) items(sku,qty)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary
          select 'rr-s1-2026-08-02',sku,'','w1',qty,qty * 10 from (values
            ('bar-item',100),('household-item',100),('kitchen-item',100),('group-item',100),('container',100),
            ('juice',2),('other-juice',3),('cycle-item',1)) items(sku,qty)`);
        const report = await getTurnoverReport(params);
        const directory = await getTurnoverOptions();
        for (const { categories } of [report.options, directory]) {
          const byKey = new Map(categories.map(option => [option.key, option]));
          for (const key of ["bar", "bar-child", "bar-grandchild", "household", "kitchen", "kitchen-child", "group-blocked", "group-blocked-child"]) {
            assert.equal(byKey.has(key), false, key);
          }
          for (const [key, parent] of [["kept", "outer"], ["group-safe-child", "group-safe"], ["separate", null], ["cycle-a", null], ["cycle-b", null]] as const) {
            assert.ok(byKey.has(key), key);
            assert.equal(byKey.get(key)?.parentKey ?? null, parent, key);
          }
          assert.deepEqual(categories.filter(({ name }) => name === "Соки").map(({ key }) => key).sort(), ["group-safe-child", "kept", "separate"]);
        }
        for (const sku of ["bar-item", "household-item", "kitchen-item", "group-item", "container"]) {
          assert.equal(report.options.skus.some(option => option.key === sku), false, sku);
          assert.equal(report.rows.some(row => row.sku === sku), false, sku);
        }
        assert.equal(report.totals.overall.periodSales.revenue, before.totals.overall.periodSales.revenue! + 60);
        assert.equal(report.summary.skuCount, before.summary.skuCount + 3);
        const daily = await getTurnoverReport({ ...params, groupBy: "day" });
        assert.equal(daily.daily.find(day => day.date === "2026-08-02" && day.unitKey === "scope-unit")?.revenue, 60);
        for (const category of ["outer", "group-safe", "kept"]) {
          const result = await getTurnoverReport({ ...params, category: [category, "bar-grandchild"] });
          assert.deepEqual(result.rows.map(row => row.sku), ["juice"], category);
          assert.equal(result.totals.overall.closingQty, 4);
        }
        const other = await getTurnoverReport({ ...params, category: "separate" });
        assert.deepEqual(other.rows.map(row => row.sku), ["other-juice"]);
        const cycle = await getTurnoverReport({ ...params, category: "cycle-a" });
        assert.deepEqual(cycle.rows, [], "flattened category A does not include the separate displayed root B");
        const ownCycle = await getTurnoverReport({ ...params, category: "cycle-b" });
        assert.deepEqual(ownCycle.rows.map(row => row.sku), ["cycle-item"]);
        assert.deepEqual((await getTurnoverReport({ ...params, category: ["group-blocked", "bar"] })).rows, []);
        assert.deepEqual((await getTurnoverPreview({ ...params, sku: "bar-item", category: "group-safe" })).rows, []);
        assert.deepEqual((await getTurnoverReport({ ...params, sku: "group-item" })).rows, []);
        assert.deepEqual((await getTurnoverReport({ ...params, search: "контейнер" })).rows, []);
        await assert.rejects(getTurnoverRow({ ...params, auditGroup: `key:s1\u0000bar-item/${params.from}/${params.to}` }), { statusCode: 404 });
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint turnover_catalog_scope");
        await tx.$executeRawUnsafe("release savepoint turnover_catalog_scope");
      }
    });
    await t.test("SKU row details retain cross-store transfer counterparties", async () => {
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary
        select 'rr-' || store || '-' || day::date,'i2','',warehouse,1,100
        from generate_series('2026-07-07'::timestamp,'2026-08-03'::timestamp,interval '1 day') day
        cross join (values('s1','w1'),('s2','w2')) stores(store,warehouse)`);
      await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
        select day,warehouse,'i2','',quantity
        from generate_series('2026-07-08'::timestamp,'2026-08-04'::timestamp,interval '1 day') day
        cross join (values('w1',100),('w2',1)) stores(warehouse,quantity)`);
      const network = await getTurnoverReport({ ...params, store: [] });
      const donor = network.rows.find((row) => row.sku === "i2" && row.storeKey === "key:s1")!;
      assert.ok(donor, JSON.stringify(network.rows.map((row) => ({ sku: row.sku, storeKey: row.storeKey, storeName: row.storeName }))));
      assert.equal(network.transfers.find((transfer) => transfer.sku === "i2")!.quantity, 29);
      const detail = await getTurnoverRow({ ...params, store: [], auditGroup: donor.key });
      assert.equal(detail.row.recommendations.some((recommendation) => recommendation.code === "transfer"), true);
    });
    await tx.$executeRawUnsafe("delete from accumulation_register_tovary_na_skladah_balance where balance_period='2026-08-03'");
    const gap = await getTurnoverReport(params);
    assert.deepEqual(gap.coverage.missingStockDates, ["2026-08-02"]);
    assert.equal(gap.rows.find((row) => row.sku === "i1")!.averageQty, null);
    await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
      ('2026-08-03',true,'s1','i1','',0,4)`);
    const noPrice = await getTurnoverReport(params);
    assert.equal(noPrice.rows.find((row) => row.sku === "i1")!.closingCost, null);
    await t.test("observed stock without a catalog card remains available in SKU details", async () => {
      await tx.$executeRawUnsafe("insert into accumulation_register_tovary_na_skladah_balance values ('2026-08-04','w1','orphan','',9)");
      const broad = await getTurnoverReport(params);
      const missingCard = broad.rows.find((row) => row.sku === "orphan")!;
      assert.equal(missingCard.closingQty, 9);
      const emptySelection = await getTurnoverReport({ ...params, category: [] });
      assert.equal(emptySelection.rows.find((row) => row.sku === "orphan")!.closingQty, 9);
      const detail = await getTurnoverRow({ ...params, auditGroup: missingCard.key });
      assert.equal(detail.row.key, missingCard.key);
      assert.equal(detail.row.closingQty, 9);
      assert.deepEqual(detail.row.daily.map((day) => day.quantity), [0, null, 9]);
      assert.equal((await getTurnoverReport({ ...params, sku: "orphan" })).rows[0]!.closingQty, 9);
      assert.equal((await getTurnoverReport({ ...params, category: [], sku: "orphan" })).rows[0]!.closingQty, 9);
      assert.equal((await getTurnoverRow({ ...params, category: [], auditGroup: missingCard.key })).row.closingQty, 9);
      assert.equal((await getTurnoverReport({ ...params, category: ["folder"], sku: "orphan" })).rows.length, 0);
      await assert.rejects(getTurnoverRow({ ...params, category: ["folder"], auditGroup: missingCard.key }), /Строка/);
      assert.equal((await getTurnoverReport({ ...params, sku: "folder" })).rows.length, 0);
    });
  });
});
