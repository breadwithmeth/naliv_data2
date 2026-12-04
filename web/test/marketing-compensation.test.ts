import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompensationResults, MarketingCompensation } from "../src/MarketingCompensation";
import { api } from "../src/api";
import type {
  CompensationActivity, CompensationBranch, CompensationRow, CompensationTotals, MarketingCompensationReport
} from "../src/api";
import { emptyZip } from "./workbook-fixture";

function totals(compensation: number | null, knownCompensation = compensation ?? 0, incompleteRows = 0): CompensationTotals {
  return { compensation, knownCompensation, incompleteRows };
}

function row(overrides: Partial<CompensationRow> = {}): CompensationRow {
  return {
    itemKey: "product-1", characteristicKey: "characteristic-1", name: "Товар с разными ценами",
    barcode: "0012345678901", price: 100, discountPct: 20, unitCompensation: 20,
    quantity: 10, compensation: 200, from: "2026-11-01", to: "2026-11-04", issues: [],
    ...overrides
  };
}

function branch(overrides: Partial<CompensationBranch> = {}): CompensationBranch {
  return {
    key: "store-1", name: "Магазин с продажами", rows: [row()], hasSales: true, hasReturns: false,
    totals: totals(200), issues: [], ...overrides
  };
}

function activity(key: string, name: string, overrides: Partial<CompensationActivity> = {}): CompensationActivity {
  return {
    key, name, number: "private-document-17", startsOn: "2026-10-01", endsOn: "2026-11-30",
    from: "2026-11-01", to: "2026-11-04", branches: [branch()], totals: totals(200), issues: [],
    ...overrides
  };
}

function inactiveActivity(): CompensationActivity {
  return activity("inactive", "Пустая акция", {
    branches: [branch({ key: "empty-store", name: "Пустой магазин", rows: [], hasSales: false, totals: totals(0) })],
    totals: totals(0)
  });
}

function report(activities: CompensationActivity[] = [activity("sales", "Акция с продажами"), inactiveActivity()]): MarketingCompensationReport {
  return {
    from: "2026-11-01", to: "2026-11-04", activityKey: null, calculationMode: "purchase-title", activities,
    coverage: { status: "verified", requestedFrom: "2026-11-01", requestedToExclusive: "2026-11-04", from: "2026-11-01", toExclusive: "2026-11-04" },
    // Server totals deliberately differ from fixture rows: presentation must not aggregate money.
    totals: totals(987.65), issues: []
  };
}

function render(data: MarketingCompensationReport, showInactive = false): string {
  return renderToStaticMarkup(createElement(CompensationResults, { report: data, showInactive }));
}

