/**
 * Password rules and invite/reset email text (Checkpoint 3.3, DECISIONS rows 34–37).
 * Pure helpers (no I/O), shared by the forms, the server actions and the tests.
 */

import { randomInt } from "node:crypto";
import { appUrl } from "@/lib/app-url";

export const PASSWORD_MIN = 12;
/** Supabase Auth hashes with bcrypt, which ignores everything past 72 bytes. */
export const PASSWORD_MAX_BYTES = 72;

// No look-alikes (0/O, 1/l/I) so it can be typed from the email.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** A random temporary password: 4 groups of 4, e.g. "Tq7h-Wm3c-9KpR-xa4N" (~94 bits). */
export function generateTempPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let s = "";
    for (let i = 0; i < 4; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(s);
  }
  return groups.join("-");
}

/** The first problem with a new password, or null. */
export function passwordProblem(password: string, opts: { email: string; current?: string }): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return "That password is too long (72 bytes at most).";
  if (password.trim() !== password) return "Don’t start or end the password with a space.";
  const local = opts.email.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 3 && password.toLowerCase().includes(local)) return "Don’t use your email name in the password.";
  if (opts.current !== undefined && password === opts.current) return "Choose a password different from the current one.";
  if (/^(.)\1+$/.test(password)) return "Choose a less predictable password.";
  return null;
}

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const firstName = (name: string) => oneLine(name).split(" ")[0] || "there";

export function resetUrl(baseUrl: string, token: string): string {
  return appUrl(baseUrl, `/login/reset/${token}`);
}

/** The invite email. It carries the temporary password (DECISIONS row 34). */
export function inviteEmail(opts: {
  name: string;
  email: string;
  tempPassword: string;
  baseUrl: string;
  company: string;
  expiresText: string;
  testMode: boolean;
  resend: boolean;
}) {
  const where = oneLine(opts.company) || "the proposal app";
  const subject = `${opts.testMode ? "[TEST] " : ""}${opts.resend ? "Your new temporary password" : "Your account"} for ${where}`.slice(0, 250);
  const text = [
    `Hi ${firstName(opts.name)},`,
    opts.resend
      ? "An administrator issued you a new temporary password. The one sent earlier no longer works."
      : `An administrator created an account for you in ${where}'s proposal app.`,
    `Sign in: ${appUrl(opts.baseUrl, "/login")}\nEmail: ${opts.email}\nTemporary password: ${opts.tempPassword}`,
    `You'll be asked to choose your own password straight away. The temporary password stops working on ${opts.expiresText}; after that, ask your administrator to send a new one.`,
    "If you weren't expecting this, ignore this email and tell your administrator.",
  ].join("\n\n");
  return { subject, text };
}

export function resetEmail(opts: { name: string; url: string; company: string; sentByAdmin: boolean; testMode: boolean }) {
  const where = oneLine(opts.company) || "the proposal app";
  const subject = `${opts.testMode ? "[TEST] " : ""}Reset your password for ${where}`.slice(0, 250);
  const text = [
    `Hi ${firstName(opts.name)},`,
    opts.sentByAdmin ? "An administrator sent you a link to choose a new password." : "Someone (hopefully you) asked to reset your password.",
    `Choose a new password: ${opts.url}`,
    "The link works once, for 30 minutes. Using it signs you out on every device.",
    opts.sentByAdmin ? "" : "If you didn't ask for this, ignore this email; your password stays the same.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, text };
}
