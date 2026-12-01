import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { GA4_ORIGIN, Ga4Error } from "./ga4Contracts";

const aad = Buffer.from(`${GA4_ORIGIN}:ga4-member-handoff:v1`);
function key(secret: string | undefined) {
  if (!secret || secret.length < 32) throw new Ga4Error("GA4_CONFIGURATION");
  return createHash("sha256").update(aad).update(secret).digest();
}
/** Opaque member-bound handoff, not a Google credential or an authentication token. */
export function createGa4ConnectionUrl(userId: string, secret: string | undefined, now = Date.now()) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(JSON.stringify({userId,expiresAt:now+300_000})),cipher.final()]);
  const ticket = ["v1",iv.toString("base64url"),body.toString("base64url"),cipher.getAuthTag().toString("base64url")].join(".");
  const url = new URL("/api/auth/google-analytics", GA4_ORIGIN);
  url.searchParams.set("ga4_ticket", ticket);
  return url.toString();
}
export function validateGa4ConnectionTicket(ticket: unknown, userId: string, secret: string | undefined, now=Date.now()) {
  try {
    if (typeof ticket !== "string" || ticket.length > 2048 || !/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/.test(ticket)) return false;
    const [,iv,body,tag]=ticket.split(".");
    const decipher=createDecipheriv("aes-256-gcm",key(secret),Buffer.from(iv,"base64url"));
    decipher.setAAD(aad);decipher.setAuthTag(Buffer.from(tag,"base64url"));
    const value=JSON.parse(Buffer.concat([decipher.update(Buffer.from(body,"base64url")),decipher.final()]).toString("utf8"));
    return value.userId===userId && Number.isSafeInteger(value.expiresAt) &&
      value.expiresAt>now && value.expiresAt<=now+300_000;
  } catch { return false; }
}
