import { PrismaClient } from "@prisma/client";

// Warn (without exposing credentials or hostnames) when a Neon PgBouncer pooler
// URL omits recommended Prisma pooling parameters.
// Note: Modern Neon PgBouncer (1.21+/1.22+) supports protocol-level prepared
// statements, so pgbouncer=true is NOT required here and omitting it avoids
// disabling prepared statements unnecessarily.
function checkPoolConfig() {
  const raw = process.env.DATABASE_URL;
  if (!raw || process.env.NODE_ENV === "test") return;
  try {
    const parsed = new URL(raw);
    if (!parsed.hostname.includes("neon.tech") || !parsed.hostname.includes("-pooler")) return;
    const missing: string[] = [];
    if (!parsed.searchParams.get("connection_limit")) missing.push("connection_limit");
    if (!parsed.searchParams.get("pool_timeout")) missing.push("pool_timeout");
    if (!parsed.searchParams.get("connect_timeout")) missing.push("connect_timeout");
    if (missing.length) {
      console.warn("Database pool configuration recommendation", {
        stage: "db.pool_config",
        provider: "neon-pooler",
        missingParams: missing,
      });
    }
  } catch { /* Handled by Prisma initialization */ }
}

// Single shared Prisma client avoids opening too many database connections
// during hot reload in local development.
const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

checkPoolConfig();

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
