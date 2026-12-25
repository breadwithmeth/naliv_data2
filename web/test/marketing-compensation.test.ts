import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketingCompensation } from "../src/MarketingCompensation";
import { CompensationResults } from "../src/marketing-compensation/CompensationResults";
import { groupRows, reportRows, sortRows, sumAmounts } from "../src/marketing-compensation/report-rows";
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

function render(data: MarketingCompensationReport): string {
  return renderToStaticMarkup(createElement(CompensationResults, { report: data }));
}

function overall(html: string): string {
  const match = html.match(/<section[^>]*aria-label="Общий итог компенсаций"[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(match, "overall compensation summary is available");
  return match[1];
}

test("the header shows the server total and the table its own rows; inactive activities are only offered", () => {
  const html = render(report());
  assert.match(overall(html), /Итого компенсация<\/dt><dd>987,65\s*₸/);
  assert.match(html, /<tfoot>.*строк: 1<\/th><td[^>]*>200,00/);
  assert.match(html, /Показать без движений \(1\)/);
  assert.doesNotMatch(html, /Пустая акция|Нет движений/);
});

test("one row shows store, activity, product and every factor of the amount", () => {
  const html = render(report());
  for (const text of ["Магазин с продажами", "Акция с продажами", "Товар с разными ценами", "0012345678901"]) assert.ok(html.includes(text), text);
  const cells = [...html.matchAll(/<td class="num">([^<]*)<\/td>/g)].map(match => match[1]);
  assert.deepEqual(cells.slice(1, 6), ["100,00", "20", "20,00", "10", "200,00"]);
  assert.match(html, /01\.11\.2026 — 03\.11\.2026/);
  assert.doesNotMatch(html, /04\.11\.2026|characteristic-1|private-document-17/, "exclusive end and technical keys stay off the first screen");
});

test("an explicitly selected inactive activity stays visible as a row without movements", () => {
  const data = report([inactiveActivity()]);
  data.activityKey = "inactive";
  data.totals = totals(0);
  const html = render(data);
  assert.match(html, /Пустая акция/);
  assert.match(html, /Нет движений/);
  assert.doesNotMatch(html, /Нужна проверка|role="alert"|без суммы/);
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
  const data = report([activity("unknown", "Акция без полного расчёта", { totals: totals(200, 73.25, 2) })]);
  data.totals = totals(987.65, 73.25, 2);
  data.includeIncomplete = true;
  const summary = overall(render(data));
  assert.match(summary, /Рассчитанная часть<\/dt><dd>73,25\s*₸/);
  assert.match(summary, /Строк без расчёта: 2/);
  assert.doesNotMatch(summary, /987,65|Итого компенсация/);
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
  for (const name of ["Неопределённые магазины", "Неизвестное количество", "Непроверенный охват"]) assert.ok(html.includes(name), `${name} remains available`);
  assert.match(html, /Проверка данных \(2\)/);
  assert.match(html, /Общее ограничение источника сохраняется/);
  assert.match(html, /Непроверенный охват: Проверьте доступность отчёта источника/);
  assert.match(html, /Нет данных/);
  assert.match(html, /без суммы: 3/);
  assert.match(overall(html), /Нет рассчитанных строк/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|>)/);
});

test("zero compensation, fully returned sales and return-only adjustments are not hidden", () => {
  const { calculated } = reportRows(report([
    activity("zero-price", "Нулевая цена", { branches: [branch({ rows: [row({ price: 0, unitCompensation: 0, compensation: 0 })], totals: totals(0) })], totals: totals(0) }),
    activity("net-zero", "Полный возврат", {
      branches: [branch({ hasReturns: true, rows: [row({ quantity: 0, compensation: 0 })], totals: totals(0) })], totals: totals(0)
    }),
    activity("returns", "Возвратная акция", {
      branches: [branch({ hasSales: false, hasReturns: true, rows: [row({ quantity: -4, compensation: -80 })], totals: totals(-80) })], totals: totals(-80)
    })
  ]));
  assert.deepEqual(calculated.rows.map(line => [line.activity, line.amount, line.status, line.review]),
    [["Нулевая цена", 0, "Рассчитано", false], ["Полный возврат", 0, "Рассчитано", false], ["Возвратная акция", -80, "Возврат", false]]);
});

test("stores with one name stay separate groups and partial groups say so", () => {
  const data = report([
    activity("a", "Акция А", { branches: [branch({ key: "s1", name: "Магазин" }), branch({ key: "s2", name: "Магазин", excludedIncompleteRows: 1, rows: [row({ compensation: 0.1 }), row({ compensation: 0.2 })] })] }),
    activity("b", "Акция Б", { branches: [branch({ key: "s1", name: "Магазин", rows: [row({ compensation: 50 })] })] })
  ]);
  const { rows } = reportRows(data).calculated;
  const groups = groupRows(rows, "store", { key: "amount", descending: true });
  assert.deepEqual(groups.map(({ key, total, partial }) => [key, total, partial]), [["s1", 250, false], ["s2", 0.3, true]]);
  assert.equal(sumAmounts(rows), 250.3);
});

test("sorting keeps unknown values last in both directions", () => {
  const data = report([activity("a", "Акция", { branches: [branch({ rows: [row({ price: null, compensation: null }), row({ price: 5 }), row({ price: 700 })] })] })]);
  data.includeIncomplete = true;
  const { rows } = reportRows(data).calculated;
  const prices = (descending: boolean) => sortRows(rows, { key: "price", descending }).map(line => line.item!.price);
  assert.deepEqual([prices(true), prices(false)], [[700, 5, null], [5, 700, null]]);
});

test("rows that need a check are marked: no amount, a source remark or a retail replacement", () => {
  const data = report([activity("a", "Акция", { branches: [branch({ rows: [
    row(), row({ compensation: null }), row({ issues: [{ code: "approximate", message: "Цена приблизительная" }] }), row({ retailFallback: true })
  ] })] })]);
  data.includeIncomplete = true;
  assert.deepEqual(reportRows(data).calculated.rows.map(line => line.review), [false, true, true, true]);
  const html = render(data);
  for (const tag of ["Нет расчёта", "Есть замечание", "Розничная замена"]) assert.ok(html.includes(`>${tag}</span>`), tag);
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
  assert.match(html, /Нужна проверка/);
  assert.doesNotMatch(html, /продаж и возвратов не было/);
});

test("report-level limitations stay visible when all inactive blocks are hidden", () => {
  const data = report([inactiveActivity()]);
  data.totals = totals(null, 0);
  data.includeIncomplete = true;
  data.issues = [{ code: "missing_source", message: "Общий источник для расчёта недоступен." }];
  const html = render(data);
  assert.match(overall(html), /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
  assert.match(overall(html), /Нет рассчитанных строк/);
  assert.match(html, /Проверка данных \(1\)/);
  assert.match(html, /Общий источник для расчёта недоступен/);
  assert.doesNotMatch(html, /продаж и возвратов не было/);
});

test("default results exclude unusable scopes and say how to see them", () => {
  const data = report([activity("unknown", "Неизвестная акция", {
    branches: [branch({ rows: [row({ price: null, compensation: null })], totals: totals(null, 0, 1) })],
    totals: totals(null, 0, 1)
  })]);
  data.activityKey = "unknown";
  data.totals = totals(null, 0, 1);
  const html = render(data);
  assert.doesNotMatch(html, /<table|За выбранный период продаж и возвратов не было/);
  assert.match(html, /Строк без расчёта: 1/);
  assert.match(html, /отметьте «Включить строки без полного расчёта»/);
  assert.match(overall(html), /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
  assert.match(overall(html), /Нет рассчитанных строк/);
  data.includeIncomplete = true;
  assert.match(render(data), /<table[\s\S]*Неизвестная акция/);
});

test("an excluded row makes the total a calculated part even when the source calls it complete", () => {
  const html = render(report([activity("mixed", "Отфильтрованный расчёт", { branches: [branch({ rows: [row(), row({ discountPct: Number.NaN })] })] })]));
  assert.match(overall(html), /Рассчитанная часть<\/dt><dd>987,65\s*₸/);
  assert.match(overall(html), /Строк без расчёта: 1/);
  assert.match(html, /строк: 1 · рассчитанная часть/);
});

test("a calculated net zero remains visible alongside unpriced movements", () => {
  const zero = totals(null, 0, 1);
  const data = report([activity("net-zero", "Акция с полным возвратом", {
    branches: [branch({ hasReturns: true, rows: [row({ quantity: 0, compensation: 0 }), row({ price: null, compensation: null })], totals: zero })], totals: zero
  })]);
  data.totals = zero;
  for (const includeIncomplete of [false, true]) {
    const summary = overall(render({ ...data, includeIncomplete }));
    assert.match(summary, /Рассчитанная часть<\/dt><dd>0,00\s*₸/);
    assert.doesNotMatch(summary, /Нет рассчитанных строк/);
  }
});

test("the form starts with the purchase calculation, all promotions and complete rows only", () => {
  const html = renderToStaticMarkup(createElement(MarketingCompensation, { dateRange: { from: "2026-11-01", to: "2026-11-03" }, onDateRangeChange() {} }));
  assert.match(html, /aria-pressed="true">По закупу<\/button><button[^>]*aria-pressed="false">По рознице \(прежний\)/);
  assert.match(html, /<input type="checkbox"\/><span>Включить строки без полного расчёта/);
  assert.match(html, /<span class="picker-text">Все акции<\/span>/);
  assert.match(html, /Как считается/);
});

test("the result identifies precisely the financial basis the service actually returned", () => {
  const data = report();
  assert.match(render(data), /<p>Цена поступления и процент из названия акции<\/p>/);
  data.calculationMode = "retail-rule";
  const legacy = render(data);
  assert.match(legacy, /<p>Прежний расчёт: розничная цена и процент из правила<\/p>/);
  assert.doesNotMatch(legacy, /Цена поступления и процент/);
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
  assert.doesNotMatch(html, /<table/);
  assert.match(overall(html), /Скрыто блоков: 1/);
  assert.match(html, /Не определён филиал активности/);
  assert.doesNotMatch(overall(html), /Итого компенсация|Не рассчитано/);
});
