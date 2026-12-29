/** Client email checks: syntax, likely typos, and internal/own addresses. */

const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:"]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/i;

export function isValidEmail(value: string): boolean {
  return value.length <= 320 && EMAIL_PATTERN.test(value.trim());
}

/** Free mail providers: never treated as "internal" domains. */
export const PUBLIC_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "outlook.com",
  "hotmail.com", "hotmail.co.uk", "live.com", "msn.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "zoho.com", "gmx.com", "mail.com",
]);

const COMMON_DOMAINS = [
  "gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "live.com", "aol.com",
  "protonmail.com", "yahoo.co.uk", "hotmail.co.uk",
];

/** Frequent typos of popular domains that are real domains but almost never intended. */
const KNOWN_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com", "gmail.co": "gmail.com",
  "gmail.con": "gmail.com", "gnail.com": "gmail.com", "gmaill.com": "gmail.com", "gmail.cm": "gmail.com",
  "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yahoo.co": "yahoo.com", "yahoo.con": "yahoo.com",
  "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotmail.co": "hotmail.com", "hotnail.com": "hotmail.com",
  "outlok.com": "outlook.com", "outllook.com": "outlook.com", "outlook.co": "outlook.com",
  "iclod.com": "icloud.com", "icloud.co": "icloud.com",
};

const SUSPICIOUS_TLDS = new Set(["con", "cmo", "comm", "om", "cm", "co.ng.com", "nett", "orgg"]);

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

/** Returns a suggested correction when the domain looks mistyped. */
export function suggestEmailCorrection(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();

  if (KNOWN_TYPOS[domain]) return `${local}@${KNOWN_TYPOS[domain]}`;
  if (COMMON_DOMAINS.includes(domain)) return null;

  for (const d of COMMON_DOMAINS) {
    if (levenshtein(domain, d) === 1) return `${local}@${d}`;
  }
  const tld = domain.split(".").slice(1).join(".");
  if (SUSPICIOUS_TLDS.has(tld) || /\.(con|cmo|comm)$/.test(domain)) {
    return `${local}@${domain.replace(/\.(con|cmo|comm)$/, ".com")}`;
  }
  return null;
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

/**
 * Internal domains = company domains of our own users (excluding free mail).
 */
export function internalDomainsFrom(userEmails: string[]): Set<string> {
  const out = new Set<string>();
  for (const e of userEmails) {
    const d = emailDomain(e);
    if (d && !PUBLIC_EMAIL_DOMAINS.has(d)) out.add(d);
  }
  return out;
}
