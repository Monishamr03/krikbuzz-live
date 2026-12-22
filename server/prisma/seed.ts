import "dotenv/config";
import bcrypt from "bcrypt";
import { PrismaClient, MatchStatus, UserRole } from "@prisma/client";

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
  const value = process.env[envKey]?.trim();
  if (!value) {
    throw new Error(
      `Missing ${envKey} in environment. Set ${envKey} in server/.env (never hardcode passwords in seed.ts).`
    );
  }
  if (FORBIDDEN_PLACEHOLDERS.has(value)) {
    throw new Error(
      `${envKey} is set to a weak or placeholder value. Choose a unique strong password in server/.env.`
    );
  }
  if (isProduction && value.length < minLength) {
    throw new Error(`${envKey} must be at least ${minLength} characters in production.`);
  }
  if (!isProduction && value.length < 8) {
    throw new Error(`${envKey} must be at least 8 characters.`);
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
  const passwordHash = await bcrypt.hash(password, 10);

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

async function main() {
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
  .catch((err) => {
    console.error("Seed failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