function overall(html: string): string {
  const match = html.match(/<section[^>]*aria-label="Общий итог компенсаций"[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(match, "overall compensation summary is available");
  return match[1];
}

test("inactive activities are omitted by default and returned by the local visibility option", () => {
  const data = report();
  const compact = render(data);
  assert.match(compact, /Акция с продажами/);
  assert.doesNotMatch(compact, /Пустая акция/);
  assert.match(render(data, true), /Пустая акция/);
  assert.match(overall(compact), /987,65\s*₸/);
  assert.doesNotMatch(overall(compact), /200,00/);
});

test("an explicitly selected inactive activity stays visible with an honest empty message", () => {
  const data = report([inactiveActivity()]);
  data.activityKey = "inactive";
  data.totals = totals(0);
  const html = render(data);
  assert.match(html, /Пустая акция/);
  assert.match(html, /За выбранный период продаж и возвратов не было/);
  assert.doesNotMatch(html, /Нужна проверка|role="alert"/);
});

test("all safely inactive activities yield an empty result rather than an error", () => {
  const data = report([inactiveActivity()]);
  data.totals = totals(0);
  const html = render(data);
  assert.match(html, /За выбранный период продаж и возвратов не было/);
  assert.doesNotMatch(html, /Пустая акция|role="alert"|Не удалось/);
  assert.match(overall(html), /0,00\s*₸/);
});

test("known compensation is never presented as the full total when calculation is incomplete", () => {
  const data = report([activity("unknown", "Акция без полного расчёта", {
    totals: totals(200, 73.25, 2)
  })]);
  data.totals = totals(987.65, 73.25, 2);
  data.includeIncomplete = true;
  const html = render(data);
  const summary = overall(html);
  assert.match(summary, /Рассчитанная часть<\/dt><dd>/);
  assert.doesNotMatch(summary, /Не рассчитано|Нужна проверка|role="alert"/);
  assert.match(summary, /73,25\s*₸/);
  assert.match(summary, /Строк без расчёта: 2/);
  assert.doesNotMatch(summary, /987,65/);
  assert.match(html, /Акция без полного расчёта/);
});

test("unknown scopes and unresolved quantity rows are retained despite false movement flags", () => {
  const data = report([
    activity("no-branches", "Неопределённые магазины", { branches: [], totals: totals(null) }),
    activity("null-quantity", "Неизвестное количество", {
      branches: [branch({ rows: [row({ quantity: null, compensation: null })], hasSales: false, totals: totals(null, 0, 1) })],
      totals: totals(null, 0, 1)
    }),
    activity("scope-issue", "Непроверенный охват", {
      branches: inactiveActivity().branches, totals: totals(0),
      issues: [{ code: "coverage", message: "Проверьте доступность отчёта источника." }]
    })
  ]);
  data.totals = totals(null, 0, 1);
  data.includeIncomplete = true;
  data.issues = [{ code: "report-check", message: "Общее ограничение источника сохраняется." }];
  const html = render(data);
  for (const name of ["Неопределённые магазины", "Неизвестное количество", "Непроверенный охват"]) {
    assert.ok(html.includes(name), `${name} remains available`);
  }
  assert.match(html, /Общее ограничение источника сохраняется/);
  assert.match(html, /Нет рассчитанных строк/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|>)/);
});

test("zero compensation sales, fully returned sales and return-only adjustments are not hidden", () => {
  const data = report([
    activity("zero-price", "Продажа с нулевой компенсацией", { totals: totals(0) }),
    activity("net-zero", "Продажа и полный возврат", {
      branches: [branch({ hasReturns: true, rows: [row({ quantity: 0, compensation: 0 })], totals: totals(0) })],
      totals: totals(0)
    }),
    activity("returns", "Возвратная акция", {
      branches: [branch({ hasSales: false, hasReturns: true, rows: [row({ quantity: -4, compensation: -80 })], totals: totals(-80) })],
      totals: totals(-80)
    })
  ]);
  const html = render(data);
  for (const name of ["Продажа с нулевой компенсацией", "Продажа и полный возврат", "Возвратная акция"]) {
    assert.ok(html.includes(name), `${name} remains available`);
  }
  assert.match(html, /Только возвраты \/ корректировки/);
  assert.match(html, /-80,00\s*₸/);
});

test("incomplete status takes priority over the return-only label", () => {
  const data = report([activity("returns", "Неполный возврат", {
    branches: [branch({ hasSales: false, hasReturns: true, totals: totals(null, -80, 1) })],
    totals: totals(null, -80, 1)
  })]);
  data.totals = totals(null, -80, 1);
  const html = render(data);
  assert.match(html, /-80,00\s*₸/);
  assert.match(html, /Рассчитанная часть/);
  assert.doesNotMatch(html, /Только возвраты \/ корректировки/);
});

test("activity stores and product calculation are closed initially and technical identifiers stay off the first screen", () => {
  const data = report([activity("sales", "Компактная акция", {
    branches: [branch({ rows: [row(), row({ price: 125, unitCompensation: 25, compensation: 250 })] })]
  })]);
  const html = render(data);
  assert.match(html, /<table[^>]*aria-label="Акции"/);
  assert.match(html, /aria-expanded="false"[^>]*>.*Компактная акция.*<\/button>/);
  assert.doesNotMatch(html, /Товар с разными ценами|characteristic-1|0012345678901|private-document-17/);
  assert.match(html, /01\.11\.2026 — 03\.11\.2026/);
  assert.doesNotMatch(html, /04\.11\.2026/);
});

test("a missing-coverage branch is not mistaken for a safely inactive activity", () => {
  const data = report([activity("coverage", "Акция с неподтверждёнными данными", {
    branches: [branch({
      rows: [], hasSales: false, totals: totals(null),
      issues: [{ code: "missing_coverage", message: "В расчётном периоде нет отчёта источника." }]
    })],
    totals: totals(null)
  })]);
  data.totals = totals(null);
  data.includeIncomplete = true;
  const html = render(data);
  assert.match(html, /Акция с неподтверждёнными данными/);
  assert.match(html, /Нет рассчитанных строк/);
  assert.doesNotMatch(html, /За выбранный период продаж и возвратов не было/);
});

test("report-level limitations stay visible when all safely inactive activity blocks are hidden", () => {
  const data = report([inactiveActivity()]);
  data.totals = totals(null, 0);
  data.includeIncomplete = true;
  data.issues = [{ code: "missing_source", message: "Общий источник для расчёта недоступен." }];
  const html = render(data);
  assert.match(overall(html), /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
  assert.match(overall(html), /Нет рассчитанных строк/);
  assert.match(html, /Подробности проверки отчёта \(1\)/);
  assert.match(html, /Общий источник для расчёта недоступен/);
  assert.doesNotMatch(html, /За выбранный период продаж и возвратов не было|<details[^>]*\sopen(?:=|>)/);
});

test("default results exclude all-unusable scopes and distinguish filtered emptiness from no movement", () => {
  const data = report([activity("unknown", "Неизвестная акция", {
    branches: [branch({ rows: [row({ price: null, compensation: null })], totals: totals(null, 0, 1) })],
    totals: totals(null, 0, 1)
  })]);
  data.activityKey = "unknown";
  data.totals = totals(null, 0, 1);
  const html = render(data);
  assert.doesNotMatch(html, /<span>Неизвестная акция<\/span>|За выбранный период продаж и возвратов не было|Итого компенсация<\/dt><dd>Не рассчитано/);
  assert.match(html, /Строк без расчёта: 1/);
  assert.match(html, /Включить строки без полного расчёта/);
  assert.match(overall(html), /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
  assert.match(overall(html), /Нет рассчитанных строк/);
  data.includeIncomplete = true;
  const restored = render(data);
  assert.match(restored, /<span>Неизвестная акция<\/span>/);
  assert.match(overall(restored), /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
  assert.match(overall(restored), /Нет рассчитанных строк/);
});

test("default mixed results use authoritative calculated part without an unavailable full-total cell", () => {
  const data = report([activity("mixed", "Смешанный расчёт", {
    branches: [branch({ rows: [row({ barcode: null }), row({ quantity: null, compensation: null })], totals: totals(null, 73.25, 1) })],
    totals: totals(null, 73.25, 1)
  })]);
  data.totals = totals(null, 73.25, 1);
  const html = render(data);
  assert.match(html, /Смешанный расчёт/);
  assert.match(html, /Строк без расчёта: 1/);
  assert.match(overall(html), /Рассчитанная часть/);
  assert.match(overall(html), /73,25\s*₸/);
  assert.doesNotMatch(overall(html), /Не рассчитано|200,00/);
});

test("default filtered result cannot promote an authoritative source amount to a full visible total", () => {
  const data = report([activity("mixed", "Отфильтрованный расчёт", {
    branches: [branch({ rows: [row(), row({ discountPct: Number.NaN })] })]
  })]);
  const html = render(data);
  assert.match(overall(html), /Рассчитанная часть/);
  assert.match(overall(html), /987,65\s*₸/);
  assert.doesNotMatch(overall(html), /Итого компенсация/);
  assert.match(html, /Строк без расчёта: 1/);
});

test("a calculated net zero remains visible alongside unpriced movements", () => {
  const zero = totals(null, 0, 1);
  const data = report([activity("net-zero", "Акция с полным возвратом", {
    branches: [branch({ hasReturns: true, rows: [
      row({ quantity: 0, compensation: 0 }), row({ price: null, compensation: null })
    ], totals: zero })],
    totals: zero
  })]);
  data.totals = zero;
  for (const includeIncomplete of [false, true]) {
    const summary = overall(render({ ...data, includeIncomplete }));
    assert.match(summary, /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
    assert.doesNotMatch(summary, /Нет рассчитанных строк|Не рассчитано/);
  }
});

test("include-incomplete control is visible and unchecked before loading any result", () => {
  const html = renderToStaticMarkup(createElement(MarketingCompensation, { dateRange: { from: "2026-11-01", to: "2026-11-03" } }));
  assert.match(html, /<input type="checkbox"\/><span>Включить строки без полного расчёта/);
});

test("calculation starts in purchase-title mode with a named, unchecked legacy switch", () => {
  const html = renderToStaticMarkup(createElement(MarketingCompensation, { dateRange: { from: "2026-11-01", to: "2026-11-03" } }));
  assert.match(html, /<input[^>]*type="checkbox"[^>]*role="switch"[^>]*\/><span[^>]*>Прежний расчёт: розничная цена и процент из правила<\/span>/);
  assert.doesNotMatch(html, /<input[^>]*role="switch"[^>]*checked/);
  assert.match(html, /Цена поступления · Процент из названия акции/);
});

test("the result identifies precisely the financial basis the service actually returned", () => {
  const data = report();
  assert.match(overall(render(data)), /Цена поступления и процент из названия акции/);
  data.calculationMode = "retail-rule";
  const legacy = overall(render(data));
  assert.match(legacy, /Прежний расчёт: розничная цена и процент из правила/);
  assert.doesNotMatch(legacy, /Цена поступления|названия акции/);
  assert.match(legacy, /987,65\s*₸/);
});

test("preview and workbook receive the same calculation mode and preserved filters; activity options only receive dates", async (t) => {
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input, "https://fixture.invalid");
    urls.push(url);
    if (url.pathname.endsWith(".xlsx")) {
      return new Response(emptyZip, { headers: { "Content-Disposition": 'attachment; filename="compensation.xlsx"' } });
    }
    if (url.pathname.endsWith("/activities")) return Response.json({ activities: [] });
    return Response.json({ ...report(), calculationMode: url.searchParams.get("calculationMode") });
  });
  const filters = { from: "2026-11-01", to: "2026-11-03", activityKey: "activity-a", includeIncomplete: true };
  for (const calculationMode of ["purchase-title", "retail-rule"] as const) {
    const selected = { ...filters, calculationMode };
    await api.marketingCompensationActivities(selected);
    assert.equal((await api.marketingCompensationReport(selected)).calculationMode, calculationMode);
    await api.marketingCompensationWorkbook(selected);

    const [activities, preview, workbook] = urls.splice(0);
    assert.deepEqual(Object.fromEntries(activities.searchParams), { from: "2026-11-01", to: "2026-11-04" });
    for (const url of [preview, workbook]) {
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        from: "2026-11-01", to: "2026-11-04", activityKey: "activity-a", includeIncomplete: "true", calculationMode
      });
    }
  }
});

