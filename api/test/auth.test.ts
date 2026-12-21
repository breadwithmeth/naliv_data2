import assert from "node:assert/strict";
import { after, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.APP_ADMIN_EMAIL ??= "admin@test.local";
process.env.APP_ADMIN_PASSWORD ??= "admin-test-password";
process.env.APP_MARKETING_EMAIL ??= "marketing@test.local";
process.env.APP_MARKETING_PASSWORD ??= "marketing-test-password";
process.env.APP_FINANCE_EMAIL ??= "finance@test.local";
process.env.APP_FINANCE_PASSWORD ??= "finance-test-password";
process.env.JWT_SECRET ??= "test-jwt-secret-with-at-least-24-characters";
process.env.REPORT_CACHE_SYNC_POLL_SECONDS = "0";

const {
  requireAuth,
  requireRole,
  restrictRoleApiSurface,
  sessionCookieName,
  signSession
} = await import("../src/middleware/auth.js");
const [
  { analyticsRouter },
  { inventoryRouter },
  { nomenclatureRouter },
  { reportsRouter }
] = await Promise.all([
  import("../src/routes/analytics.js"),
  import("../src/routes/inventory.js"),
  import("../src/routes/nomenclature.js"),
  import("../src/routes/reports.js")
]);

const app = express();
app.use(cookieParser());
const { sendCachedJson } = await import("../src/lib/cached-json.js");
let cachedLoads = 0;
app.get("/cached-report", requireAuth, requireRole("admin"), (req, res, next) => {
  void sendCachedJson(req, res, ["auth-test-report"], async () => {
    cachedLoads++;
    return { count: 42n, date: new Date("2026-08-24") };
  }).catch(next);
});

app.get(
  ["/analytics/overview", "/reports/sales", "/nomenclature", "/inventory"],
  requireAuth,
  requireRole("admin"),
  (_req, res) => res.json({ sensitive: true })
);
app.get(
  "/marketing",
  requireAuth,
  restrictRoleApiSurface,
  requireRole("admin", "marketing"),
  (_req, res) => res.json({ marketing: true })
);
app.get(
  "/finance/money",
  requireAuth,
  restrictRoleApiSurface,
  requireRole("admin", "finance"),
  (_req, res) => res.json({ finance: true })
);
app.get(
  "/future-unprotected-api",
  requireAuth,
  restrictRoleApiSurface,
  (_req, res) => res.json({ accidentallyExposed: true })
);
app.use("/api/analytics", analyticsRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/nomenclature", nomenclatureRouter);
app.use("/api/inventory", inventoryRouter);

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));

const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Test server did not bind to a TCP port");
}

const baseUrl = `http://127.0.0.1:${address.port}`;

after(
  () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    })
);

function sessionCookie(email: string, role: "admin" | "marketing" | "finance") {
  const token = signSession({ email, role });
  return `${sessionCookieName}=${token}`;
}

test("marketing account can access the marketing API", async () => {
  const response = await fetch(`${baseUrl}/marketing`, {
    headers: {
      cookie: sessionCookie(process.env.APP_MARKETING_EMAIL!, "marketing")
    }
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { marketing: true });
});

test("marketing account is denied every non-marketing data API", async () => {
  const cookie = sessionCookie(process.env.APP_MARKETING_EMAIL!, "marketing");
  const paths = [
    "/analytics/overview",
    "/reports/sales",
    "/nomenclature",
    "/inventory"
  ];

  for (const path of paths) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { cookie } });
    assert.equal(response.status, 403, path);
    assert.deepEqual(await response.json(), { error: "Недостаточно прав" }, path);
  }
});

