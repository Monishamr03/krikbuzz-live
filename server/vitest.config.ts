import { randomBytes } from "node:crypto";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    env: { JWT_SECRET: randomBytes(32).toString("hex"), JWT_EXPIRES_IN: "1h", DATABASE_URL: "", DIRECT_URL: "" },
    include: ["tests/**/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
  },
});
