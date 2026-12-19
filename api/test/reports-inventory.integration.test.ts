import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyReloadConsumer } from "./reload-consumer-fixture.js";

// Inventory keeps its historic key-set rule while valuing stock only from
// configured cost or quantity-bearing purchases. Quantity-less purchase rows
// cannot define a weighted unit cost.
test("inventory preserves its key set and uses auditable cost sources", {
  skip: !process.env.ANALYTICS_TEST_DATABASE_URL
}, async () => {
  process.env.DATABASE_URL = process.env.ANALYTICS_TEST_DATABASE_URL;
  process.env.PGSCHEMA = "pg_temp";
  process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
  process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
  process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
  process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
  process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
  // Imported after the environment above so config parses the test database.
  const { prisma } = await import("../src/prisma.js");
  const { getInventoryReport } = await import("../src/services/inventory.js");
  const { config } = await import("../src/config.js");
  // A previous test may have pinned the schema to its own temp namespace.
  config.PGSCHEMA = "pg_temp";
  const original = prisma.$queryRaw;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`create temp table document_otchet_o_roznichnyh_prodazhah (
        ref_key text, date timestamp, deletion_mark boolean,
        posted boolean, summa_dokumenta numeric, magazin_key text) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table document_otchet_o_roznichnyh_prodazhah_tovary (
        _parent_ref_key text, nomenklatura_key text, kolichestvo numeric,
        summa numeric, tsena numeric) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary (
        _parent_ref_key text, nomenklatura_key text, kolichestvo numeric,
        summa numeric) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table document_postuplenie_tovarov (
        ref_key text, date timestamp, deletion_mark boolean, posted boolean) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table document_postuplenie_tovarov_tovary (
        _parent_ref_key text, nomenklatura_key text, kolichestvo numeric,
        tsena numeric, summa numeric, summa_nds numeric) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table information_register_sebestoimost_nomenklatury_record_type (
        period timestamp, active boolean, line_number integer, magazin_key text,
        nomenklatura_key text, tsena numeric) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table document_ustanovka_sebestoimosti (
        ref_key text, magazin_key text, date timestamp, deletion_mark boolean,
        posted boolean) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table document_ustanovka_sebestoimosti_tovary (
        _parent_ref_key text, _parent_line_index integer, nomenklatura_key text,
        tsena numeric) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table accumulation_register_tovary_na_skladah_balance (
        nomenklatura_key text, sklad_key text, kolichestvo_balance numeric,
        rezerv_balance numeric, balance_period timestamp) on commit drop`);
      await tx.$executeRawUnsafe(`create temp table catalog_nomenklatura (ref_key text, description text) on commit drop`);
      await tx.$executeRawUnsafe(`insert into catalog_nomenklatura values ('k1', 'Item One')`);
      // Inventory stock-days must use the handbook's fixed 28-day demand window,
      // even when the selected reporting range starts later.
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
        ('r0', '2026-08-10', false, true, 100, 's1'),
        ('r1', '2026-08-25', false, true, 500, 's1')`);
      // The 10 August sale falls outside the selected range but inside its last 28 days.
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
        ('r0', 'k1', 2, 100, 50), ('r1', 'k1', 4, 200, 50), ('r1', 'n1', null, 50, 50)`);

      await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov values
        ('p1', '2026-08-20', false, true)`);
      // n1 and p1 have no quantity, so they cannot establish a weighted cost.
      await tx.$executeRawUnsafe(`insert into document_postuplenie_tovarov_tovary values
        ('p1', 'k1', 10, 50, 500, 0),
        ('p1', 'n1', null, 100, 100, 0),
        ('p1', 'p1', null, 100, 100, 0)`);

      await tx.$executeRawUnsafe(`insert into accumulation_register_tovary_na_skladah_balance values
        ('b1', 's1', 5, 1, '2026-08-31'),
        ('p1', 's1', 2, 0, '2026-08-31'),
        ('k1', 's1', 6, 1, '2026-08-31')`);
      prisma.$queryRaw = tx.$queryRaw.bind(tx) as typeof prisma.$queryRaw;

      const report = await getInventoryReport({
        period: "day",
        from: new Date("2026-08-24"),
        to: new Date("2026-09-01")
      });
      const byKey = new Map(report.items.map((item) => [item.key, item]));

      // n1 has neither a quantity nor a balance snapshot, so it never appears.
      assert.deepEqual([...byKey.keys()].sort(), ["b1", "k1", "p1"]);

      // Balance-only key: appears with its snapshot, no purchase cost.
      assert.deepEqual(
        [byKey.get("b1")!.stockQty, byKey.get("b1")!.stockCost, byKey.get("b1")!.name],
        [5, 0, "b1"]
      );

      // Quantity-less purchase lines no longer invent an unauditable unit cost.
      assert.deepEqual(
        [byKey.get("p1")!.stockQty, byKey.get("p1")!.stockCost],
        [2, 0]
      );

      // Lifetime quantities and the fixed handbook sales window use different
      // boundaries: the 10 August sale is outside `from` but inside the last 28 days.
      const k1 = byKey.get("k1")!;
      assert.equal(k1.name, "Item One");
      assert.equal(k1.totalPurchased, 10);
      assert.equal(k1.totalSold, 6);
      assert.equal(k1.stockQty, 6);
      assert.equal(k1.stockCost, 300);
      assert.equal(k1.recentSoldQty, 6);
      assert.equal(k1.recentDaysActive, 2);
      assert.equal(k1.dailySalesRate, 6 / 28);
      assert.equal(k1.daysOfStock, 28);
      assert.equal(k1.lastSaleDate, "2026-08-25T00:00:00.000Z");
      // Inventory age is measured against the exclusive `to` bound itself.
      assert.equal(k1.daysSinceLastSale, 7);

      const narrower = await getInventoryReport({
        period: "day",
        from: new Date("2026-08-26"),
        to: new Date("2026-09-01")
      });
      const narrowerK1 = narrower.items.find((item) => item.key === "k1")!;
      assert.deepEqual(
        [narrowerK1.recentSoldQty, narrowerK1.dailySalesRate, narrowerK1.daysOfStock],
        [6, 6 / 28, 28]
      );

      // Equal business timestamps must not let physical row/index order change
      // inventory money. Both costs/prices remain real source candidates.
      await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti values
        ('cost-a', null, '2026-08-30', false, true), ('cost-z', null, '2026-08-30', false, true)`);
      await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti_tovary values
        ('cost-a', 0, 'k1', 40), ('cost-z', 0, 'k1', 60)`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah values
        ('sale-a', '2026-08-26', false, true, 45, 's1'), ('sale-z', '2026-08-26', false, true, 75, 's1')`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
        ('sale-a', 'k1', 1, 45, 45), ('sale-z', 'k1', 1, 75, 75)`);
      const tied = await getInventoryReport({ period: "day", from: new Date("2026-08-24"), to: new Date("2026-09-01") });
      const tiedItem = tied.items.find((item) => item.key === "k1")!;
      assert.equal(tiedItem.stockQty, 6);
      assert.equal(tiedItem.stockCost, 360);
      assert.equal(tiedItem.stockRetailValue, 450);

      await tx.$executeRawUnsafe(`delete from document_ustanovka_sebestoimosti_tovary where _parent_ref_key in ('cost-a', 'cost-z')`);
      await tx.$executeRawUnsafe(`insert into document_ustanovka_sebestoimosti_tovary values
        ('cost-z', 0, 'k1', 60), ('cost-a', 0, 'k1', 40)`);
      await tx.$executeRawUnsafe(`delete from document_otchet_o_roznichnyh_prodazhah_tovary where _parent_ref_key in ('sale-a', 'sale-z')`);
      await tx.$executeRawUnsafe(`insert into document_otchet_o_roznichnyh_prodazhah_tovary values
        ('sale-z', 'k1', 1, 75, 75), ('sale-a', 'k1', 1, 45, 45)`);
      const reordered = await getInventoryReport({ period: "day", from: new Date("2026-08-24"), to: new Date("2026-09-01") });
      const reorderedItem = reordered.items.find((item) => item.key === "k1")!;
      assert.deepEqual([reorderedItem.stockCost, reorderedItem.stockRetailValue], [tiedItem.stockCost, tiedItem.stockRetailValue]);
    }, { timeout: 30000 });
  } finally {
    prisma.$queryRaw = original;
    await prisma.$disconnect();
  }
});

test("reload readiness temporary receipts coverage refuses cached reports", { skip: !process.env.ANALYTICS_TEST_DATABASE_URL }, async () => {
  await verifyReloadConsumer("/sales", "receipts");
});
