import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { EMPTY_GUID } from "../src/services/turnover-catalog.js";
import { selectMonthSources, type MonthSourceCard } from "../src/services/turnover-month-source-selection.js";
import type { MonthFacts } from "../src/services/turnover-month-domain.js";
import type { MonthFilters } from "../src/services/turnover-month-types.js";

const scope = (filters: Partial<MonthFilters> = {}): MonthFilters => ({ store: [], category: [],
  storeScope: "retail", excludeZero: false, includeIncomplete: true, splitByStore: false, ...filters });
const card = (key: string, fields: Partial<MonthSourceCard> = {}): MonthSourceCard => ({
  key, name: key, parent: null, folder: false, article: null, code: null, brand: null, group: null, unitKey: null, ...fields
});
const stores = [
  { key: "live", name: "ТОО Один г. Астана ул. Мира, 1", priceKind: "local-kind" },
  { key: "alias", name: "ТОО Два г.Астана  ул. Мира, 1", priceKind: null },
  { key: "donor", name: "г. Астана ул. Мира, 10", priceKind: "donor-kind" },
  { key: "office", name: "Офис", priceKind: "office-kind" }
];
const directory = { stores, active: ["live", "donor"],
  kinds: [{ key: "local-kind", name: "Local" }, { key: "donor-kind", name: "Donor" }, { key: "office-kind", name: "Office" }] };

// An exact address or one legal entity must never select a similar address or drop a non-selling alias.
test("November selects exact physical outlets while retaining independent retail donors", () => {
  const raw = { ...directory, cards: [], groups: [] };
  for (const key of ["alias", "address:г.астана ул. мира, 1"]) {
    const selected = selectMonthSources(raw, scope({ store: [key] }));
    assert.deepEqual(selected.stores.map(s => s.key).sort(), ["alias", "live"]);
    assert.deepEqual(selected.donorStores.map(s => s.key).sort(), ["alias", "donor", "live"]);
  }
  assert.deepEqual(selectMonthSources(raw, scope()).stores.map(s => s.key).sort(), ["alias", "donor", "live"]);
  assert.deepEqual(selectMonthSources(raw, scope({ storeScope: "all" })).stores.map(s => s.key).sort(), ["alias", "donor", "live", "office"]);
  assert.deepEqual(selectMonthSources(raw, scope({ store: ["not-a-store"] })).stores, []);
});

test("an explicitly selected non-retail outlet keeps its own price kind without becoming a network donor", () => {
  const selected = selectMonthSources({ ...directory, cards: [], groups: [] }, scope({ store: ["office"] }));
  assert.deepEqual(selected.stores.map(s => s.key), ["office"]);
  assert.deepEqual(selected.donorStores.map(s => s.key).sort(), ["alias", "donor", "live"]);
  assert.deepEqual(selected.kinds.map(kind => kind.key).sort(), ["donor-kind", "local-kind", "office-kind"]);
});

// This catches narrowing by only one filter, a non-recursive category matcher, and a direct SKU escaping filters.
test("November SKU discovery intersects folder/group descendants, brand and catalog search", () => {
  const raw = { ...directory,
    cards: [card("folder", { folder: true }), card("branch", { folder: true, parent: "folder" }),
      card("sku-1", { name: "Молочный стаут", article: "АрТ-25", code: "00КОД", brand: "b", parent: "branch" }),
      card("wrong-brand", { code: "00КОД", brand: "c", parent: "branch" }),
      card("wrong-category", { code: "00КОД", brand: "b" }),
      card("wrong-search", { code: "001", brand: "b", parent: "branch" }),
      card("group-sku", { group: "group-child", brand: EMPTY_GUID }),
      card("bar", { name: "Бар", folder: true }), card("excluded", { name: "00КОД", parent: "bar", brand: "b" })],
    groups: [card("group", { folder: true }), card("group-child", { folder: true, parent: "group" })] };
  for (const search of ["молочный", "арт-25", "00код", "SKU-1"]) {
    const selected = selectMonthSources(raw, scope({ category: ["folder"], brand: "b", search }));
    assert.deepEqual(selected.candidateSkuKeys(), ["sku-1"]);
    assert.deepEqual(selected.candidateSkuKeys("wrong-brand"), []);
  }
  assert.deepEqual(selectMonthSources(raw, scope({ category: ["group"], brand: "__unknown__" })).candidateSkuKeys(), ["group-sku"]);
  assert.deepEqual(selectMonthSources(raw, scope({ sku: "sku-1", search: "missing" })).candidateSkuKeys(), []);
  assert.deepEqual(selectMonthSources(raw, scope({ sku: "sku-1" })).candidateSkuKeys("wrong-category"), []);
  assert.deepEqual(selectMonthSources(raw, scope({ sku: "excluded" })).candidateSkuKeys(), []);
  assert.deepEqual(selectMonthSources(raw, scope({ sku: "source-only" })).candidateSkuKeys(), ["source-only"]);
});

