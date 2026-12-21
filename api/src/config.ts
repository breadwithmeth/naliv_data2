import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const configSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    PGSCHEMA: z.string().min(1).default("raw_1c"),
    APP_SCHEMA: z.string().min(1).default("public"),
    // Schema written by naliv_data1/fin_buh_sync.py (1C Accounting). Identifier only: it is quoted into SQL.
    FIN_SCHEMA: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default("fin"),
    DB_CONNECTION_LIMIT: z.coerce.number().int().positive().max(50).default(5),
    REPORT_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
    REPORT_CACHE_MAX_MB: z.coerce.number().int().positive().max(1024).default(64),
    REPORT_CACHE_SYNC_POLL_SECONDS: z.coerce.number().int().min(0).max(60).default(2),
    PORT: z.coerce.number().int().positive().default(4000),
    WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
    APP_ADMIN_EMAIL: z.string().email(),
    APP_ADMIN_PASSWORD: z.string().min(8),
    APP_MARKETING_EMAIL: z.string().email(),
    APP_MARKETING_PASSWORD: z.string().min(12),
    // Optional finance account: it may open only the 1C Accounting finance screens (`/api/finance`).
    APP_FINANCE_EMAIL: z.string().email().optional(),
    APP_FINANCE_PASSWORD: z.string().min(12).optional(),
    JWT_SECRET: z.string().min(24)
  })
  .superRefine((value, context) => {
    if ((value.APP_FINANCE_EMAIL === undefined) !== (value.APP_FINANCE_PASSWORD === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["APP_FINANCE_EMAIL"],
        message: "APP_FINANCE_EMAIL and APP_FINANCE_PASSWORD must be set together"
      });
    }

    if (value.APP_FINANCE_EMAIL !== undefined && value.APP_FINANCE_PASSWORD !== undefined) {
      const email = value.APP_FINANCE_EMAIL.toLowerCase();
      if (email === value.APP_ADMIN_EMAIL.toLowerCase() || email === value.APP_MARKETING_EMAIL.toLowerCase()) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["APP_FINANCE_EMAIL"],
          message: "Finance account must use its own email address"
        });
      }
      if (value.APP_FINANCE_PASSWORD === value.APP_ADMIN_PASSWORD || value.APP_FINANCE_PASSWORD === value.APP_MARKETING_PASSWORD) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["APP_FINANCE_PASSWORD"],
          message: "Finance account must use its own password"
        });
      }
    }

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
