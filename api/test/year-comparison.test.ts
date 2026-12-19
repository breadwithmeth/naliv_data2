import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import type { Row } from "exceljs";
import JSZip from "jszip";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { Prisma } from "@prisma/client";
import { yearComparisonQuerySchema, previousCalendarYear, getYearComparison, certifyYearComparisonReload, comparisonMethodology, writeYearComparisonWorkbook, comparisonPayload, reloadCoverage, preparedReloadReadiness, verifiedReloadReader } from "./year-comparison-fixture.js";

test("calendar-year windows preserve exclusive leap boundaries and reject invalid dates", () => {
  assert.equal(previousCalendarYear("2024-02-29"), "2023-02-28");
  assert.equal(previousCalendarYear("2024-03-01"), "2023-03-01");
  assert.equal(previousCalendarYear("2025-03-01"), "2024-03-01");
  assert.equal(previousCalendarYear("2026-04-01"), "2025-04-01");
  for (const query of [
    { from: "0000-01-01", to: "0000-01-02" },
    { from: "0001-01-01", to: "0001-01-02" },
    { from: "2026-02-29", to: "2026-03-01" },
    { from: "2026-2-01", to: "2026-03-01" },
    { from: "2026-04-01T00:00:00Z", to: "2026-04-02" },
    { from: "2026-04-02", to: "2026-04-02" },
    { from: "2026-04-03", to: "2026-04-02" },
    { from: "2024-01-01", to: "2025-01-02" }
  ]) assert.equal(yearComparisonQuerySchema.safeParse(query).success, false);
  assert.deepEqual(yearComparisonQuerySchema.parse({ from: "2026-04-01", to: "2026-04-03", cohort: "custom" }).comparableStore, []);
});

test("zero-day previous leap window is unavailable without asking the reader to certify an invalid interval", async () => {
  const certification = await certifyYearComparisonReload({ from: "2024-02-28", to: "2024-02-29" }, {
    reloadReader: {
      ...verifiedReloadReader,
      evaluateReloadCoverage: async (kind, window) => {
        assert.ok(window.from < window.to, "The shared reader accepts only non-empty windows");
        return verifiedReloadReader.evaluateReloadCoverage(kind, window);
      }
    }
  });
  assert.deepEqual(certification.periods.previous, { from: "2023-02-28", to: "2023-02-28" });
  assert.deepEqual(certification.coverage.previous, {
    status: "unavailable", requestedFrom: "2023-02-28", requestedToExclusive: "2023-02-28",
    verifiedThrough: null, reason: null
  });
  assert.equal(certification.coverage.current.status, "verified");
});