const testDatabase = process.env.ANALYTICS_TEST_DATABASE_URL;
test("November SQL applies the warehouse to all movements without losing donor prices or pre-netting activity", {
  skip: !testDatabase
}, async () => {
  process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/nalivdata";
  process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
  process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
  process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
  process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
  process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
  // The source imports a config singleton that must not evaluate before fixture configuration.
  const { config } = await import("../src/config.js");
  const { readMonthFactBatches } = await import("../src/services/turnover-month-source.js");
  const db = new PrismaClient({ datasources: { db: { url: testDatabase! } } });
  const schema = config.PGSCHEMA;
  config.PGSCHEMA = "pg_temp";
  try {
    await db.$transaction(async tx => {
      const [target] = await tx.$queryRaw<{ name: string }[]>`select current_database() as name`;
      assert.equal(target?.name, "nalivdata", "Temporary turnover fixtures are authorized only in nalivdata");
      const line = `(ref_key text, "_parent_ref_key" text, nomenklatura_key text, harakteristika_key text, sklad_key text, kolichestvo numeric, summa numeric)`;
      const header = "(ref_key text, date timestamp, magazin_key text, posted boolean, deletion_mark boolean";
      const priceLine = `(ref_key text, "_parent_ref_key" text, "_parent_line_index" integer, line_number integer, nomenklatura_key text, harakteristika_key text, tsena numeric`;
      const definitions = [
        "catalog_sklady (ref_key text, magazin_key text)",
        "accumulation_register_tovary_na_skladah_balance (balance_period timestamp, sklad_key text, nomenklatura_key text, harakteristika_key text, kolichestvo_balance numeric)",
        `document_otchet_o_roznichnyh_prodazhah ${header})`,
        `document_otchet_o_roznichnyh_prodazhah_tovary ${line}`,
        `document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary ${line}`,
        `document_postuplenie_tovarov ${header}, sklad_key text)`,
        `document_postuplenie_tovarov_tovary ${line}`,
        `document_chek_kkm ${header}, otchet_o_roznichnyh_prodazhah_key text)`,
        `document_chek_kkm_tovary (ref_key text, "_parent_ref_key" text, nomenklatura_key text, kolichestvo numeric, summa numeric)`,
        "information_register_sebestoimost_nomenklatury_record_type (period timestamp, active boolean, magazin_key text, nomenklatura_key text, harakteristika_key text, tsena numeric, line_number integer, recorder text)",
        `document_ustanovka_sebestoimosti ${header})`,
        `document_ustanovka_sebestoimosti_tovary ${priceLine})`,
        `document_ustanovka_tsen_nomenklatury ${header})`,
        `document_ustanovka_tsen_nomenklatury_tovary ${priceLine}, vid_tseny_key text, upakovka_key text)`,
        `document_pereschet_tovarov ${header})`,
        `document_pereschet_tovarov_tovary ${priceLine})`
      ];
      await tx.$executeRawUnsafe(`do $fixture$ begin
        ${definitions.map(definition => `create temp table ${definition} on commit drop;`).join("\n")}
      insert into pg_temp.catalog_sklady values ('wanted','alias'),('other','live'),('foreign','donor');
      insert into pg_temp.accumulation_register_tovary_na_skladah_balance values
        ('2026-11-01','wanted','product','',1.25),('2026-11-01','other','product','',99),
        ('2026-11-01','wanted','canceled','',2.50),('2026-11-01','wanted','canceled','',-2.50),
        ('2026-11-01','wanted','unknown','',null),('2026-11-01','wanted','quiet','',0),
        ('2026-11-01','wanted','checked','',0),('2026-11-01','wanted','linked-check','',0),('2026-11-01','wanted','away','',0),
        ('2026-11-01','wanted','unlocated-sale','',0),('2026-11-01','wanted','unlocated-return','',0),('2026-11-01','wanted','unlocated-purchase','',0);
      insert into pg_temp.document_otchet_o_roznichnyh_prodazhah values
        ('shift','2026-11-02','live',true,false),('away-shift','2026-11-02','donor',true,false);
      insert into pg_temp.document_otchet_o_roznichnyh_prodazhah_tovary values
        ('sale','shift','product','','wanted',2,9007199254740993.10),('other-sale','shift','product','','other',99,99),
        ('foreign-sale','away-shift','product','','wanted',98,98),('unlocated','shift','unlocated-sale','',null,1,10),
        ('known-elsewhere','shift','away','','other',1,10);
      insert into pg_temp.document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary values
        ('return','shift','product','','wanted',1,5.05),('other-return','shift','product','','other',99,99),
        ('return-only','shift','return-only','','wanted',2,0),('unlocated','shift','unlocated-return','',null,1,10);
      insert into pg_temp.document_postuplenie_tovarov values
        ('receipt','2026-11-03','live',true,false,'wanted'),('other-receipt','2026-11-03','live',true,false,'other'),
        ('unlocated','2026-11-03','live',true,false,null);
      insert into pg_temp.document_postuplenie_tovarov_tovary values
        ('line','receipt','product','','other',4,12.34),('other-line','other-receipt','product','','wanted',99,99),
        ('unknown-receipt','receipt','purchase-only','','other',0,null),
        ('line','unlocated','unlocated-purchase','','other',1,10);
      insert into pg_temp.document_chek_kkm values
        ('check','2026-11-02','alias',true,false,'shift'),('foreign-check','2026-11-02','donor',true,false,'away-shift'),
        ('linked-check','2026-11-02','donor',true,false,'shift'),
        ('unposted','2026-11-02','alias',false,false,'shift'),('next-month','2026-12-01','alias',true,false,'shift');
      insert into pg_temp.document_chek_kkm_tovary values
        ('line','check','checked',0,null),('line','foreign-check','away',0,null),('line','linked-check','linked-check',0,0),
        ('line','unposted','quiet',1,1),('line','next-month','quiet',1,1);
      insert into pg_temp.document_ustanovka_tsen_nomenklatury values ('document','2026-11-11','donor',true,false);
      insert into pg_temp.document_ustanovka_tsen_nomenklatury_tovary values
        ('line','document',1,1,'product','',3.25,'donor-kind',''),('grid','document',2,2,'product','',0,'local-kind','');
      end $fixture$`);
      const raw = { ...directory, cards: [], groups: [] };
      const selected = selectMonthSources(raw, scope({ store: ["alias"], warehouse: "wanted", excludeZero: true }));
      const facts: MonthFacts[] = [];
      for await (const batch of readMonthFactBatches(tx, selected)) facts.push(batch);
      assert.deepEqual(facts.flatMap(b => b.stock).map(s => [s.sku, s.store, s.quantity]),
        [["canceled", "alias", "0.00"], ["checked", "alias", "0"], ["linked-check", "alias", "0"], ["product", "alias", "1.25"], ["unknown", "alias", null],
          ["unlocated-purchase", "alias", "0"], ["unlocated-return", "alias", "0"], ["unlocated-sale", "alias", "0"]]);
      assert.deepEqual(facts.flatMap(b => b.activeSkus ?? []), ["canceled", "checked", "linked-check", "product", "purchase-only", "return-only", "unknown", "unlocated-purchase", "unlocated-return", "unlocated-sale"]);
      assert.deepEqual(facts.flatMap(b => b.sales).map(s => [s.sku, s.store, s.saleQty, s.returnQty, s.gross, s.refund]),
        [["product", "live", "2", "1", "9007199254740993.10", "5.05"], ["return-only", "live", "0", "2", "0", "0"]]);
      assert.deepEqual(facts.flatMap(b => b.purchases).map(p => [p.sku, p.quantity, p.amount]),
        [["product", "4", "12.34"], ["purchase-only", "0", null]]);
      assert.deepEqual(facts.flatMap(b => b.prices).map(p => [p.kind, p.price]), [["donor-kind", "3.25"]]);
      const empty = selectMonthSources(raw, scope({ store: ["alias"], warehouse: "does-not-exist" }));
      for await (const batch of readMonthFactBatches(tx, empty, "product")) {
        assert.fail(`Out-of-scope warehouse unexpectedly produced SKU facts: ${JSON.stringify(batch.stock)}`);
      }
    }, { timeout: 30_000 });
  } finally {
    config.PGSCHEMA = schema;
    await db.$disconnect();
  }
});
