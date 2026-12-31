import { describe, expect, it } from "vitest";
import { generateTempPassword, inviteEmail, passwordProblem, resetEmail, resetUrl } from "@/lib/accounts/password";

describe("temporary passwords", () => {
  it("are 4 groups of 4 from an alphabet without look-alikes, and differ each time", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = generateTempPassword();
      expect(p).toMatch(/^[A-HJ-NP-Za-km-z2-9]{4}(-[A-HJ-NP-Za-km-z2-9]{4}){3}$/);
      seen.add(p);
    }
    expect(seen.size).toBe(200);
  });
  it("pass the password rules themselves", () => {
    expect(passwordProblem(generateTempPassword(), { email: "ada@example.test" })).toBeNull();
  });
});

describe("passwordProblem", () => {
  const email = "ada.obi@example.test";
  it("needs 12 characters", () => {
    expect(passwordProblem("short-pass1", { email })).toMatch(/12/);
    expect(passwordProblem("long-enough-1", { email })).toBeNull();
  });
  it("refuses more than 72 bytes (bcrypt ignores the rest)", () => {
    expect(passwordProblem("é".repeat(37), { email })).toMatch(/72/);
    expect(passwordProblem("a1".repeat(36), { email })).toBeNull();
  });
  it("refuses the email name, leading or trailing spaces, one repeated character, and the current password", () => {
    expect(passwordProblem("my-ADA.OBI-pass", { email })).toMatch(/email/);
    expect(passwordProblem(" spaced-password", { email })).toMatch(/space/);
    expect(passwordProblem("aaaaaaaaaaaaaa", { email })).toMatch(/predictable/);
    expect(passwordProblem("same-as-before-1", { email, current: "same-as-before-1" })).toMatch(/different/);
  });
  it("ignores very short email names", () => {
    expect(passwordProblem("ab-is-in-here-1", { email: "ab@example.test" })).toBeNull();
  });
});

describe("account emails", () => {
  const base = "https://app.example.test/login";
  it("invite: sign-in URL from the origin, the email and temporary password, expiry, [TEST] in test mode", () => {
    const m = inviteEmail({ name: "Ada Obi", email: "ada@example.test", tempPassword: "Abcd-Efgh-Jkmn-Pqrs", baseUrl: base, company: "Invented Studio", expiresText: "3 January 2027 at 10:00", testMode: true, resend: false });
    expect(m.subject).toBe("[TEST] Your account for Invented Studio");
    expect(m.text).toContain("Hi Ada,");
    expect(m.text).toContain("Sign in: https://app.example.test/login\n");
    expect(m.text).toContain("Temporary password: Abcd-Efgh-Jkmn-Pqrs");
    expect(m.text).toContain("3 January 2027 at 10:00");
  });
  it("resend says the old password no longer works", () => {
    const m = inviteEmail({ name: "Ada", email: "a@x.test", tempPassword: "t", baseUrl: base, company: "", expiresText: "x", testMode: false, resend: true });
    expect(m.subject).toBe("Your new temporary password for the proposal app");
    expect(m.text).toMatch(/no longer works/);
  });
  it("reset: link, 30 minutes, different wording when an admin sent it", () => {
    const url = resetUrl(base, "tok");
    expect(url).toBe("https://app.example.test/login/reset/tok");
    const self = resetEmail({ name: "Ada Obi", url, company: "Invented Studio", sentByAdmin: false, testMode: false });
    expect(self.subject).toBe("Reset your password for Invented Studio");
    expect(self.text).toContain(url);
    expect(self.text).toMatch(/30 minutes/);
    expect(self.text).toMatch(/ignore this email/);
    const admin = resetEmail({ name: "Ada", url, company: "", sentByAdmin: true, testMode: true });
    expect(admin.subject.startsWith("[TEST] ")).toBe(true);
    expect(admin.text).toMatch(/administrator sent/);
    expect(admin.text).not.toMatch(/ignore this email/);
  });
});