test("a preview returned with the other calculation basis is rejected", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ...report(), calculationMode: "retail-rule" }));
  await assert.rejects(api.marketingCompensationReport({
    from: "2026-11-01", to: "2026-11-03", calculationMode: "purchase-title"
  }), /не совпадает/);
});

test("preview and Excel count received bytes before the body finishes, without a content length", async t => {
  const filters = { from: "2026-11-01", to: "2026-11-03", calculationMode: "purchase-title" } as const;
  for (const kind of ["report", "workbook"] as const) {
    const transfer = { startedAt: 0, receivedBytes: 0 };
    const end = Promise.withResolvers<void>();
    const first = kind === "report" ? new TextEncoder().encode('{"name":"Отчёт",') : emptyZip.subarray(0, 8);
    const last = kind === "report" ? new TextEncoder().encode('"calculationMode":"purchase-title"}') : emptyZip.subarray(8);
    const response = new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(first);
        await end.promise;
        controller.enqueue(last);
        controller.close();
      }
    }), { headers: { "Content-Disposition": 'attachment; filename="report.xlsx"' } });
    const fetch = t.mock.method(globalThis, "fetch", async () => response);
    const pending = kind === "report" ? api.marketingCompensationReport(filters, undefined, transfer)
      : api.marketingCompensationWorkbook(filters, undefined, transfer);
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(transfer.receivedBytes, first.byteLength);
    } finally { end.resolve(); }
    const result = await pending;
    assert.equal(transfer.receivedBytes, first.byteLength + last.byteLength);
    if ("blob" in result) assert.equal(result.blob.size, transfer.receivedBytes);
    else assert.equal(result.calculationMode, "purchase-title");
    fetch.mock.restore();
  }
});

