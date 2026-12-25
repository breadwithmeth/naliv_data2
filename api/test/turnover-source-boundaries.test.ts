import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedTurnoverPriceSources } from "./turnover-price-source-fixture.js";
import { withTurnoverFixture } from "./turnover-integration-fixture.js";

test("turnover source boundaries retain historical daily cost, returns, gaps, units and net transit", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async (t) => {
  await withTurnoverFixture(t, async ({
    tx, params, report, item, turnover, getTurnoverOptions, turnoverQuerySchema, priceSourceEvidence, readFixture,
    getTurnoverReport, getTurnoverPreview, getTurnoverRow, recordQueries }) => {
        assert.equal(item.openingQty, 10);
    assert.equal(item.closingQty, 16);
    assert.equal(item.averageQty, 11);
    assert.equal(item.periodSales.quantity, 3);
    assert.equal(item.periodSales.cost, 10);
    assert.equal(item.averageCost, 190);
    assert.equal(item.closingCost, 320);
    assert.equal(item.lastSaleDate, "2026-08-02");
    assert.equal(item.daysWithoutMovement, 1);
    assert.equal(item.openOrderQty, 7);
    assert.equal(item.nextDeliveryDate, "2026-08-06");
    assert.deepEqual(item.barcodes, ["460123"]);
    assert.equal(report.rows.find((row) => row.sku === "i2")!.closingCost, null);
    assert.equal(report.rows.every((row) => row.daily.length === 0), true);
    assert.equal(report.totals.overall.closingQty, null);
    assert.equal(report.totals.overall.closingCost, null);
    assert.equal(report.totals.overall.periodSales.revenue, 300);
    assert.deepEqual(report.totals.byUnit.map((total) => [total.unit, total.closingQty]), [["л", 7], ["шт", 21]]);
    assert.deepEqual(report.totals.overall.daily, []);
    await t.test("source-only facts survive batch boundaries without per-SKU price queries", async () => {
      await tx.$executeRawUnsafe("savepoint batch_boundary");
      try {
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
          select '2026-08-04'::timestamp, 'w2', 'orphan-' || i, '', 1 from generate_series(1,65) i`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary
          values ('rr-s1-2026-08-02','orphan-65','','w1',2,30)`);
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'s2','orphan-64','',11,1)`);
        const { result: network, counts } = await recordQueries(() =>
          getTurnoverReport({ ...params, store: [], profile: "sample" }));
        assert.equal(counts.priceDirectory, 1);
        assert.ok(counts.movements > 1 && counts.movements <= 3, JSON.stringify(counts));
        assert.equal(counts.prices, counts.movements, "one bounded price packet per movement batch");
        const unknown = network.rows.filter(row => row.sku?.startsWith("orphan-"));
        assert.equal(unknown.length, 65);
        const combined = unknown.find(row => row.sku === "orphan-65")!;
        assert.equal(combined.closingQty, 1);
        assert.equal(combined.periodSales.quantity, -2);
        assert.equal(combined.periodSales.revenue, -30);
        assert.equal(combined.closingCost, null);
        assert.equal(unknown.find(row => row.sku === "orphan-64")!.closingCost, 11);
        assert.equal(network.totals.overall.periodSales.revenue, 270);
        assert.equal(network.totals.overall.closingQty, null);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint batch_boundary");
        await tx.$executeRawUnsafe("release savepoint batch_boundary");
      }
    });
    await t.test("standard preview prices stock before midnight and signed sales at each retail report timestamp", async () => {
      const selection = { ...params, sku: "i1", profile: "summary" as const, sort: "name" as const, mode: "quantity" as const, includeIncomplete: false };
      await tx.$executeRawUnsafe("savepoint preview_sale_time");
      try {
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
          ('before-price','2026-08-02 11:59:59.999999','s1',false,true),
          ('at-price','2026-08-02 12:00','s1',false,true),
          ('after-price','2026-08-02 16:00','s1',false,true)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('before-price','i1','','w1',0.25,25), ('at-price','i1','','w1',0.5,50)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
          ('after-price','i1','','w1',0.125,12.5)`);
        const preview = await getTurnoverPreview(selection);
        const row = preview.rows[0]!;
        assert.deepEqual(row.daily.map(day => [day.stockCost, day.salesCost]), [[120, 20], [160, 40], [320, -40]]);
        assert.equal(row.averageCost, 190);
        assert.equal(row.periodSales.quantity, 3.625);
        assert.equal(row.periodSales.cost, 20);
        assert.equal(row.periodSales.revenue, 362.5);
        assert.equal(row.turnoverCostDays, 28.5);
        const detail = await getTurnoverRow({ ...selection, auditGroup: row.key });
        assert.equal(detail.row.averageCost, row.averageCost);
        assert.equal(detail.row.turnoverCostDays, row.turnoverCostDays);
        assert.deepEqual(detail.row.daily, row.daily);
        assert.ok(!preview.warnings.some(warning => warning.startsWith("Часть денежных показателей недоступна")));
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-08-03',true,'s1','i1','',0,4)`);
        const incomplete = await getTurnoverPreview(selection);
        assert.equal(incomplete.rows[0]!.key, row.key, "an invalid latest price does not remove a physical row");
        assert.deepEqual(incomplete.rows[0]!.daily.map(day => [day.stockCost, day.salesCost]), [[120, 20], [160, 40], [null, null]]);
        assert.equal(incomplete.totals.byStore[0]!.total.averageQty, 11);
        assert.equal(incomplete.totals.byStore[0]!.total.averageCost, null);
        assert.equal(incomplete.totals.overall.periodSales.cost, null);
        assert.ok(incomplete.warnings.some(warning => warning.startsWith("Часть денежных показателей недоступна")));
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint preview_sale_time");
        await tx.$executeRawUnsafe("release savepoint preview_sale_time");
      }
    });
    const itemDetail = await getTurnoverRow({ ...params, auditGroup: item.key });
    assert.equal(itemDetail.row.key, item.key);
    assert.equal(itemDetail.row.periodSales.quantity, 3);
    assert.equal(itemDetail.row.periodSales.cost, 10);
    assert.equal(itemDetail.row.daily.length, 3);
    await assert.rejects(getTurnoverRow({ ...params, store: ["s2"], auditGroup: item.key }), /Строка/);
    const skuAudit = await getTurnoverReport({ ...params, sku: "i2" });
    assert.deepEqual(skuAudit.rows[0]!.daily.map((day) => day.quantity), [0, 0, 5]);
    const grouped = await getTurnoverReport({ ...params, groupBy: "store" });
    assert.equal(grouped.rows.length, 3);
    assert.equal(new Set(grouped.rows.map(row => row.key)).size, 3);
    assert.deepEqual(grouped.rows.map(row => row.unit).sort(), ["л", "шт", "шт"]);
    assert.deepEqual(grouped.totals, report.totals);
    const groupAudit = await getTurnoverReport({ ...params, groupBy: "store", auditGroup: grouped.rows[0]!.key });
    assert.equal(groupAudit.rows.filter((row) => row.daily.length > 0).length, 1);
    assert.equal(groupAudit.rows.find((row) => row.key === grouped.rows[0]!.key)!.daily.length, 3);
    const filtered = await getTurnoverReport({ ...params, risk: "no-sales" });
    assert.equal(filtered.summary.totalRowCount, 5);
    assert.equal(filtered.summary.noSalesCount, report.summary.noSalesCount);
    assert.equal(filtered.totals.overall.periodSales.quantity, null);
    assert.equal(filtered.totals.overall.periodSales.revenue, 0);
    assert.equal(filtered.totals.byUnit.find((total) => total.unit === "шт")!.closingQty, 5);
    assert.equal(report.totals.byUnit.find((total) => total.unit === "шт")!.closingQty, 21);
    assert.equal(report.rows.find((row) => row.sku === "i4")!.closingQty, 0);
    assert.equal(report.rows.find((row) => row.sku === "i4")!.risks.includes("stagnant"), false);
    assert.equal(report.rows.find((row) => row.sku === "i5")!.noSalesHistory, true);
    const byDay = await getTurnoverReport({ ...params, groupBy: "day" });
    assert.equal(byDay.summary.totalRowCount, report.summary.totalRowCount);
    assert.equal(byDay.summary.noSalesCount, report.summary.noSalesCount);
    assert.deepEqual(byDay.totals, report.totals);
    await t.test("generalized sources preserve price priority, retail donors, variants and unavailable totals", async () => {
      await tx.$executeRawUnsafe("savepoint generalized_prices");
      try {
        await tx.$executeRawUnsafe(`update catalog_magaziny set
          description = case ref_key when 's1' then 'Shop г.Тест ул.Мира 1' else 'Other shop г.Тест ул.Мира 2' end,
          vid_tsen_zakupa_key = case ref_key when 's1' then 'own' else 'city' end`);
        await tx.$executeRawUnsafe(`insert into catalog_magaziny values
          ('network','Network shop г.Другой ул.Мира 3',false,'network'),
          ('office','Офис г.Тест ул.Мира 4',false,'office')`);
        await tx.$executeRawUnsafe(`insert into catalog_vidy_tsen values
          ('own','Own price'), ('city','City price'), ('network','Network price'), ('office','Office price')`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
          ('rr-network','2026-08-01','network',false,true)`);
        await tx.$executeRawUnsafe("insert into catalog_sklady values ('w1-extra','Other warehouse','s1')");
        await tx.$executeRawUnsafe(`insert into catalog_nomenklatura
          select sku, sku, 'folder', false, null, null, null, null, case when sku = 'price-own' then 'u3' else 'u1' end
          from unnest(array['price-own','price-register','price-store-document','price-global-document','price-invalid-register',
            'price-ambiguous','price-invalid-recount','price-wrong-variant','price-wrong-store','price-null-variant','price-null-stock',
            'price-base','price-city','price-network','price-office','price-signed','price-zero','price-gap','price-only']) as items(sku)`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
          select day,'w1',sku,variant,qty
          from (values
            ('price-own','v',7,9,8), ('price-register','v',4,4,4), ('price-store-document','v',4,4,4),
            ('price-global-document','v',4,4,4), ('price-invalid-register','v',4,4,4),
            ('price-ambiguous','v',5,6,5), ('price-invalid-recount','v',5,5,4),
            ('price-wrong-variant','v',5,5,5), ('price-wrong-store','v',5,5,5),
            ('price-null-variant',null,5,5,5), ('price-null-stock','',5,5,null),
            ('price-base','',1,1,1), ('price-base','00000000-0000-0000-0000-000000000000',2,2,2),
            ('price-city','v',2,2,2), ('price-network','v',2,2,2), ('price-office','v',2,2,2),
            ('price-signed','v',6,6,6), ('price-zero','v',1,1,1), ('price-gap','v',5,5,5)
          ) s(sku,variant,d2,d3,d4)
          cross join lateral (values ('2026-08-02'::timestamp,d2), ('2026-08-03'::timestamp,d3), ('2026-08-04'::timestamp,d4)) snapshot(day,qty)`);
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
          ('2026-08-02','w1-extra','price-signed','v',-1), ('2026-08-03','w1-extra','price-signed','v',-1),
          ('2026-08-04','w1-extra','price-signed','v',-1), ('2026-08-04','w1-extra','price-zero','v',-1),
          ('2026-08-06','w1','price-gap','v',4), ('2026-08-04','w2','price-own','v',3)`);
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'s2','price-own','v',10,1),
          ('2026-07-01',true,'s1','price-register','v',30,1),
          ('2026-07-01',true,'s1','price-invalid-register','v',30,1),
          ('2026-08-02 12:00',true,'s1','price-invalid-register','v',0,2)`);
        await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti values
          ('local-accounting','2026-07-31','s1',false,true), ('other-accounting','2026-07-31','s2',false,true),
          ('global-accounting','2026-07-31',null,false,true), ('global-from-midnight','2026-08-02',null,false,true)`);
        await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti_tovary values
          ('local-accounting',1,'price-register','v',80), ('local-accounting',2,'price-store-document','v',18),
          ('other-accounting',1,'price-wrong-store','v',90), ('global-accounting',1,'price-store-document','v',22),
          ('global-from-midnight',1,'price-global-document','v',40)`);
        await tx.$executeRawUnsafe(`insert into document_ustanovka_tsen_nomenklatury values
          ('previous','2026-07-31',false,true,'KZT'), ('own-latest','2026-08-05',false,true,'KZT'),
          ('city-latest','2026-08-06',false,true,'KZT'), ('network-latest','2026-08-07',false,true,'KZT'),
          ('office-latest','2026-08-08',false,true,'KZT'), ('cutoff','9999-01-01',false,true,'KZT'),
          ('deleted','2026-08-09',true,true,'KZT'), ('unposted','2026-08-10',false,false,'KZT')`);
        await tx.$executeRawUnsafe(`insert into document_ustanovka_tsen_nomenklatury_tovary values
          ('previous',1,'price-own','v','own','',11),
          ('previous',2,'price-register','v','own','',12), ('previous',3,'price-store-document','v','own','',12),
          ('previous',4,'price-wrong-variant','','own','',12), ('previous',5,'price-null-variant','','own','',12),
          ('previous',6,'price-base','','own','',8.25), ('previous',7,'price-null-stock','','own','',12),
          ('own-latest',1,'price-own','v','own','',12.125),
          ('own-latest',2,'price-ambiguous','v','own','',12), ('own-latest',3,'price-ambiguous','v','own','',13),
          ('city-latest',1,'price-city','v','city','',13), ('city-latest',2,'price-own','v','city','',21),
          ('own-latest',4,'price-only','v','own','',12),
          ('city-latest',3,'price-own','v','own','',0),
          ('network-latest',1,'price-city','v','network','',17), ('network-latest',2,'price-network','v','network','',17),
          ('network-latest',3,'price-ambiguous','v','network','',17),
          ('office-latest',1,'price-office','v','office','',900), ('office-latest',2,'price-city','v','office','',900),
          ('cutoff',1,'price-own','v','own','',900), ('deleted',1,'price-own','v','own','',90), ('unposted',1,'price-own','v','own','',99)`);
        await tx.$executeRawUnsafe(`insert into document_pereschet_tovarov values
          ('recount','2026-07-31','s1',false,true), ('after-close','2026-08-04','s1',false,true)`);
        await tx.$executeRawUnsafe(`insert into document_pereschet_tovarov_tovary values
          ('recount',1,'price-global-document','v','',12,4,4,48,48),
          ('recount',2,'price-signed','v','',7,6,5,42,35),
          ('recount',3,'price-invalid-recount','v','',6,5,4,30,25),
          ('recount',4,'price-gap','v','',6,5,5,30,30),
          ('after-close',1,'price-signed','v','',99,5,5,495,495)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-08-03','price-own','v','w1',1.25,12.5),
          ('rr-s1-2026-08-03','price-register','v','w1',1,20),
          ('rr-s1-2026-08-03','price-null-variant',null,'w1',1,10),
          ('rr-s1-2026-08-03','price-base','00000000-0000-0000-0000-000000000000','w1',0.5,10)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
          ('rr-s1-2026-08-03','price-own','v','w1',0.25,2.5)`);
        // Capitalization must neither manufacture population nor override an unknown variant price.
        await tx.$executeRawUnsafe("insert into document_oprihodovanie_tovarov values ('retired','2026-08-01','s1',false,true)");
        await tx.$executeRawUnsafe(`insert into document_oprihodovanie_tovarov_tovary values
          ('retired','price-only','v',5,900), ('retired','price-wrong-variant','v',5,900)`);

        const selection = { ...params, category: ["folder"], search: "price-", profile: "summary" as const, sort: "name" as const };
        const split = await getTurnoverReport(selection);
        const row = (sku: string) => split.rows.find(row => row.sku === `price-${sku}`)!;
        const points = (sku: string) => row(sku).daily.map(day => [day.quantity, day.stockCost, day.stockCostEstimated ?? false]);
        assert.deepEqual(points("own"), [[7,84.875,true],[9,109.125,true],[8,97,true]]);
        assert.equal(row("own").averageCost, 100.03125);
        assert.equal(row("own").closingCost, 97);
        assert.deepEqual(row("own").periodSales, {
          quantity: 1, cost: 12.125, revenue: 10, averageDailyQty: 0.5, averageDailyCost: 6.0625, estimated: true
        });
        assert.equal(row("own").stockCostEstimated, true);
        assert.deepEqual(points("register"), [[4,120,false],[4,120,false],[4,120,false]]);
        assert.equal(row("register").periodSales.cost, 30);
        assert.equal(row("register").periodSales.estimated, undefined);
        assert.deepEqual(points("store-document"), [[4,72,false],[4,72,false],[4,72,false]]);
        assert.deepEqual(points("global-document"), [[4,48,true],[4,160,false],[4,160,false]]);
        assert.deepEqual(points("invalid-register"), [[4,120,false],[4,null,false],[4,null,false]]);
        assert.deepEqual(points("base"), [[3,24.75,true],[3,24.75,true],[3,24.75,true]]);
        assert.equal(row("base").periodSales.cost, 4.125);
        assert.equal(row("null-variant").periodSales.quantity, 1);
        assert.equal(row("null-variant").periodSales.revenue, 10);
        assert.equal(row("null-variant").periodSales.cost, null);
        assert.deepEqual(points("null-stock"), [[5,60,true],[5,60,true],[null,null,false]]);
        assert.equal(row("city").closingCost, 26, "the same-city retail donor wins over a later network price");
        assert.equal(row("network").closingCost, 34, "SKU and outlet filters must not exclude valid donors");
        for (const sku of ["ambiguous", "invalid-recount", "wrong-variant", "wrong-store", "null-variant", "office"]) {
          const missing = row(sku);
          assert.ok(missing.closingQty! > 0, sku);
          assert.equal(missing.closingCost, null, sku);
          assert.equal(missing.stockCostEstimated, undefined, sku);
        }
        assert.deepEqual(points("signed"), [[5,35,true],[5,35,true],[5,35,true]]);
        assert.equal(row("zero").closingQty, 0);
        assert.equal(row("zero").closingCost, 0, "zero net stock does not require a unit price");
        assert.equal(row("zero").closingCostEstimated, undefined);
        assert.equal(split.rows.some(row => row.sku === "price-only"), false, "price facts must not populate the report");
        assert.equal(split.totals.overall.averageCost, null);
        assert.equal(split.totals.overall.stockCostEstimated, undefined);
        assert.equal(split.totals.byUnit.find(total => total.unit === "л")!.stockCostEstimated, true);
        assert.equal(split.totals.byStore[0]!.total.stockCostEstimated, undefined);
        assert.equal(split.summary.stockCostEstimated, undefined);

        const good = { ...params, sku: "price-own" };
        const sample = await getTurnoverReport({ ...good, store: ["s1", "s2"], profile: "sample", mode: "money" });
        assert.equal(sample.rows[0]!.closingQty, 11);
        assert.equal(sample.rows[0]!.closingCost, 127);
        assert.equal(sample.summary.stockCostEstimated, true);
        assert.equal(sample.rows[0]!.stockCostEstimated, true);
        assert.equal(sample.totals.overall.daily.at(-1)!.stockCostEstimated, true);
        assert.equal(sample.totals.overall.periodSales.estimated, true);
        const quantitySelection = { ...good, profile: "sample" as const, mode: "quantity" as const };
        const preview = await getTurnoverPreview(quantitySelection);
        const quantityWorkbook = await getTurnoverReport(quantitySelection);
        assert.equal(preview.rows[0]!.stockCostEstimated, true);
        assert.equal(preview.totals.overall.stockCostEstimated, true);
        assert.equal(quantityWorkbook.rows[0]!.closingCost, 97);
        assert.equal(quantityWorkbook.rows[0]!.stockCostEstimated, true);
        assert.deepEqual(quantityWorkbook.rows[0]!.periodSales, preview.rows[0]!.periodSales);
        const detail = await getTurnoverRow({ ...good, auditGroup: row("own").key });
        assert.deepEqual(detail.row.periodSales, row("own").periodSales);
        assert.equal(detail.row.stockCostEstimated, true);
        assert.equal(detail.row.daily.at(-1)!.stockCostEstimated, true);
        const byDay = await getTurnoverReport({ ...good, groupBy: "day" });
        assert.equal(byDay.daily.at(-1)!.stockCostEstimated, true);
        const warehouse = await getTurnoverReport({ ...params, warehouse: "w1", sku: "price-signed" });
        assert.equal(warehouse.rows[0]!.closingQty, 6);
        assert.equal(warehouse.rows[0]!.closingCost, 42);
        const gap = await getTurnoverReport({ ...params, from: "2026-08-02", to: "2026-08-06", sku: "price-gap" });
        assert.equal(gap.rows[0]!.openingCost, 30);
        assert.deepEqual(gap.rows[0]!.daily.map(day => [day.quantity, day.stockCost]), [[5,30],[5,30],[null,null],[4,24]]);
        assert.equal(gap.rows[0]!.openingCostEstimated, true);
        assert.equal(gap.rows[0]!.closingCostEstimated, true);
        assert.equal(gap.rows[0]!.stockCostEstimated, undefined, "an unavailable average has no provenance");
        const openingOnly = await getTurnoverReport({ ...params, from: "2026-08-02", sku: "price-global-document" });
        assert.equal(openingOnly.rows[0]!.openingCostEstimated, true);
        assert.equal(openingOnly.rows[0]!.closingCostEstimated, undefined);
        assert.equal(openingOnly.rows[0]!.averageCost, 160);
        assert.equal(openingOnly.rows[0]!.stockCostEstimated, undefined);
        assert.equal(openingOnly.totals.overall.stockCostEstimated, undefined);
        let generationRead = 0;
        await assert.rejects(getTurnoverReport(good, async () => ({
          ...await readFixture(), binding: generationRead++ === 0 ? "fixture:worker-before" : "fixture:worker-after"
        })), { statusCode: 409 });
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint generalized_prices");
        await tx.$executeRawUnsafe("release savepoint generalized_prices");
      }
    });
    await t.test("a comparison before the certified valuation history keeps quantities but never borrows a later price", async () => {
      const historical = async () => ({ ...await readFixture(),
        priceSourceEvidence: verifiedTurnoverPriceSources("2026-08-01", "2026-08-04") });
      await tx.$executeRawUnsafe("savepoint previous_price_coverage");
      try {
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-07-02','i1','','w1',1,100)`);
        const report = await getTurnoverReport({ ...params, sku: "i1", comparisonFrom: "2026-07-01", comparisonTo: "2026-07-04" }, historical);
        assert.equal(report.rows[0]!.comparisonSales.quantity, 1);
        assert.equal(report.rows[0]!.comparisonSales.cost, null);
        assert.equal(report.rows[0]!.daily[2]!.salesCost, -40);
        assert.equal(report.rows[0]!.costChange.status, "missing");
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint previous_price_coverage");
        await tx.$executeRawUnsafe("release savepoint previous_price_coverage");
      }
    });
    await t.test("unverified price sources block valued output but do not block quantity-only analysis", async () => {
      const unverified = async () => ({
        ...await readFixture(),
        priceSourceEvidence: priceSourceEvidence.map(source => source.tables.includes("document_ustanovka_tsen_nomenklatury")
          ? { ...source, jobs: source.jobs.map(job => ({ ...job, verification: null })) } : source)
      });
      const selection = { ...params, sku: "i1", profile: "summary" as const, mode: "quantity" as const };
      const { counts } = await recordQueries(async () => {
        await assert.rejects(getTurnoverPreview({ ...selection, sort: "name" }, unverified), { statusCode: 503 });
        await assert.rejects(getTurnoverReport({ ...selection, sort: "name" }, unverified), { statusCode: 503 });
        const quantityOnly = await getTurnoverReport(selection, unverified);
        assert.equal(quantityOnly.rows[0]!.closingQty, 16);
        assert.equal(quantityOnly.rows[0]!.periodSales.quantity, 3);
        assert.equal(quantityOnly.rows[0]!.closingCost, null);
        assert.equal(quantityOnly.rows[0]!.periodSales.cost, null);
      });
      assert.equal(counts.priceDirectory, 0, "do not load price sources before certification or for quantity-only analysis");
      assert.equal(counts.prices, 0);
    });
    await t.test("a certified but structurally unavailable price source is a 503, not empty price history", async () => {
      await tx.$executeRawUnsafe("savepoint price_structure");
      try {
        await tx.$executeRawUnsafe("alter table pg_temp.document_pereschet_tovarov_tovary drop column nomenklatura_key");
        await assert.rejects(getTurnoverReport({ ...params, sku: "i1" }), { statusCode: 503 });
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint price_structure");
        await tx.$executeRawUnsafe("release savepoint price_structure");
      }
    });
    await t.test("shop and network totals average the daily sum, not separate in-stock averages", async () => {
      await tx.$executeRawUnsafe("savepoint availability_totals");
      try {
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'s2','i1','',30,1)`);
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s2-2026-08-01','i1','','w2',4,400)`);
        const selection = { ...params, store: ["s1", "s2"], sku: "i1", sort: "name" as const, mode: "both" as const, includeIncomplete: false };
        const split = await getTurnoverReport({ ...selection, profile: "summary" });
        assert.deepEqual(split.totals.byStore.map(({ storeKey, total }) => [storeKey, total.averageQty, total.averageCost, total.periodSales.quantity]), [
          ["key:s1", 11, 190, 3], ["key:s2", 20, 600, 4]
        ]);
        assert.deepEqual(split.totals.byStore[1]!.total.daily.map(day => day.quantity), [0, 0, 20]);
        assert.equal(split.totals.overall.averageQty, 16);
        assert.equal(split.totals.overall.averageCost, 340);
        assert.equal(split.totals.overall.turnoverQty, 7 / 16);
        const network = await getTurnoverReport({ ...selection, profile: "sample" });
        assert.deepEqual(network.totals.byStore, []);
        assert.equal(network.rows[0]!.averageQty, 16);
        assert.equal(network.totals.overall.averageCost, 340);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint availability_totals");
        await tx.$executeRawUnsafe("release savepoint availability_totals");
      }
    });
    await t.test("totals recompute weighted ratios from the filtered atomic population in every profile and grouping", async () => {
      await tx.$executeRawUnsafe("savepoint turnover_totals");
      try {
        await tx.$executeRawUnsafe("update catalog_nomenklatura set description=case ref_key when 'i1' then 'Totals Small' else 'Totals Large' end, edinitsa_izmereniya_key='u1' where ref_key in ('i1','i2')");
        await tx.$executeRawUnsafe("delete from accumulation_register_tovary_na_skladah_balance where nomenklatura_key in ('i1','i2')");
        await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance
          select day,'w1',sku,'',quantity
          from generate_series('2026-08-01'::timestamp,'2026-08-04'::timestamp,interval '1 day') day
          cross join (values ('i1',10),('i2',30)) products(sku,quantity)`);
        await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_tovary where nomenklatura_key in ('i1','i2')");
        await tx.$executeRawUnsafe("delete from document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary where nomenklatura_key in ('i1','i2')");
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-08-01','i1','','w1',10,200),
          ('rr-s1-2026-08-01','i2','','w1',90,1800),
          ('rr-s1-2026-07-29','i1','','w1',5,100),
          ('rr-s1-2026-07-29','i2','','w1',45,900)`);
        await tx.$executeRawUnsafe("delete from information_register_sebestoimost_nomenklatury_record_type where nomenklatura_key in ('i1','i2')");
        await tx.$executeRawUnsafe(`insert into information_register_sebestoimost_nomenklatury_record_type values
          ('2026-07-01',true,'s1','i1','',10,1), ('2026-07-01',true,'s1','i2','',10,1)`);
        const request = { ...params, search: "Totals", mode: "both" as const };
        const baseline = await getTurnoverReport(request);
        const total = baseline.totals.overall;
        assert.equal(total.unit, "шт");
        assert.deepEqual(baseline.totals.byUnit, []);
        assert.equal(total.openingQty, 40);
        assert.equal(total.closingQty, 40);
        assert.equal(total.averageQty, 40);
        assert.equal(total.averageCost, 400);
        assert.equal(total.openingCost, 400);
        assert.equal(total.closingCost, 400);
        assert.deepEqual(total.periodSales, { quantity: 100, cost: 1000, revenue: 2000, averageDailyQty: 50, averageDailyCost: 500 });
        assert.deepEqual(total.comparisonSales, { quantity: 50, cost: 500, revenue: 1000, averageDailyQty: 25, averageDailyCost: 250 });
        assert.deepEqual(total.quantityChange, { pct: 100, status: "comparable" });
        assert.deepEqual(total.costChange, { pct: 100, status: "comparable" });
        assert.equal(total.turnoverQty, 2.5);
        assert.equal(total.turnoverCost, 2.5);
        assert.equal(total.turnoverQtyDays, 1.2);
        assert.equal(total.turnoverCostDays, 1.2);
        assert.ok(total.stockDays !== null && Math.abs(total.stockDays - 56 / 15) < 1e-12);
        assert.equal(total.openOrderQty, 7);
        assert.equal(total.excessQty, 0);
        assert.ok(total.deficitQty !== null && Math.abs(total.deficitQty - 1970 / 7) < 1e-10);
        assert.ok(total.recommendedOrderQty !== null && Math.abs(total.recommendedOrderQty - 1921 / 7) < 1e-10);
        assert.deepEqual(total.stagnantCost, { d30: 0, d60: 0, d90: 0 });
        for (const groupBy of ["sku", "store", "category", "brand", "day"] as const) {
          const grouped = await getTurnoverReport({ ...request, groupBy, profile: "summary" });
          assert.deepEqual(grouped.totals, baseline.totals, groupBy);
        }
        const sample = await getTurnoverReport({ ...request, profile: "sample" });
        assert.deepEqual({ ...sample.totals.overall, daily: [] }, total);
        assert.deepEqual(sample.totals.overall.daily.map((day) => [day.date, day.quantity, day.stockCost, day.salesQty, day.weight]), [
          ["2026-08-01", 40, 400, 100, 0.5], ["2026-08-02", 40, 400, 0, 1], ["2026-08-03", 40, 400, 0, 0.5]
        ]);
        const searched = await getTurnoverReport({ ...request, search: "Totals Small" });
        assert.equal(searched.totals.overall.averageQty, 10);
        assert.equal(searched.totals.overall.periodSales.quantity, 10);
        assert.equal(searched.totals.overall.turnoverQty, 1);
        await tx.$executeRawUnsafe("update catalog_nomenklatura set edinitsa_izmereniya_key='u2' where ref_key='i2'");
        await tx.$executeRawUnsafe("update catalog_bazovye_edinitsy_izmereniya set description=' ШТ. ' where ref_key='u2'");
        // The second piece reference has a stockout in the middle of the period.
        await tx.$executeRawUnsafe("update accumulation_register_tovary_na_skladah_balance set kolichestvo_balance=0 where nomenklatura_key='i2' and balance_period='2026-08-03'");
        for (const profile of ["sample", "summary"] as const) {
          const pieces = await getTurnoverReport({ ...request, profile, sort: "name" });
          const scope = profile === "sample" ? { total: pieces.totals.overall, byUnit: pieces.totals.byUnit }
            : pieces.totals.byStore.find(({ storeKey }) => storeKey === "key:s1")!;
          assert.equal(scope.total.unit, "шт");
          assert.deepEqual(scope.byUnit, []);
          assert.deepEqual(scope.total.daily.map(day => day.quantity), [40, 10, 40]);
          assert.equal(scope.total.averageQty, 25);
          assert.equal(scope.total.periodSales.quantity, 100);
          assert.equal(scope.total.turnoverQty, 4);
          assert.equal(scope.total.turnoverQtyDays, 0.75);
        }
        await tx.$executeRawUnsafe("update catalog_nomenklatura set description='Totals Litres' where ref_key='i3'");
        await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
          ('rr-s1-2026-08-03','i3','','w1',7,70)`);
        for (const profile of ["sample", "summary"] as const) {
          const withLitres = await getTurnoverReport({ ...request, profile, sort: "name", mode: "quantity", includeIncomplete: false });
          const store = withLitres.totals.byStore.find(({ storeKey }) => storeKey === "key:s1");
          const { overall, byUnit } = profile === "sample" ? withLitres.totals : { overall: store!.total, byUnit: store!.byUnit };
          assert.deepEqual(byUnit.map(unit => [unit.unit, unit.closingQty]), [["л", 7], ["шт", 40]]);
          const pieceTotal = byUnit.find(unit => unit.unit === "шт")!;
          assert.deepEqual(pieceTotal.daily.map(day => day.quantity), [40, 10, 40]);
          assert.equal(pieceTotal.periodSales.quantity, 100);
          assert.equal(pieceTotal.averageQty, 25);
          assert.equal(pieceTotal.turnoverQty, 4);
          assert.equal(overall.periodSales.quantity, null);
        }
        await tx.$executeRawUnsafe("update catalog_nomenklatura set description='Litres' where ref_key='i3'");
        await tx.$executeRawUnsafe("update accumulation_register_tovary_na_skladah_balance set kolichestvo_balance=30 where nomenklatura_key='i2' and balance_period='2026-08-03'");
        await tx.$executeRawUnsafe("update catalog_bazovye_edinitsy_izmereniya set description='уп', naimenovanie_polnoe='Упаковка' where ref_key='u2'");
        const mixed = await getTurnoverReport({ ...request, profile: "sample" });
        assert.equal(mixed.totals.overall.unit, null);
        assert.equal(mixed.totals.overall.openingQty, null);
        assert.equal(mixed.totals.overall.averageQty, null);
        assert.equal(mixed.totals.overall.periodSales.quantity, null);
        assert.equal(mixed.totals.overall.turnoverQty, null);
        assert.equal(mixed.totals.overall.stockDays, null);
        assert.equal(mixed.totals.overall.averageCost, 400);
        assert.equal(mixed.totals.overall.turnoverCost, 2.5);
        assert.deepEqual(mixed.totals.byUnit.map((total) => [total.unit, total.periodSales.quantity]), [["уп", 90], ["шт", 10]]);
        assert.deepEqual(mixed.totals.overall.daily.map((day) => [day.quantity, day.stockCost, day.salesQty]), [[null, 400, null], [null, 400, null], [null, 400, null]]);
        assert.deepEqual(mixed.totals.byUnit.find((total) => total.unitKey === "u2")!.daily.map((day) => day.quantity), [30, 30, 30]);
        const split = await getTurnoverReport({ ...request, profile: "summary", sort: "name" });
        const store = split.totals.byStore.find(({ storeKey }) => storeKey === "key:s1")!;
        assert.equal(store.total.periodSales.quantity, null);
        assert.equal(store.total.averageCost, 400);
        assert.deepEqual(store.byUnit.map(unit => [unit.unit, unit.averageQty, unit.periodSales.quantity, unit.turnoverQty]),
          [["уп", 30, 90, 3], ["шт", 10, 10, 1]]);
        assert.deepEqual(store.byUnit[0]!.daily.map(day => day.quantity), [30, 30, 30]);
        assert.ok(mixed.warnings.some((warning) => /общ.*количеств.*единиц/i.test(warning)));
        await tx.$executeRawUnsafe("update catalog_nomenklatura set edinitsa_izmereniya_key=null where ref_key='i2'");
        const unknown = await getTurnoverReport({ ...request, profile: "sample" });
        assert.equal(unknown.totals.overall.closingQty, null);
        assert.equal(unknown.totals.overall.closingCost, 400);
        assert.deepEqual(unknown.totals.byUnit.map((total) => total.unit), ["шт"]);
        const unknownOnly = await getTurnoverReport({ ...request, search: "Totals Large" });
        assert.equal(unknownOnly.totals.overall.closingQty, null);
        assert.equal(unknownOnly.totals.overall.periodSales.cost, 900);
        assert.deepEqual(unknownOnly.totals.byUnit, []);
        await tx.$executeRawUnsafe("update catalog_nomenklatura set edinitsa_izmereniya_key=null where ref_key='i1'");
        const allUnknown = await getTurnoverReport(request);
        assert.deepEqual(allUnknown.totals.byUnit, []);
        assert.equal(allUnknown.totals.overall.closingQty, null);
        assert.equal(allUnknown.totals.overall.averageCost, 400);
        await tx.$executeRawUnsafe("update catalog_nomenklatura set edinitsa_izmereniya_key='u1' where ref_key in ('i1','i2')");
        await tx.$executeRawUnsafe("update information_register_sebestoimost_nomenklatury_record_type set tsena=null where nomenklatura_key='i2'");
        const missing = await getTurnoverReport(request);
        assert.equal(missing.totals.overall.averageQty, 40);
        assert.equal(missing.totals.overall.averageCost, null);
        assert.equal(missing.totals.overall.periodSales.cost, null);
        assert.equal(missing.totals.overall.turnoverCost, null);
        assert.equal(missing.totals.overall.periodSales.revenue, 2000);
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint turnover_totals");
        await tx.$executeRawUnsafe("release savepoint turnover_totals");
      }
    });
    await t.test("an empty table population has unknown totals rather than a certified zero history", async () => {
      const empty = await getTurnoverReport({ ...params, search: "No matching assortment", profile: "sample" });
      assert.deepEqual(empty.totals.byUnit, []);
      assert.deepEqual(empty.totals.overall, {
        unit: null, daily: [], openingQty: null, closingQty: null, averageQty: null,
        openingCost: null, closingCost: null, averageCost: null,
        periodSales: { quantity: null, cost: null, revenue: null, averageDailyQty: null, averageDailyCost: null },
        comparisonSales: { quantity: null, cost: null, revenue: null, averageDailyQty: null, averageDailyCost: null },
        quantityChange: { pct: null, status: "missing" }, costChange: { pct: null, status: "missing" },
        turnoverQty: null, turnoverQtyDays: null, turnoverCost: null, turnoverCostDays: null, stockDays: null,
        excessQty: null, deficitQty: null, recommendedOrderQty: null, openOrderQty: null,
        stagnantCost: { d30: null, d60: null, d90: null }
      });
    });
    const beforeHistory = await getTurnoverReport({ from: "2026-05-20", to: "2026-05-23", sku: "i1", store: ["s1"], includeIncomplete: true });
    assert.equal(beforeHistory.rows[0]!.periodSales.quantity, null);
    assert.equal(beforeHistory.rows[0]!.closingQty, null);
    assert.equal(turnoverQuerySchema.safeParse({ ...params, comparisonFrom: "2026-08-02", comparisonTo: "2026-08-05" }).success, false);
    assert.equal(turnoverQuerySchema.safeParse({ ...params, comparisonFrom: "2026-07-20", comparisonTo: "2026-07-22" }).success, false);
    assert.equal(turnoverQuerySchema.safeParse({ ...params, norms: "not-json" }).success, false);
    await t.test("the ordered pass returns exactly the series of the indexed batch query", async () => {
      const { openSeries, queryPacket, turnoverSourceQuery } = await import("../src/services/turnover/sources.js");
      const query = { ...turnoverQuerySchema.parse(params), comparisonFrom: "2026-07-29", comparisonTo: "2026-08-01" };
      const scope = { selected: null, blocked: new Set<string>() }, stores = ["s1", "s2"], known = ["i1", "i2", "i3", "i4", "i5"];
      // Unknown keys push the real items into the second batch and leave the first one empty.
      const skus = [...Array.from({ length: 32 }, (_, index) => `absent-${index}`), ...known];
      const expected = await queryPacket<Record<"stock" | "sales", unknown[]>>(tx, turnoverSourceQuery(query, scope, stores, false, known, null));
      const sorted = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).sort();
      for (const partition of ["stock", "sales"] as const) {
        const read = await openSeries(tx, partition, turnoverSourceQuery(query, scope, stores, false, skus, null, { partition }));
        assert.deepEqual(await read(0), []);
        const rows = await read(1);
        assert.ok(rows.length > 0);
        assert.deepEqual(sorted(rows), sorted(expected[partition]));
        assert.deepEqual(await read(2), []);
      }
    });
    await t.test("a shift closed on the next day covers its day only when every cheque belongs to a report of D or D+1", async () => {
      const certified = {
        status: "reloading" as const, from: "2026-06-01", toExclusive: "2026-08-04",
        completedJobs: 1, totalJobs: 2, sources: [], databaseBytes: 1, pauseAtBytes: 9_000_000_000,
        binding: "turnover-fixture",
        returnPriceIntervals: [],
        coverageSources: (["retail", "receipts"] as const).map((key) => ({
          source: { key, entity: key === "retail" ? "Document_ОтчетОРозничныхПродажах" : "Document_ЧекККМ",
            kind: "dated" as const, tables: [key === "retail" ? "document_otchet_o_roznichnyh_prodazhah" : "document_chek_kkm"],
            floor: "2026-06-01", required: true },
          intervals: [{ from: "2026-06-01", to: "2026-08-04" }]
        }))
      };
      const reader = async () => certified;
      const lateWarning = /Смена закрыта на следующий день/;
      const unclosedWarning = /чеки.*нет.*розничного отчёта/i;
      const s2Sales = async () => {
        const report = await getTurnoverReport({ ...params, store: [], sku: "i1" }, reader);
        return { quantity: report.rows.find((value) => value.storeKey === "key:s2")!.periodSales.quantity, warnings: report.warnings };
      };
      const scenario = async (name: string, statements: string[], expectKnown: boolean) => {
        await tx.$executeRawUnsafe(`savepoint ${name}`);
        try {
          for (const statement of statements) await tx.$executeRawUnsafe(statement);
          const { quantity, warnings } = await s2Sales();
          if (expectKnown) {
            assert.equal(quantity, 0, `${name}: the covered day carries no sales`);
            assert.ok(warnings.some((warning) => lateWarning.test(warning)), `${name}: late closing is disclosed`);
            assert.ok(!warnings.some((warning) => unclosedWarning.test(warning)), `${name}: no unclosed-shift warning`);
          } else {
            assert.equal(quantity, null, `${name}: an open or lost shift stays unknown, never zero`);
            assert.ok(warnings.some((warning) => unclosedWarning.test(warning)), `${name}: unclosed shift warning stays`);
            assert.ok(!warnings.some((warning) => lateWarning.test(warning)), `${name}: no late-closing claim`);
          }
        } finally {
          await tx.$executeRawUnsafe(`rollback to savepoint ${name}`);
          await tx.$executeRawUnsafe(`release savepoint ${name}`);
        }
      };
      const noReport = (day: string) => `delete from document_otchet_o_roznichnyh_prodazhah where date='${day}' and magazin_key='s2'`;
      const cheque = (ref: string, at: string, link: string | null) =>
        `insert into document_chek_kkm values ('${ref}','${at}',false,true,'s2',${link ? `'${link}'` : "null"})`;
      await scenario("late_closed_d1", [
        noReport("2026-08-02"),
        cheque("late-1", "2026-08-02 09:10", "rr-s2-2026-08-03"),
        cheque("late-2", "2026-08-02 23:32", "rr-s2-2026-08-03")
      ], true);
      await scenario("late_closed_d2", [
        noReport("2026-08-01"),
        cheque("late-3", "2026-08-01 12:00", "rr-s2-2026-08-03")
      ], false);
      await scenario("late_closed_partly_unlinked", [
        noReport("2026-08-02"),
        cheque("late-4", "2026-08-02 09:10", "rr-s2-2026-08-03"),
        cheque("late-5", "2026-08-02 20:00", null)
      ], false);
      await scenario("late_closed_missing_report", [
        noReport("2026-08-02"),
        cheque("late-6", "2026-08-02 09:10", "no-such-report")
      ], false);
      await scenario("late_closed_unposted_report", [
        noReport("2026-08-02"),
        "insert into document_otchet_o_roznichnyh_prodazhah values ('late-unposted','2026-08-03 06:00','s2',false,false)",
        cheque("late-7", "2026-08-02 09:10", "late-unposted")
      ], false);
    });
    await t.test("certified empty retail and receipt days are zero without hiding an unclosed shift", async () => {
      await tx.$executeRawUnsafe("savepoint certified_empty_sales");
      try {
        await tx.$executeRawUnsafe(`delete from document_otchet_o_roznichnyh_prodazhah
          where date='2026-08-02'`);
        await tx.$executeRawUnsafe(`insert into document_chek_kkm values
          ('unclosed-shift','2026-08-02',false,true,'s2',null)`);
        const certified = {
          status: "reloading" as const, from: "2026-06-01", toExclusive: "2026-08-04",
          completedJobs: 1, totalJobs: 2, sources: [], databaseBytes: 1, pauseAtBytes: 9_000_000_000,
          binding: "turnover-fixture",
          returnPriceIntervals: [],
          coverageSources: (["retail", "receipts"] as const).map((key) => ({
            source: { key, entity: key === "retail" ? "Document_ОтчетОРозничныхПродажах" : "Document_ЧекККМ",
              kind: "dated" as const, tables: [key === "retail" ? "document_otchet_o_roznichnyh_prodazhah" : "document_chek_kkm"],
              floor: "2026-06-01", required: true },
            intervals: [{ from: "2026-06-01", to: "2026-08-04" }]
          }))
        };
        const reader = async () => certified;
        const known = await getTurnoverReport({ ...params, sku: "i1" }, reader);
        const row = known.rows[0]!;
        assert.equal(row.periodSales.quantity, 0, "2 sold, certified empty day, then return of 2");
        assert.equal(row.periodSales.revenue, 0);
        assert.equal(row.averageQty, 11);
        assert.equal(row.turnoverQty, 0);
        const detail = await getTurnoverRow({ ...params, auditGroup: row.key }, reader);
        assert.deepEqual(detail.row.daily.map((day) => day.salesQty), [2, 0, -2]);
        assert.equal(detail.row.windows.find((window) => window.days === 7)!.sales.quantity, 0);
        assert.equal(detail.row.windows.find((window) => window.days === 14)!.sales.quantity, 0);
        assert.equal(detail.row.windows.find((window) => window.days === 30)!.sales.quantity, 0);
        const network = await getTurnoverReport({ ...params, store: [], sku: "i1" }, reader);
        assert.equal(network.rows.find((value) => value.storeKey === "key:s1")!.periodSales.quantity, 0);
        assert.equal(network.rows.find((value) => value.storeKey === "key:s2")!.periodSales.quantity, null);
        assert.ok(network.warnings.some((warning) => /чеки.*нет.*розничного отчёта/i.test(warning)));
        const sample = await getTurnoverReport({ ...params, profile: "sample", sku: "i1" }, reader);
        assert.equal(sample.rows[0]!.periodSales.quantity, 0);
        for (const kind of ["retail", "receipts"]) {
          const incomplete = async () => ({
            ...certified, coverageSources: certified.coverageSources.map((source) => source.source.key === kind
              ? { ...source, intervals: [{ from: "2026-06-01", to: "2026-08-02" }] } : source)
          });
          const unknown = await getTurnoverReport({ ...params, sku: "i1" }, incomplete);
          assert.equal(unknown.rows[0]!.periodSales.quantity, null, `Missing ${kind} certification is not zero`);
        }
      } finally {
        await tx.$executeRawUnsafe("rollback to savepoint certified_empty_sales");
        await tx.$executeRawUnsafe("release savepoint certified_empty_sales");
      }
    });
  });
});
