export type User = { id: string; email: string; name: string; role: "FAN" | "ADMIN" };
export type Session = { user: User; token: string };
export const storageKey = "krikbuzz.access";
export const base = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

export function validate(email: string, password: string, name?: string) {
  if (name !== undefined && (name.trim().length < 2 || name.trim().length > 60))
    return "Enter a display name with 2–60 characters.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "Enter a valid email address.";
  if (password.length < 8 || password.length > 128) return "Use 8–128 characters for your password.";
  return "";
}

export async function authenticate(action: "signup" | "login" | "me", data: string | object): Promise<Session> {
  const response = await fetch(base + "/api/auth/" + action, {
    signal: AbortSignal.timeout(15000),
    ...(typeof data === "string"
      ? { headers: { Authorization: "Bearer " + data } }
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    if (response.status === 401 && action === "me") {
      sessionStorage.removeItem(storageKey);
      throw new Error("Your session ended. Please log in again.");
    }
    if ([400, 401, 409, 429].includes(response.status)) {
      const { error } = await response.json();
      if (typeof error === "string") throw new Error(error);
    }
    throw new Error("Account service unavailable. Please try again.");
  }
  const result = await response.json();
  return { user: result.user, token: typeof data === "string" ? data : result.token };
}

export function expiresAt(token: string) {
  const payload = token.split(".")[1]!;
  return Number(JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).exp) * 1000;
}