test("canceled compensation responses and workbook bodies cannot deliver stale results", async (t) => {
  for (const kind of ["report", "workbook"] as const) {
    const waiting = Promise.withResolvers<void>();
    const response = kind === "report" ? Response.json(report()) : new Response(emptyZip, {
      headers: { "Content-Disposition": 'attachment; filename="compensation.xlsx"' }
    });
    const readingBody = Promise.withResolvers<void>();
    const method = kind === "report" ? "json" : "blob";
    const read = response[method].bind(response);
    const body = t.mock.method(response, method, async () => {
      readingBody.resolve();
      await waiting.promise;
      return read();
    });
    const controller = new AbortController();
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      assert.equal(init.signal, controller.signal);
      return response;
    });
    const filters = { from: "2026-11-01", to: "2026-11-03", calculationMode: "purchase-title" } as const;
    const result = kind === "report" ? api.marketingCompensationReport(filters, controller.signal)
      : api.marketingCompensationWorkbook(filters, controller.signal);
    await readingBody.promise;
    controller.abort();
    waiting.resolve();
    await assert.rejects(result, { name: "AbortError" });
    fetch.mock.restore();
    body.mock.restore();
  }
});

test("activity-only blockers remain diagnosable without default financial scope rows", () => {
  const data = report([activity("scope", "Область без филиала", {
    branches: [], totals: totals(null), issues: [{ code: "missing_branch", message: "Не определён филиал активности" }]
  })]);
  data.totals = totals(null);
  const html = render(data);
  assert.doesNotMatch(html, /<span>Область без филиала<\/span>/);
  assert.match(overall(html), /Скрыто блоков: 1/);
  assert.match(html, /Не определён филиал активности/);
  assert.doesNotMatch(overall(html), /Итого компенсация|Не рассчитано/);
});
