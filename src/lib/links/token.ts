import { createHash, randomBytes } from "node:crypto";
import { appUrl } from "@/lib/app-url";

/**
 * Private proposal links. The token is 32 random bytes (base64url, 43 characters).
 * Only its SHA-256 is stored; the raw token lives only in the frozen client email.
 */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function newLinkToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token, "utf8").digest("hex") };
}

/** SHA-256 hex of a well-formed token, or null for anything else (never looked up). */
export function hashLinkToken(token: string): string | null {
  if (!TOKEN.test(token)) return null;
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function linkUrl(baseUrl: string, token: string): string {
  return appUrl(baseUrl, `/p/${token}`);
}

/**
 * A short browser label for the visit log ("Chrome 140", "Mail scanner or bot"),
 * never the full user-agent string, and never an address.
 */
export function browserLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (!ua) return "Unknown";
  if (/bot|crawl|spider|preview|scan|proofpoint|mimecast|barracuda|google-safety|safelinks|curl|wget|python|java\//i.test(ua)) {
    return "Mail scanner or bot";
  }
  const pick = (re: RegExp, name: string) => {
    const m = ua.match(re);
    return m ? `${name} ${m[1]}` : null;
  };
  const label =
    pick(/Edg(?:e|A|iOS)?\/(\d+)/, "Edge") ??
    pick(/OPR\/(\d+)/, "Opera") ??
    pick(/Firefox\/(\d+)/, "Firefox") ??
    pick(/CriOS\/(\d+)/, "Chrome") ??
    pick(/Chrome\/(\d+)/, "Chrome") ??
    (/Safari\//.test(ua) ? pick(/Version\/(\d+)/, "Safari") ?? "Safari" : null) ??
    "Other";
  const device = /Mobile|Android|iPhone|iPad/.test(ua) ? " (mobile)" : "";
  return `${label}${device}`.slice(0, 40);
}
