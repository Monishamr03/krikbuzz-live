import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { env } from "./config/env.js";

export function createApp() {
  const app = express();

  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((origin) => origin.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: "64kb" }));

  // Required contract: GET /api/health -> {"status":"ok"}
  app.get("/api/health", (_req: Request, res: Response) => {
    res.status(200).json({ status: "ok" });
  });

  // Consistent 404 handler for unknown routes
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
  });

  // Consistent error handler
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (env.NODE_ENV !== "test") {
      console.error("Unhandled server error:", err.message);
    }
    res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" });
  });

  return app;
}