test("year comparison certifies receipt windows independently without losing a valid current period", async () => {
  const payload = comparisonPayload("2026-06-01", "2026-06-03");
  // Raw observations from an uncertified prior window are not trusted totals.
  payload.aggregates.push({ ...payload.aggregates[0], period: "previous" });
  payload.dataQuality.periods[1] = { ...payload.dataQuality.periods[0], period: "previous" };
  payload.dataQuality.valuation.push({
    period: "previous", sourceStoreKey: "s1", itemKey: "i1", unitCost: 10,
    source: "live-store-register", quantity: 2, revenue: 120, absoluteQuantity: 2, valuedCost: 20
  });
  let query: Prisma.Sql | undefined;
  const client = {
    $queryRaw: async (statement: Prisma.Sql) => { query = statement; return [{ payload }]; }
  } as unknown as Prisma.TransactionClient;
  const report = await getYearComparison(yearComparisonQuerySchema.parse({ from: "2026-06-01", to: "2026-06-03" }), {
    client, presentationGroups: true,
    reloadReader: {
      ...verifiedReloadReader,
      evaluateReloadCoverage: async (kind, window) => {
        assert.equal(kind, "receipts");
        const from = window.from.toISOString().slice(0, 10);
        const to = window.to.toISOString().slice(0, 10);
        return from === "2026-06-01" ? reloadCoverage(from, to, "verified", null, "2026-06-03")
          : reloadCoverage(from, to, "unavailable", "before_horizon", null);
      },
      assertReloadReady: async () => {}
    }
  });
  assert.deepEqual(report.periods, {
    current: { from: "2026-06-01", to: "2026-06-03" },
    previous: { from: "2025-06-01", to: "2025-06-03" }
  });
  assert.deepEqual(report.coverage.map((value) => value.reloadCoverage), [
    { status: "verified", requestedFrom: "2026-06-01", requestedToExclusive: "2026-06-03", verifiedThrough: "2026-06-03", reason: null },
    { status: "unavailable", requestedFrom: "2025-06-01", requestedToExclusive: "2025-06-03", verifiedThrough: null, reason: "before_horizon" }
  ]);
  assert.equal(report.aggregates[0].revenue, 120);
  assert.equal(report.aggregates.some((value) => value.period === "previous"), false);
  assert.equal(report.dataQuality.periods.find((value) => value.period === "previous")!.lineRevenue, null);
  assert.deepEqual(report.dataQuality.valuation, []);
  for (const boundary of ["2026-06-01", "2026-06-03", "2025-06-01", "2025-06-03"]) {
    assert.ok(query!.values.includes(boundary), `Financial query lost original boundary ${boundary}`);
  }

  const output = new PassThrough();
  const bytes = buffer(output);
  await writeYearComparisonWorkbook(report, output);
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(await bytes);
  const combined = loaded.getWorksheet("Категория пиво-энергетик")!;
  assert.equal(combined.getCell("B4").value, "n/a");
  assert.equal(combined.getCell("D4").value, 2);
  assert.equal(combined.getCell("E4").value, 120);
  assert.equal(combined.getCell("F4").result, "n/a");
  const quality = loaded.getWorksheet("Качество данных")!;
  const qualityRow = (label: string) => {
    let result: Row | undefined;
    quality.eachRow((row) => { if (row.getCell(1).value === label) result = row; });
    assert.ok(result, `Missing coverage row ${label}`);
    return result;
  };
  assert.equal(qualityRow("Сертификация загрузки").getCell(2).value, "verified");
  assert.equal(qualityRow("Сертификация загрузки").getCell(3).value, "unavailable");
  assert.equal(qualityRow("Причина сертификации").getCell(3).value, "before_horizon");
  assert.equal(qualityRow("Проверено до (исключая)").getCell(3).value, "n/a");
  const methodology = loaded.getWorksheet("Методология")!;
  const certificationText = (label: string) => {
    let result: unknown;
    methodology.eachRow((row) => { if (row.getCell(1).value === label) result = row.getCell(2).value; });
    assert.equal(typeof result, "string", `Missing methodology row ${label}`);
    return result as string;
  };
  assert.equal(certificationText("Сертификация: Текущий"),
    "verified; запрос [2026-06-01, 2026-06-03); проверено до (исключая): 2026-06-03; причина: n/a");
  assert.equal(certificationText("Сертификация: Предыдущий"),
    "unavailable; запрос [2025-06-01, 2025-06-03); проверено до (исключая): n/a; причина: before_horizon");
});

test("unverified current days and missing ledger reject with reload 503 before reading financial data", async () => {
  const pending = Object.assign(new Error("Источники Чеков ККМ еще загружаются"), {
    code: "ANALYTICS_RELOAD_INCOMPLETE", statusCode: 503
  });
  const client = {
    $queryRaw: async () => { throw new Error("Financial data must not be queried before readiness"); }
  } as unknown as Prisma.TransactionClient;
  for (const readiness of [
    { ...preparedReloadReadiness, status: "reloading" as const },
    { ...preparedReloadReadiness, status: "needs_preparation" as const, from: null, toExclusive: null }
  ]) {
    await assert.rejects(getYearComparison(yearComparisonQuerySchema.parse({ from: "2026-06-01", to: "2026-06-03" }), {
      client, reloadReader: {
        ...verifiedReloadReader,
        getReloadReadiness: async () => readiness,
        evaluateReloadCoverage: async (_kind, window) => reloadCoverage(
          window.from.toISOString().slice(0, 10), window.to.toISOString().slice(0, 10),
          "unavailable", window.from.getUTCFullYear() === 2026 ? "reloading" : "before_horizon", null
        ),
        assertReloadReady: async (requirement) => {
          assert.equal(requirement.kind, "receipts");
          assert.equal(requirement.from!.toISOString(), "2026-06-01T00:00:00.000Z");
          assert.equal(requirement.to!.toISOString(), "2026-06-03T00:00:00.000Z");
          throw pending;
        }
      }
    }), (error: unknown) => error === pending && pending.statusCode === 503 && pending.code === "ANALYTICS_RELOAD_INCOMPLETE");
  }
});