test("real API routers deny direct and guessed non-marketing endpoints", async () => {
  const cookie = sessionCookie(process.env.APP_MARKETING_EMAIL!, "marketing");
  const paths = [
    "/api/analytics/overview",
    "/api/analytics/tables",
    "/api/analytics/tables/guessed_table",
    "/api/analytics/tables/guessed_table/timeseries?dateColumn=date",
    "/api/reports/sales",
    "/api/reports/income",
    "/api/nomenclature",
    "/api/inventory"
  ];

  for (const path of paths) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { cookie } });
    assert.equal(response.status, 403, path);
    assert.deepEqual(await response.json(), { error: "Недостаточно прав" }, path);
  }
});

test("deny-by-default API guard blocks a future unprotected scope", async () => {
  const response = await fetch(`${baseUrl}/future-unprotected-api`, {
    headers: {
      cookie: sessionCookie(process.env.APP_MARKETING_EMAIL!, "marketing")
    }
  });

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Недостаточно прав" });
});

test("session role must match its configured account", async () => {
  const response = await fetch(`${baseUrl}/marketing`, {
    headers: {
      cookie: sessionCookie(process.env.APP_ADMIN_EMAIL!, "marketing")
    }
  });

  assert.equal(response.status, 401);
});

test("finance account can open only the finance API", async () => {
  const cookie = sessionCookie(process.env.APP_FINANCE_EMAIL!, "finance");
  const allowed = await fetch(`${baseUrl}/finance/money`, { headers: { cookie } });
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), { finance: true });

  for (const path of [
    "/analytics/overview", "/reports/sales", "/nomenclature", "/inventory", "/marketing", "/future-unprotected-api",
    "/api/analytics/overview", "/api/analytics/tables", "/api/reports/sales", "/api/nomenclature", "/api/inventory"
  ]) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { cookie } });
    assert.equal(response.status, 403, path);
    assert.deepEqual(await response.json(), { error: "Недостаточно прав" }, path);
  }
});

test("marketing and unauthenticated users are denied the finance API; finance cannot use a forged role", async () => {
  const marketing = await fetch(`${baseUrl}/finance/money`, {
    headers: { cookie: sessionCookie(process.env.APP_MARKETING_EMAIL!, "marketing") }
  });
  assert.equal(marketing.status, 403);
  assert.equal((await fetch(`${baseUrl}/finance/money`)).status, 401);
  const forged = await fetch(`${baseUrl}/finance/money`, {
    headers: { cookie: sessionCookie(process.env.APP_ADMIN_EMAIL!, "finance") }
  });
  assert.equal(forged.status, 401);
});

test("admin account retains access to all API groups", async () => {
  const cookie = sessionCookie(process.env.APP_ADMIN_EMAIL!, "admin");
  const paths = [
    "/analytics/overview",
    "/reports/sales",
    "/nomenclature",
    "/inventory",
    "/marketing",
    "/finance/money"
  ];

  for (const path of paths) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { cookie } });
    assert.equal(response.status, 200, path);
  }
});

test("warm report cache still checks authentication and roles on every request", async () => {
  const headers = { cookie: sessionCookie(process.env.APP_ADMIN_EMAIL!, "admin") };
  const first = await fetch(`${baseUrl}/cached-report`, { headers });
  assert.equal(first.headers.get("x-report-cache"), "miss");
  assert.deepEqual(await first.json(), { count: 42, date: "2026-08-24T00:00:00.000Z" });
  const second = await fetch(`${baseUrl}/cached-report`, { headers });
  assert.equal(second.headers.get("x-report-cache"), "hit");
  assert.equal(second.headers.get("cache-control"), "no-store");
  assert.match(second.headers.get("server-timing")!, /^report;dur=/);
  await second.arrayBuffer();
  const anonymous = await fetch(`${baseUrl}/cached-report`);
  assert.equal(anonymous.status, 401);
  await anonymous.arrayBuffer();
  const marketing = await fetch(`${baseUrl}/cached-report`, {
    headers: { cookie: sessionCookie(process.env.APP_MARKETING_EMAIL!, "marketing") }
  });
  assert.equal(marketing.status, 403);
  await marketing.arrayBuffer();
  assert.equal(cachedLoads, 1);
});
