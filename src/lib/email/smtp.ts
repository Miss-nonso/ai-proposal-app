import "server-only";
import nodemailer from "nodemailer";
import { serverEnv } from "@/lib/env";

export type SmtpConfig = { host: string; port: number; user: string; password: string; from: string };

/** The SMTP settings, or null when email isn't set up yet. Names only are ever reported, never values. */
export function smtpConfig(): SmtpConfig | null {
  const env = serverEnv();
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASSWORD || !env.EMAIL_FROM) return null;
  return { host: env.SMTP_HOST, port: env.SMTP_PORT ?? 465, user: env.SMTP_USER, password: env.SMTP_PASSWORD, from: env.EMAIL_FROM };
}

export type OutgoingEmail = {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  messageId?: string;
  headers: Record<string, string>;
  attachment?: { filename: string; content: Buffer };
};

/**
 * Sends one email. Resolves with the server's reply when the server accepted it;
 * rejects with nodemailer's error (code / command / responseCode) otherwise.
 * Short timeouts keep the request inside the hosting function's time limit.
 *
 * With `checkFirst`, the connection and sign-in are checked on their own first
 * (no message is offered), and an error there carries stage "connect": certainly
 * nothing was sent. Errors from the real send carry stage "message".
 */
export async function sendEmail(cfg: SmtpConfig, mail: OutgoingEmail, opts: { checkFirst?: boolean } = {}): Promise<{ response: string }> {
  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 465,
    requireTLS: cfg.port !== 465,
    auth: { user: cfg.user, pass: cfg.password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  const tag = (err: unknown, stage: "connect" | "message") => {
    if (err && typeof err === "object") Object.assign(err, { stage });
    return err;
  };
  try {
    if (opts.checkFirst) {
      try {
        await transport.verify();
      } catch (err) {
        throw tag(err, "connect");
      }
    }
    let info;
    try {
      info = await transport.sendMail({
      from: mail.from,
      to: mail.to,
      replyTo: mail.replyTo,
      subject: mail.subject,
      text: mail.text,
      ...(mail.messageId ? { messageId: mail.messageId } : {}),
      headers: mail.headers,
      attachments: mail.attachment
        ? [{ filename: mail.attachment.filename, content: mail.attachment.content, contentType: "application/pdf" }]
        : [],
      });
    } catch (err) {
      throw tag(err, "message");
    }
    if (info.rejected?.length) {
      // The server refused the recipient; nothing was accepted for it.
      throw Object.assign(new Error("Recipient refused by the mail server"), { code: "EENVELOPE", command: "RCPT TO", response: String(info.response ?? "") });
    }
    return { response: String(info.response ?? "") };
  } finally {
    transport.close();
  }
}
