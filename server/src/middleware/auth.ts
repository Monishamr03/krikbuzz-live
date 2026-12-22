import type { RequestHandler } from "express";
import type { UserRole } from "@prisma/client";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";

const key = new TextEncoder().encode(env.JWT_SECRET);
const issuer = "krikbuzz-live";
const audience = "krikbuzz-api";
export const publicFields = { id: true, name: true, email: true, role: true } as const;

export function issueToken(id: string) {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(id).setIssuer(issuer).setAudience(audience)
    .setIssuedAt().setExpirationTime(env.JWT_EXPIRES_IN).sign(key);
}

const bearer = z.string().max(2048).regex(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i);

export const requireAuth: RequestHandler = async (req, res, next) => {
  const header = bearer.safeParse(req.get("authorization"));
  const reject = () => {
    res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Please sign in again." });
  };
  if (!header.success) return reject();

  let id: string;
  try {
    const { payload } = await jwtVerify(header.data.slice(7), key, {
      algorithms: ["HS256"], issuer, audience, requiredClaims: ["sub", "exp", "iat"],
    });
    id = z.string().min(1).max(128).parse(payload.sub);
  } catch {
    return reject();
  }
  // Check current permissions even if the account changed after token issuance.
  const user = await prisma.user.findUnique({ where: { id }, select: publicFields });
  if (!user) return reject();
  res.locals.user = user;
  next();
};

export function requireRole(role: UserRole): RequestHandler {
  return (_req, res, next) => {
    if (res.locals.user?.role !== role) {
      res.status(403).json({ error: "Access denied." });
      return;
    }
    next();
  };
}
