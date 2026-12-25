import { createHash } from "node:crypto";
import bcrypt from "bcrypt";
import { z } from "zod";

export const passwordSchema = z.string().min(8).max(128).refine(value => !/[\uD800-\uDFFF]/u.test(value));

// bcrypt reads only 72 bytes. Bind longer passwords to the full input and
// per-user salt. Mark the format so a raw digest cannot be used to log in.
const longFormat = "sha384:";
function digest(password: string, salt: string) {
  return createHash("sha384").update(salt).update(password).digest("base64");
}

export async function hashPassword(password: string) {
  if (Buffer.byteLength(password) <= 72) return bcrypt.hash(password, 10);
  const salt = await bcrypt.genSalt(10);
  return longFormat + await bcrypt.hash(digest(password, salt), salt);
}

export async function matchesPassword(password: string, stored: string) {
  if (stored.startsWith(longFormat)) {
    const hash = stored.slice(longFormat.length);
    return bcrypt.compare(digest(password, hash.slice(0, 29)), hash);
  }
  const valid = await bcrypt.compare(password, stored);
  return valid && Buffer.byteLength(password) <= 72;
}
