import { test } from "node:test";
import type { Prisma } from "@prisma/client";
import type * as CompensationEngine from "../src/services/marketing-compensation.js";

// Real PostgreSQL TEMP fixtures only: source records are never changed.
export async function withCompensationSources(run: (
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

export function observeValuationBatches(prisma: Pick<Prisma.TransactionClient, "$queryRaw">) {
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