test("failed ledger metadata refuses comparison windows beyond the frozen horizon", async () => {
  const failure = Object.assign(new Error("Журнал загрузки недоступен"), { statusCode: 503, code: "ANALYTICS_RELOAD_INCOMPLETE" });
  await assert.rejects(certifyYearComparisonReload({ from: "2026-12-01", to: "2026-12-02" }, {
    reloadReader: {
      ...verifiedReloadReader,
      getReloadReadiness: async () => ({ ...preparedReloadReadiness, status: "blocked" }),
      assertReloadReady: async () => { throw failure; }
    }
  }), error => error === failure);
});

test("open current days remain partially certified even when every day has observed receipts", async () => {
  const payload = comparisonPayload("2026-11-11", "2026-11-14");
  const client = { $queryRaw: async () => [{ payload }] } as unknown as Prisma.TransactionClient;
  const report = await getYearComparison(yearComparisonQuerySchema.parse({ from: "2026-11-11", to: "2026-11-14" }), {
    client, reloadReader: {
      ...verifiedReloadReader,
      evaluateReloadCoverage: async (_kind, window) => {
        const from = window.from.toISOString().slice(0, 10);
        const to = window.to.toISOString().slice(0, 10);
        return from === "2026-11-11" ? reloadCoverage(from, to, "partial", "open_period", "2026-11-12")
          : reloadCoverage(from, to, "unavailable", "before_horizon", null);
      },
      assertReloadReady: async () => {}
    }
  });
  const current = report.coverage.find((value) => value.period === "current")!;
  assert.equal(current.status, "observed");
  assert.deepEqual(current.reloadCoverage, {
    status: "partial", requestedFrom: "2026-11-11", requestedToExclusive: "2026-11-14",
    verifiedThrough: "2026-11-12", reason: "open_period"
  });
  assert.equal(report.periods.current.to, "2026-11-14");
});

test("uncovered pre-horizon periods retain unavailable certification and missing financial values", async () => {
  const payload = comparisonPayload("2025-04-01", "2025-04-03");
  payload.aggregates = [];
  payload.coverage = payload.coverage.map((value) => ({
    ...value, coveredDays: 0, receiptCount: 0, status: "empty", dateFrom: null, dateTo: null
  }));
  payload.dataQuality.periods = payload.dataQuality.periods.map((value) => ({
    ...value, headerRevenue: null, lineRevenue: null, difference: null, valuedCost: null,
    unvaluedRevenue: null, estimatedGrossIncome: null
  }));
  const client = { $queryRaw: async () => [{ payload }] } as unknown as Prisma.TransactionClient;
  const report = await getYearComparison(yearComparisonQuerySchema.parse({ from: "2025-04-01", to: "2025-04-03" }), {
    client, reloadReader: {
      ...verifiedReloadReader,
      evaluateReloadCoverage: async (_kind, window) => reloadCoverage(
        window.from.toISOString().slice(0, 10), window.to.toISOString().slice(0, 10), "unavailable", "before_horizon", null
      ),
      assertReloadReady: async () => { throw new Error("Wholly pre-horizon periods must not be gated"); }
    }
  });
  assert.deepEqual(report.coverage.map((value) => value.reloadCoverage.status), ["unavailable", "unavailable"]);
  assert.deepEqual(report.aggregates, []);
  assert.ok(report.dataQuality.periods.every((value) => value.lineRevenue === null && value.estimatedGrossIncome === null));
});

