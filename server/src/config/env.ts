import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  DATABASE_URL: z.string().optional(),
  DIRECT_URL: z.string().optional(),
  JWT_SECRET: z.string().trim().min(32).refine(key => !/^(replace|change|your)/i.test(key)),
  JWT_EXPIRES_IN: z.string().regex(/^[1-9]\d{0,5}[smhd]$/).default("7d"),
  AI_PROVIDER: z.enum(["gemini", "groq", "none", "disabled"]).default("none"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().trim().regex(/^[\w.-]*$/).optional(),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().optional(),
  CLOUDFLARE_ACCOUNT_ID: z.union([z.literal(""), z.string().regex(/^[a-f0-9]{32}$/i)]).optional(),
  CLOUDFLARE_API_TOKEN: z.string().trim().regex(/^[A-Za-z0-9_-]*$/).optional(),
  CLOUDFLARE_MODEL: z.literal("@cf/ibm-granite/granite-4.0-h-micro").default("@cf/ibm-granite/granite-4.0-h-micro"),
  COMMENTARY_PROVIDER: z.enum(["disabled","cloudflare"]).default("disabled"),
  ASK_AI_PROVIDER: z.enum(["disabled","cloudflare","gemini"]).default("disabled"),
  MODERATION_REQUESTS_PER_MINUTE: z.coerce.number().int().min(0).max(60).default(8),
  MODERATION_REQUESTS_PER_DAY: z.coerce.number().int().min(0).max(10000).default(90),
  DEMO_TICK_MS: z.coerce.number().int().min(1000).max(10000).default(2400),
});

export type Env = z.infer<typeof envSchema>;

export const env: Env = envSchema.parse(process.env);
