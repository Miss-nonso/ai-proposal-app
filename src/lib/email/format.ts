/**
 * Pure helpers for outgoing email (no I/O, unit-tested).
 */

/** Strip characters that would break or inject into a header. */
function headerText(s: string): string {
  return s.replace(/[\r\n\t"<>\\]+/g, " ").replace(/\s+/g, " ").trim();
}

/** `"Ada Obi at Invented Studio" <proposals@example.com>`; the address is always the sending mailbox. */
export function fromHeader(salesperson: string, company: string, address: string): string {
  const name = [headerText(salesperson), headerText(company)].filter(Boolean).join(" at ").slice(0, 120);
  return name ? `"${name}" <${address}>` : address;
}

/** `"Ada" <ada@client.example>` */
export function addressHeader(name: string, address: string): string {
  const n = headerText(name).slice(0, 120);
  return n ? `"${n}" <${address}>` : address;
}

/** The domain used in Message-IDs: the sending mailbox's domain. */
export function messageDomain(fromAddress: string): string {
  const d = fromAddress.split("@")[1]?.trim().toLowerCase() ?? "";
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new Error("EMAIL_FROM has no valid domain");
  return d;
}

export type SmtpErrorLike = {
  code?: string;
  command?: string;
  responseCode?: number;
  response?: string;
  message?: string;
  /** Set by sendEmail: "connect" = failed while checking the connection and sign-in, before any message was offered. */
  stage?: "connect" | "message";
};

export type SendOutcome = "failed" | "not_confirmed";

// Replies to these SMTP commands come before the message content is offered, so a
// failure tagged with one of them means nothing was accepted. Note: nodemailer tags
// every timeout and dropped connection "CONN", at ANY stage (even while waiting for
// the final reply after the PDF was sent), so "CONN" is deliberately not here.
const BEFORE_HANDOVER = /^(EHLO|HELO|LHLO|STARTTLS|AUTH\b.*|MAIL FROM|RCPT TO|DATA)$/i;
// Errors that can only happen before a message is offered (setup, DNS, TLS, sign-in).
const SAFE_CODES = new Set(["ECONFIG", "EAUTH", "EDNS", "ETLS", "EENVELOPE", "ENOAUTH", "EOAUTH2", "ESIMULATED"]);

/**
 * Was the message certainly not accepted ("failed", safe to try again), or is it
 * unclear ("not_confirmed", a person must check the Sent folder)?
 * Anything we can't place is treated as unclear: a wrong "not confirmed" costs a
 * look in the Sent folder; a wrong "failed" can send the client a second copy.
 */
export function classifySmtpError(err: SmtpErrorLike): SendOutcome {
  if (err.stage === "connect") return "failed";
  const command = (err.command ?? "").trim();
  if (command && BEFORE_HANDOVER.test(command)) return "failed";
  if (err.code && SAFE_CODES.has(err.code)) return "failed";
  // After the content was sent, an explicit rejection reply means it was not accepted.
  if (typeof err.responseCode === "number" && err.responseCode >= 400 && err.responseCode < 600) return "failed";
  return "not_confirmed";
}

/** A short, secret-free description for the log. */
export function smtpErrorDetail(err: SmtpErrorLike): string {
  const parts = [err.code, err.command, err.responseCode, (err.response ?? err.message ?? "").replace(/\s+/g, " ").slice(0, 300)];
  return parts.filter((x) => x !== undefined && x !== "").join(" · ").slice(0, 500);
}
