import { test } from "node:test";
import { verifyReloadConsumer } from "./reload-consumer-fixture.js";
import { localFixtureDatabaseUrl } from "./turnover-integration-fixture.js";

test("reload readiness refuses uncached turnover JSON and workbook before computation", { skip: !process.env.ANALYTICS_TEST_DATABASE_URL }, async () => {
  localFixtureDatabaseUrl();
  await verifyReloadConsumer("/turnover", "all", "uncached");
});
