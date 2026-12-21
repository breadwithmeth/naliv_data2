import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const configSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    PGSCHEMA: z.string().min(1).default("raw_1c"),
    APP_SCHEMA: z.string().min(1).default("public"),
    // Schema with retail history loaded from the old 1C and the gap before PGSCHEMA starts ("" = not used).
    LEGACY_SCHEMA: z.string().regex(/^([a-z_][a-z0-9_]*)?$/).default("raw_1c_legacy"),
    DB_CONNECTION_LIMIT: z.coerce.number().int().positive().max(50).default(5),
    REPORT_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
    REPORT_CACHE_MAX_MB: z.coerce.number().int().positive().max(1024).default(64),
    REPORT_CACHE_SYNC_POLL_SECONDS: z.coerce.number().int().min(0).max(60).default(2),
    // Concurrent connections that read turnover fact batches (1 = sequential).
    TURNOVER_PARALLEL_BATCHES: z.coerce.number().int().min(1).max(8).default(3),
    PORT: z.coerce.number().int().positive().default(4000),
    WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
    APP_ADMIN_EMAIL: z.string().email(),
    APP_ADMIN_PASSWORD: z.string().min(8),
    APP_MARKETING_EMAIL: z.string().email(),
    APP_MARKETING_PASSWORD: z.string().min(12),
    JWT_SECRET: z.string().min(24)
  })
  .superRefine((value, context) => {
    if (value.APP_ADMIN_EMAIL.toLowerCase() === value.APP_MARKETING_EMAIL.toLowerCase()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["APP_MARKETING_EMAIL"],
        message: "Marketing and admin accounts must use different email addresses"
      });
    }

    if (value.APP_ADMIN_PASSWORD === value.APP_MARKETING_PASSWORD) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["APP_MARKETING_PASSWORD"],
        message: "Marketing and admin accounts must use different passwords"
      });
    }
  });

export const config = configSchema.parse(process.env);
