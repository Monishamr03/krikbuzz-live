import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// Injects all emitted hashed production assets (JS/CSS/images/fonts) into dist/sw.js
// with a deterministic content-derived cache version so first-visit offline reload always works.
function krikbuzzPrecache(): Plugin {
  return {
    name: "krikbuzz-precache",
    apply: "build",
    closeBundle() {
      const distDir = resolve(process.cwd(), "dist");
      const swPath = resolve(distDir, "sw.js");
      const assetsDir = resolve(distDir, "assets");
      if (!existsSync(swPath)) return;

      const assets = existsSync(assetsDir)
        ? readdirSync(assetsDir)
            .filter((name) => !name.endsWith(".map"))
            .sort()
            .map((name) => `/assets/${name}`)
        : [];

      const hash = createHash("sha256");
      for (const rel of assets) {
        hash.update(rel);
        hash.update(readFileSync(resolve(distDir, rel.slice(1))));
      }
      const version = hash.digest("hex").slice(0, 12) || "v1";

      const injected = assets.map((a) => `  ${JSON.stringify(a)},`).join("\n");
      const source = readFileSync(swPath, "utf8")
        .replace("__KRIKBUZZ_CACHE_VERSION__", version)
        .replace("  /*__KRIKBUZZ_PRECACHE_ASSETS__*/", injected);
      writeFileSync(swPath, source, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), krikbuzzPrecache()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:4000",
      "/ws": {
        target: "ws://localhost:4000",
        ws: true,
      },
    },
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: {
      "/api": "http://localhost:4000",
      "/ws": {
        target: "ws://localhost:4000",
        ws: true,
      },
    },
  },
});