test("mixed pre-horizon windows guard only recovery days while retaining the original financial window", async () => {
  const payload = comparisonPayload("2026-05-31", "2026-06-03");
  for (const pending of [true, false]) {
    let query: Prisma.Sql | undefined;
    const client = {
      $queryRaw: async (statement: Prisma.Sql) => {
        assert.equal(pending, false, "Pending historical recovery must reject before the financial query");
        query = statement;
        return [{ payload }];
      }
    } as unknown as Prisma.TransactionClient;
    const request = getYearComparison(yearComparisonQuerySchema.parse({ from: "2026-05-31", to: "2026-06-03" }), {
      client, reloadReader: {
        ...verifiedReloadReader,
        evaluateReloadCoverage: async (_kind, window) => reloadCoverage(
          window.from.toISOString().slice(0, 10), window.to.toISOString().slice(0, 10), "unavailable", "before_horizon", null
        ),
        assertReloadReady: async (requirement) => {
          assert.equal(requirement.from!.toISOString(), "2026-06-01T00:00:00.000Z");
          assert.equal(requirement.to!.toISOString(), "2026-06-03T00:00:00.000Z");
          if (pending) throw Object.assign(new Error("Не завершена загрузка Чеков ККМ"), {
            code: "ANALYTICS_RELOAD_INCOMPLETE", statusCode: 503
          });
        }
      }
    });
    if (pending) {
      await assert.rejects(request, (error: unknown) => typeof error === "object" && error !== null
        && "code" in error && error.code === "ANALYTICS_RELOAD_INCOMPLETE"
        && "statusCode" in error && error.statusCode === 503);
    } else {
      const report = await request;
      assert.equal(report.periods.current.from, "2026-05-31");
      assert.equal(report.coverage[0].reloadCoverage.status, "unavailable");
      assert.deepEqual(report.aggregates, []);
      assert.ok(report.dataQuality.periods.every((value) => value.lineRevenue === null));
      assert.ok(query!.values.includes("2026-05-31"));
      assert.ok(query!.values.includes("2026-06-03"));
    }
  }
});

test("uncovered historical periods after the frozen horizon do not expose observed financial totals", async () => {
  const payload = comparisonPayload("2026-07-01", "2026-07-03");
  payload.dataQuality.valuation.push({
    period: "current", sourceStoreKey: "s1", itemKey: "i1", unitCost: 10,
    source: "live-store-register", quantity: 2, revenue: 120, absoluteQuantity: 2, valuedCost: 20
  });
  const client = { $queryRaw: async () => [{ payload }] } as unknown as Prisma.TransactionClient;
  const report = await getYearComparison(yearComparisonQuerySchema.parse({ from: "2026-07-01", to: "2026-07-03" }), {
    client, reloadReader: {
      ...verifiedReloadReader,
      getReloadReadiness: async () => ({ ...preparedReloadReadiness, toExclusive: "2026-06-03" }),
      evaluateReloadCoverage: async (_kind, window) => reloadCoverage(
        window.from.toISOString().slice(0, 10), window.to.toISOString().slice(0, 10), "unavailable",
        window.from.getUTCFullYear() === 2026 ? "reloading" : "before_horizon", null
      ),
      assertReloadReady: async () => { throw new Error("A wholly post-horizon window must not be gated"); }
    }
  });
  assert.equal(report.coverage[0].coveredDays, 2);
  assert.equal(report.coverage[0].reloadCoverage.status, "unavailable");
  assert.deepEqual(report.aggregates, []);
  assert.deepEqual(report.dataQuality.valuation, []);
  assert.equal(report.dataQuality.periods[0].lineRevenue, null);
});

