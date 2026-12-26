import "dotenv/config";
import { isIP } from "node:net";
import { z } from "zod";

const list = (value: string) => value.split(",").map(part => part.trim());

function validOrigin(value: string, production: boolean) {
  try {
    const url = new URL(value);
    return url.origin === value && (url.protocol === "https:" ||
      (!production && url.protocol === "http:"));
  } catch {
    return false;
  }
}

function proxyRange(value: string) {
  const [ip = "", prefix, ...extra] = value.split("/");
  const family = isIP(ip);
  return family !== 0 && !extra.length && (prefix === undefined ||
    (/^[1-9]\d{0,2}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128)));
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().optional(),
  TRUST_PROXY: z.string().default("").refine(value => !value || list(value).every(proxyRange)),
  WS_MAX_CONNECTIONS: z.coerce.number().int().min(50).max(1000).default(128),
  WS_ATTEMPTS_PER_PEER: z.coerce.number().int().min(50).max(10000).default(120),
  WS_ATTEMPTS_GLOBAL: z.coerce.number().int().min(50).max(20000).default(300),
  WS_MAX_REPLAYS: z.coerce.number().int().min(1).max(64).default(16),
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
  SUMMARY_PROVIDER: z.enum(["disabled","cloudflare","gemini"]).default("disabled"),
  MODERATION_REQUESTS_PER_MINUTE: z.coerce.number().int().min(0).max(60).default(8),
  MODERATION_REQUESTS_PER_DAY: z.coerce.number().int().min(0).max(10000).default(90),
  DEMO_TICK_MS: z.coerce.number().int().min(1000).max(10000).default(2400),
  REDIS_URL: z.string().trim().optional().refine(
    value => !value || /^rediss?:\/\/.+/i.test(value),
    "REDIS_URL must start with redis:// or rediss://",
  ),
  ENABLE_SIMULATOR: z.enum(["true", "false"]).optional().transform(v => v !== "false"),
  INSTANCE_ID: z.string().trim().min(1).max(64).regex(/^[\w-]+$/).optional(),
  VAPID_PUBLIC_KEY: z.string().trim().optional(),
  VAPID_PRIVATE_KEY: z.string().trim().optional(),
  VAPID_SUBJECT: z.string().trim().optional().refine(
    value => !value || /^(mailto:.+|https:\/\/.+)$/i.test(value),
    "VAPID_SUBJECT must be a mailto: or https:// URI",
  ),
}).superRefine((value, ctx) => {
  const production = value.NODE_ENV === "production";
  if ((production || value.CORS_ORIGIN !== undefined) &&
      (!value.CORS_ORIGIN || !list(value.CORS_ORIGIN).every(item => validOrigin(item, production)))) {
    ctx.addIssue({ code: "custom", path: ["CORS_ORIGIN"], message: "Provide explicit origins (HTTPS in production)." });
  }
  if (production) {
    const secret = value.JWT_SECRET;
    const hex = /^[a-f0-9]+$/i.test(secret);
    const encoded = hex ? /^(?:[a-f0-9]{2}){32,}$/i.test(secret)
      : /^[A-Za-z0-9+/_-]{43,}={0,2}$/.test(secret);
    if (!encoded || new Set(secret).size < (hex ? 12 : 20) || /^(password|secret|example|test|development|012345|123456|abcdef|qwerty)/i.test(secret) ||
        /^(.{1,32})\1+$/u.test(secret)) {
      ctx.addIssue({ code: "custom", path: ["JWT_SECRET"], message: "Use at least 32 random bytes encoded as hex or base64." });
    }
  }
}).transform(value => ({
  ...value,
  corsOrigins: list(value.CORS_ORIGIN ?? "http://localhost:5173"),
  trustedProxies: value.TRUST_PROXY ? list(value.TRUST_PROXY) : [],
}));

export type Env = z.infer<typeof envSchema>;

export const parseEnv = (input: NodeJS.ProcessEnv) => envSchema.parse(input);
export const env: Env = parseEnv(process.env);
