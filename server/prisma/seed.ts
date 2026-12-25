import "dotenv/config";
import { z } from "zod";
import { hashPassword, matchesPassword, passwordSchema } from "../src/modules/auth/password.js";
import { PrismaClient, MatchStatus, UserRole } from "@prisma/client";

class SeedInputError extends Error {}

const prisma = new PrismaClient();

const FORBIDDEN_PLACEHOLDERS = new Set([
  "replace-with-admin-password",
  "replace-with-fan-password",
  "AdminDemo@123",
  "FanDemo@123",
  "password",
  "admin123",
  "12345678",
]);

function readSeedPassword(envKey: string, minLength: number, isProduction: boolean): string {
  const value = process.env[envKey];
  if (!value) {
    throw new SeedInputError(
      `Missing ${envKey} in environment. Set ${envKey} in server/.env (never hardcode passwords in seed.ts).`
    );
  }
  if (FORBIDDEN_PLACEHOLDERS.has(value.trim()) || !value.trim()) {
    throw new SeedInputError(
      `${envKey} is set to a weak or placeholder value. Choose a unique strong password in server/.env.`
    );
  }
  if (isProduction && value.length < minLength) {
    throw new SeedInputError(`${envKey} must be at least ${minLength} characters in production.`);
  }
  if (!passwordSchema.safeParse(value).success) {
    throw new SeedInputError("Use a valid password between 8 and 128 characters.");
  }
  return value;
}

async function ensureUser(params: {
  email: string;
  name: string;
  role: UserRole;
  passwordEnvKey: string;
  minProdPasswordLength: number;
  isProduction: boolean;
}) {
  const existing = await prisma.user.findUnique({
    where: { email: params.email },
    select: { id: true, role: true },
  });

  if (existing) {
    console.log(`Seed: user ${params.email} (${existing.role}) already exists — left unchanged.`);
    return;
  }

  const password = readSeedPassword(
    params.passwordEnvKey,
    params.minProdPasswordLength,
    params.isProduction
  );
  const passwordHash = await hashPassword(password);

  await prisma.user.create({
    data: {
      email: params.email,
      name: params.name,
      passwordHash,
      role: params.role,
    },
  });

  console.log(`Seed: created user ${params.email} (${params.role}).`);
}

async function rotateAdmin() {
  const email = z.email().max(254).safeParse(process.env.ROTATE_ADMIN_EMAIL?.trim().toLowerCase());
  if (!email.success) throw new SeedInputError("Set ROTATE_ADMIN_EMAIL to the existing administrator email.");
  const password = readSeedPassword("ROTATE_ADMIN_PASSWORD", 16, true);
  const account = await prisma.user.findUnique({
    where: { email: email.data }, select: { id: true, role: true, passwordHash: true },
  });
  if (account?.role !== UserRole.ADMIN) throw new SeedInputError("No existing administrator matches that email.");
  if (await matchesPassword(password, account.passwordHash)) throw new SeedInputError("Choose a different password.");
  const result = await prisma.user.updateMany({
    where: { id: account.id, role: UserRole.ADMIN, passwordHash: account.passwordHash },
    data: { passwordHash: await hashPassword(password) },
  });
  if (result.count !== 1) throw new SeedInputError("Administrator changed concurrently. Recheck the account and retry.");
  console.log("Administrator password rotated.");
}

async function main() {
  if (process.argv[2] === "--rotate-admin" && process.argv.length === 3) return rotateAdmin();
  if (process.argv.length !== 2) throw new SeedInputError("Unknown seed arguments.");
  const isProduction = process.env.NODE_ENV === "production";
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "admin@krikbuzz.demo").trim().toLowerCase();
  const fanEmail = (process.env.SEED_FAN_EMAIL ?? "fan@krikbuzz.demo").trim().toLowerCase();

  if (isProduction && process.env.ALLOW_PRODUCTION_SEED !== "true") {
    console.log("Seed: skipping user creation in production (set ALLOW_PRODUCTION_SEED=true only for intentional bootstrap).");
  } else {
    await ensureUser({
      email: adminEmail,
      name: "Match Admin",
      role: UserRole.ADMIN,
      passwordEnvKey: "SEED_ADMIN_PASSWORD",
      minProdPasswordLength: 12,
      isProduction,
    });

    await ensureUser({
      email: fanEmail,
      name: "Demo Fan",
      role: UserRole.FAN,
      passwordEnvKey: "SEED_FAN_PASSWORD",
      minProdPasswordLength: 8,
      isProduction,
    });
  }

  await prisma.match.upsert({
    where: { id: "demo" },
    update: {},
    create: {
      id: "demo",
      title: "Krikbuzz Super Showcase",
      teamA: "Mumbai Mavericks",
      teamB: "Bengaluru Blazers",
      battingTeam: "Mumbai Mavericks",
      bowlingTeam: "Bengaluru Blazers",
      maxOversPerInnings: 4,
      status: MatchStatus.LIVE,
      cycle: 1,
      lastSeq: 0,
      currentInnings: 1,
      currentOver: 1,
      runs: 0,
      wickets: 0,
      legalBallsBowled: 0,
      isAutoLive: true,
    },
  });

  console.log("Seed complete: ensured demo match ('demo').");
}

main()
  .catch((error: unknown) => {
    // Prisma errors can include connection details. Only print messages we control.
    console.error(error instanceof SeedInputError ? error.message : "Seed or rotation failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