test("Excel zero-base changes and absent periods are n/a with numeric formulas cached", async () => {
  const report = {
    periods: { current: { from: "2026-04-01", to: "2026-04-02" }, previous: { from: "2025-04-01", to: "2025-04-02" } },
    stores: [{ key: "key:s1", name: "=1+1", city: "Город", sourceStoreKeys: ["s1"], comparableByActivity: true }],
    coverage: (["current", "previous"] as const).map((period) => ({
      period, coveredDays: 1, expectedDays: 1, receiptCount: 1, status: "observed" as const,
      dateFrom: period === "current" ? "2026-04-01" : "2025-04-01",
      dateTo: period === "current" ? "2026-04-01" : "2025-04-01", missingDays: [],
      reloadCoverage: period === "current" ? reloadCoverage("2026-04-01", "2026-04-02", "verified", null, "2026-04-02")
        : reloadCoverage("2025-04-01", "2025-04-02", "verified", null, "2025-04-02")
    })),
    cohort: { mode: "observed" as const, selectedStoreKeys: ["key:s1"] },
    aggregates: (["current", "previous"] as const).flatMap((period) => (["store", "city", "all", "cohort"] as const).map((scope) => ({
      period, scope, scopeKey: scope === "store" ? "key:s1" : scope === "city" ? "Город" : scope,
      groupKind: "comparison" as const, groupKey: "combined", quantity: period === "current" ? 2 : 0,
      revenue: period === "current" ? 100 : 0, estimatedCost: 0, estimatedGrossIncome: period === "current" ? 100 : 0,
      valuedCost: 0, valuedRevenue: period === "current" ? 100 : 0, unvaluedRevenue: 0,
      absoluteQuantity: period === "current" ? 2 : 0, unvaluedQuantity: 0, lineCount: 1, receiptCount: 1,
      avgQuantityPerReceipt: period === "current" ? 2 : 0, avgAmountPerReceipt: period === "current" ? 100 : 0
    }))),
    dataQuality: {
      periods: (["current", "previous"] as const).map((period) => ({ period, headerRevenue: 0, lineRevenue: 0, difference: 0, headerCount: 1, positiveSaleReceiptCount: 1, returnReceiptCount: 0, receiptsWithoutLines: 0, lineCount: 1, absoluteQuantity: 0, unvaluedQuantity: 0, valuedCost: 0, unvaluedRevenue: 0, estimatedGrossIncome: 0 })),
      global: { dateFrom: "2025-04-01", dateTo: "2026-04-01", coveredDays: 2 },
      sourceStores: [{ key: "s1", name: "=1+1", physicalKey: "key:s1", city: "Город" }], taxonomy: [], valuation: []
    }, generatedAt: "2026-10-03T00:00:00Z", methodology: [...comparisonMethodology]
  };
  const output = new PassThrough();
  const bytes = buffer(output);
  await writeYearComparisonWorkbook(report, output);
  const workbookBytes = await bytes;
  const archive = await JSZip.loadAsync(workbookBytes);
  // OOXML CT_SheetPr is ordered; Excel repairs worksheets with outlinePr
  // after pageSetUpPr even though tolerant workbook readers accept them.
  const sheetPropertyOrder: Record<string, number> = { tabColor: 0, outlinePr: 1, pageSetUpPr: 2 };
  for (const part of archive.filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))) {
    const xml = await part.async("string");
    const properties = /<sheetPr(?:\s[^>]*)?>([\s\S]*?)<\/sheetPr>/.exec(xml)?.[1] ?? "";
    const children = [...properties.matchAll(/<(\w+)(?:\s|\/|>)/g)].map((match) => match[1]);
    for (let index = 1; index < children.length; index++) {
      assert.ok(sheetPropertyOrder[children[index - 1]] < sheetPropertyOrder[children[index]],
        `${part.name}: invalid sheetPr child order: ${children.join(", ")}`);
    }
  }
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(workbookBytes);
  const combined = loaded.getWorksheet("Категория пиво-энергетик")!;
  assert.equal(combined.getCell("A4").value, "* =1+1");
  assert.equal(combined.getCell("A4").type, ExcelJS.ValueType.String);
  assert.equal(combined.getCell("B4").type, ExcelJS.ValueType.Number);
  assert.equal(combined.getCell("F4").result, 2);
  assert.equal(combined.getCell("H4").result, "n/a");
  assert.equal(combined.getCell("I4").result, "n/a");
  assert.equal(combined.getCell("P4").result, 0);
  assert.equal(combined.getCell("Q4").result, 2);
  assert.equal(combined.getCell("R4").result, "n/a");
  assert.equal(loaded.getWorksheet("пиво бут")!.getCell("B4").value, "n/a");
  assert.equal(loaded.getWorksheet("пиво бут")!.getCell("F4").result, "n/a");
  assert.deepEqual(loaded.worksheets.slice(0, 9).map((sheet) => sheet.name), [
    "Категория пиво-энергетик", "Пивной напиток", "пиво бут", "пиво жб", "пиво розлив", "Разливные напитки", "Энергетический напиток", "Доли продажи общие", "Доли продаж внутри группы"
  ]);
  for (const sheet of loaded.worksheets) sheet.eachRow((row) => row.eachCell((cell) => assert.notEqual(cell.type, ExcelJS.ValueType.Error)));
});
