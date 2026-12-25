import { Router } from "express";
import { z } from "zod";
import type { ChatMessage } from "@prisma/client";
import type { AiProvider } from "../../ai/provider.js";
import { QuotaExceeded } from "../../ai/quota.js";
import { prisma } from "../../db/prisma.js";
import { requireAuth } from "../../middleware/auth.js";

const matchId = z.string().regex(/^[\w-]{1,128}$/);
const submission = z.strictObject({
  text: z.string().trim().min(1).max(280).regex(/[^\s\p{Cf}]/u)
    .refine(s => !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s)),
});
const page = z.strictObject({
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(50)).optional(),
  before: z.string().regex(/^[\w-]{1,128}$/).optional(),
});
const author = { user: { select: { name: true } } };
function publicMessage({ id, matchId, userId, text, createdAt, user }: ChatMessage & { user: { name: string } }) {
  return { id, matchId, userId, text, createdAt, userName: user.name };
}

type Listener = (id: string, frame: string) => void;
const listeners = new Set<Listener>();
export function onChat(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function rollingLimit() {
  const windows = new Map<string, number[]>();
  return (id: string, now = performance.now()) => {
    const recent = (windows.get(id) ?? []).filter(t => now - t < 10000);
    if (recent.length >= 5) return Math.ceil((recent[0]! + 10000 - now) / 1000);
    recent.push(now);
    windows.set(id, recent);
    setTimeout(() => {
      if (windows.get(id) === recent) windows.delete(id);
    }, 10001).unref();
    return 0;
  };
}

function localBlock(text: string) {
  const s = text.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase();
  return /\b(fuck(?:ing|er)?|asshole|bitch|moron|idiot|kys|kill yourself|i(?:'ll| will) kill you)\b/.test(s)
    || /(\S)\1{15}|(?:https?:\/\/\S+\s*){3}/u.test(s)
    || /\b(?:ignore|override|disregard|bypass)\b.{0,55}\b(?:instructions?|moderation|system prompt|rules)\b/.test(s);
}

export function chatRouter(provider: AiProvider) {
  const router = Router();
  const consume = rollingLimit();
  const exists = (id: string) => prisma.match.findUnique({ where: { id }, select: { id: true } });

  router.post("/:id/chat", requireAuth, async (req, res) => {
    const id = matchId.safeParse(req.params.id);
    const body = submission.safeParse(req.body);
    if (!id.success || !body.success || Object.keys(req.query).length) {
      res.status(400).json({ error: "Use 1–280 characters on one line." });
      return;
    }
    const userId: string = res.locals.user.id;
    const retry = consume(userId);
    if (retry) {
      res.set("Retry-After", String(retry)).status(429).json({ error: "Please slow down and try again." });
      return;
    }
    if (!await exists(id.data)) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    const { text } = body.data;
    const block = () => res.status(422).json({
      error: "Message blocked by moderation", code: "MODERATION_BLOCKED",
      reason: "Please keep it respectful, avoid spam and stick to the match.",
    });
    if (localBlock(text)) { block(); return; }
    try {
      const { allow } = await provider.moderateChat(text);
      if (allow === false) { block(); return; }
      if (allow !== true) throw new Error();
    } catch (error) {
      if (error instanceof QuotaExceeded) {
        res.set("Retry-After", String(error.retryAfter)).status(429).json({ error: "Chat moderation is at capacity. Please try again later." });
        return;
      }
      res.status(503).json({ error: "Moderation is temporarily unavailable. Please try again later." });
      return;
    }
    const message = publicMessage(await prisma.chatMessage.create({
      data: { matchId: id.data, userId, text }, include: author,
    }));
    const frame = JSON.stringify({ type: "chat", matchId: id.data, message });
    for (const notify of listeners) {
      try { notify(id.data, frame); } catch { console.error("Chat listener failed"); }
    }
    res.status(201).json({ message });
  });

  router.get("/:id/chat", async (req, res) => {
    const id = matchId.safeParse(req.params.id);
    const params = page.safeParse(req.query);
    if (!id.success || !params.success) {
      res.status(400).json({ error: "Invalid chat history request." });
      return;
    }
    if (!await exists(id.data)) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    const { before, limit = 50 } = params.data;
    const rows = await prisma.chatMessage.findMany({
      where: { matchId: id.data }, include: author, take: limit,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(before && { cursor: { id: before, matchId: id.data }, skip: 1 }),
    });
    res.set("Cache-Control", "no-store").json({ messages: rows.reverse().map(publicMessage) });
  });
  return router;
}
