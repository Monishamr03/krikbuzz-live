import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { env } from "./config/env.js";

import { authRouter } from "./modules/auth/router.js";
import { matches } from "./modules/matches/router.js";

import { askRouter } from "./ai/ask.js";
import { createProvider, type AiProvider } from "./ai/provider.js";
import { chatRouter } from "./modules/chat/router.js";
import { pushRouter } from "./modules/push/router.js";
import { createReadiness } from "./runtime/readiness.js";
import { diagnostic, safeError } from "./runtime/monitor.js";

export function createApp(provider:AiProvider = createProvider(), ready = createReadiness()) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.trustedProxies.length ? env.trustedProxies : false);
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    if (env.NODE_ENV === "production") res.set("Strict-Transport-Security", "max-age=31536000");
    next();
  });

  app.use(
    cors({
      origin: env.corsOrigins,
      credentials: true,
      exposedHeaders: ["Retry-After", "X-Server-Time-Ms"],
    })
  );
  app.use(express.json({ limit: "64kb" }));

  // Required contract: GET /api/health -> {"status":"ok"}
  app.get("/api/health", (_req: Request, res: Response) => {
    res.set("X-Server-Time-Ms", String(Date.now())).status(200).json({ status: "ok" });
  });
  app.get("/api/ready", async (_req, res) => {
    const available = await ready();
    res.set("Cache-Control", "no-store").status(available ? 200 : 503)
      .json({ status: available ? "ready" : "not_ready" });
  });

  app.use("/api/auth", authRouter());
  app.use("/api/push", pushRouter());
  app.use("/api/matches", matches);
  app.use("/api/matches", chatRouter(provider));

  app.use("/api/matches", askRouter(provider.generate));

  // Consistent 404 handler for unknown routes
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
  });

  // Consistent error handler
  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    if ("status" in err && (err.status === 400 || err.status === 413 || err.status === 415)) {
      res.status(err.status).json({ error: "Invalid request body." });
      return;
    }
    if (env.NODE_ENV !== "test") {
      diagnostic("Unhandled server error", {
        stage: "http.unhandled",
        method: req.method,
        path: /^[\w/-]{1,128}$/.test(req.path) ? req.path : undefined,
        ...safeError(err),
      });
    }
    res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" });
  });

  return app;
}
