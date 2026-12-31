import { describe, expect, it } from "vitest";
import { browserLabel, hashLinkToken, linkUrl, newLinkToken } from "@/lib/links/token";

describe("private link tokens", () => {
  it("are 43-character base64url strings with a 64-hex hash, different every time", () => {
    const a = newLinkToken();
    const b = newLinkToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.token).not.toBe(b.token);
    expect(hashLinkToken(a.token)).toBe(a.hash);
  });

  it("never hashes malformed input", () => {
    expect(hashLinkToken("")).toBeNull();
    expect(hashLinkToken("short")).toBeNull();
    expect(hashLinkToken("a".repeat(42) + "=")).toBeNull();
    expect(hashLinkToken("../../etc/passwd" + "a".repeat(27))).toBeNull();
  });

  it("builds the URL without a double slash", () => {
    expect(linkUrl("https://app.example/", "abc")).toBe("https://app.example/p/abc");
  });

  it("uses only the origin of the base URL, so a path in the setting can't break the link", () => {
    expect(linkUrl("https://app.example/login", "abc")).toBe("https://app.example/p/abc");
    expect(linkUrl("https://app.example/login/?next=/x", "abc")).toBe("https://app.example/p/abc");
  });

  it("logs a short browser label, not the user-agent", () => {
    expect(browserLabel("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")).toBe("Chrome 140");
    expect(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1")).toBe(
      "Safari 18 (mobile)",
    );
    expect(browserLabel("Mozilla/5.0 (Windows NT 10.0; rv:130.0) Gecko/20100101 Firefox/130.0")).toBe("Firefox 130");
    expect(browserLabel("Mozilla/5.0 ... Chrome/140.0 Safari/537.36 Edg/140.0")).toBe("Edge 140");
    expect(browserLabel("Mozilla/5.0 (compatible; Barracuda Sentinel)")).toBe("Mail scanner or bot");
    expect(browserLabel(null)).toBe("Unknown");
  });
});

import { linkStatus } from "@/lib/links/status";

describe("link status (same rules as the database)", () => {
  const base = { revoked_at: null, revoke_reason: null, expires_at: "2027-01-31T23:00:00Z" };
  const now = new Date("2027-01-10T12:00:00Z");
  it("is inactive until the email is accepted, whatever else is true", () => {
    expect(linkStatus(base, false, now)).toBe("not_available");
    expect(linkStatus({ ...base, revoked_at: "2027-01-01T00:00:00Z", revoke_reason: "manual" }, false, now)).toBe("not_available");
  });
  it("then checks revocation before expiry", () => {
    expect(linkStatus({ ...base, revoked_at: "2027-01-01T00:00:00Z", revoke_reason: "replaced", expires_at: "2027-01-01T00:00:00Z" }, true, now)).toBe("replaced");
    expect(linkStatus({ ...base, revoked_at: "2027-01-01T00:00:00Z", revoke_reason: "manual" }, true, now)).toBe("revoked");
    expect(linkStatus({ ...base, expires_at: "2027-01-10T12:00:00Z" }, true, now)).toBe("expired");
    expect(linkStatus(base, true, now)).toBe("ok");
  });
});
