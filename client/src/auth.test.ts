import { afterEach, expect, it, vi } from "vitest";
import { authenticate, expiresAt, validate } from "./auth";

afterEach(() => { vi.unstubAllGlobals(); });
it("validates names, email and password bounds", () => {
  const password = crypto.randomUUID();
  expect(validate("a@example.org", password, " A ")).toMatch(/name/);
  expect(validate("invalid", password)).toMatch(/email/);
  expect(validate("a@example.org", password.slice(0, 7))).toMatch(/password/);
  expect(validate("a@example.org", password)).toBe("");
});
it("sends the saved token only in the Bearer header", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ user: { id: "1" } }));
  vi.stubGlobal("fetch", fetch);
  const token = crypto.randomUUID();
  expect(await authenticate("me", token)).toEqual({ user: { id: "1" }, token });
  expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/auth\/me$/),
    expect.objectContaining({ headers: { Authorization: "Bearer " + token } }));
});
it("clears rejected sessions", async () => {
  const removeItem = vi.fn();
  vi.stubGlobal("sessionStorage", { removeItem });
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  await expect(authenticate("me", crypto.randomUUID())).rejects.toThrow(/session ended/);
  expect(removeItem).toHaveBeenCalledOnce();
});
it("converts JWT seconds to browser time", () => {
  expect(expiresAt("x." + btoa(JSON.stringify({ exp: 456 })) + ".x")).toBe(456000);
});
it("does not show internal server errors", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "private" }, { status: 500 }));
  await expect(authenticate("login", {})).rejects.toThrow(/unavailable/);
});
