import { PrismaClient } from "@prisma/client";
import { config } from "./config.js";

function databaseUrlWithPoolLimit(url: string, connectionLimit: number) {
  try {
    const parsed = new URL(url);

    if (!parsed.searchParams.has("connection_limit")) {
      parsed.searchParams.set("connection_limit", String(connectionLimit));
    }

    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "20");
    }

    // PostgreSQL JIT compiles every large report query for seconds (about half of a
    // 4 s sales report measured) and these queries run once: turn it off per session.
    if (!parsed.searchParams.has("options")) {
      parsed.searchParams.set("options", "-c jit=off");
    }

    return parsed.toString();
  } catch {
    return url;
  }
}

export const prisma = new PrismaClient({
  datasources: {
    db: {
      url: databaseUrlWithPoolLimit(config.DATABASE_URL, config.DB_CONNECTION_LIMIT)
    }
  },
  log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"]
});
