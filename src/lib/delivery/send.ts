import "server-only";
import { createHash } from "node:crypto";
import type { UserClient } from "@/lib/ai/run";
import { addressHeader, classifySmtpError, fromHeader, messageDomain, smtpErrorDetail, type SmtpErrorLike } from "@/lib/email/format";
import { sendEmail, smtpConfig } from "@/lib/email/smtp";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";
import { VERSION_BUCKET } from "@/lib/versions/submission";

export type SendResult =
  | { ok: true; state: "accepted_by_provider"; message: string }
  | { ok: false; state: "refused" | "failed" | "not_confirmed" | "sending" | "already"; message: string; reference?: string };

type StartRow = {
  ok: boolean;
  reason: string;
  message: string | null;
  delivery_id: string | null;
  already: boolean;
  attempt: number | null;
  is_test: boolean | null;
  subject: string | null;
  message_id: string | null;
};

const ALREADY: Record<string, string> = {
  sending: "This version is being sent right now. Wait a moment and reload; it won’t be sent twice.",
  accepted_by_provider: "This version was already sent to this recipient. It won’t be sent twice.",
  delivery_not_confirmed:
    "An earlier send of this version could not be confirmed. Check the Sent folder of the sending mailbox before doing anything else; it won’t be sent again automatically.",
  bounced: "This version bounced for this recipient. The address needs correcting and a new approval.",
};

/**
 * Sends an approved version to its approved recipient.
 * The database re-checks everything and records the send before any email
 * leaves; the outcome is then recorded by the server (service role).
 */
export async function sendApprovedVersion(supabase: UserClient, userId: string, versionId: string, confirmedSha256: string): Promise<SendResult> {
  const cfg = smtpConfig();
  if (!cfg) {
    return { ok: false, state: "refused", message: "Email isn’t set up yet, so nothing was sent. Tell your administrator (the mail settings are missing on the server)." };
  }

  const { data, error } = await supabase.rpc("start_delivery", {
    p_version_id: versionId,
    p_pdf_sha256: confirmedSha256,
    p_message_domain: messageDomain(cfg.from),
  });
  if (error) {
    const rep = await reportError(error, { area: "delivery.start", userId, details: { versionId } });
    return { ok: false, state: "refused", message: `${rep.message} Nothing was sent.`, reference: rep.reference };
  }
  const start = (data as StartRow[])[0];
  if (!start?.ok) {
    return { ok: false, state: "refused", message: start?.message ?? "This version can’t be sent." };
  }

  const admin = createServiceClient();
  const deliveryId = start.delivery_id!;

  if (start.already) {
    const { data: d } = await admin.from("deliveries").select("state").eq("id", deliveryId).maybeSingle();
    const state = (d?.state as string | undefined) ?? "sending";
    return { ok: false, state: "already", message: ALREADY[state] ?? "This version was already sent." };
  }

  const finish = async (outcome: "accepted" | "failed" | "not_confirmed", response: string, errText: string) => {
    const { error: fErr } = await admin.rpc("finish_delivery", {
      p_delivery_id: deliveryId,
      p_outcome: outcome,
      p_smtp_response: response,
      p_error: errText,
    });
    return fErr;
  };

  // Everything below runs after the send was recorded. Until an outcome is saved the row stays
  // "sending"; the stuck-send check turns it into "not confirmed" for a person to resolve.
  let accepted = false;
  let smtpStarted = false;
  try {
    const { data: v, error: vErr } = await admin
      .from("proposal_versions")
      .select("id, number, created_by, pdf_path, pdf_sha256, recipient_email, recipient_name, reply_to, email_body, snapshot, proposals (reference)")
      .eq("id", versionId)
      .single();
    if (vErr) throw vErr;
    const p = v.proposals as unknown as { reference: string };
    // The From name is the person who prepared (and signed) this version, even if the proposal
    // was reassigned since, so the header matches the frozen signature (DECISIONS row 32).
    const { data: preparer } = await admin.from("profiles").select("full_name").eq("id", v.created_by).maybeSingle();
    const company = String((v.snapshot as { settings?: { profile?: { company_name?: string } } })?.settings?.profile?.company_name ?? "");

    const [{ data: forced, error: swErr }, { data: loseOutcomeRaw, error: sw2Err }] = await Promise.all([
      admin.rpc("failure_active", { p_target: "email" }),
      admin.rpc("failure_active", { p_target: "email_unconfirmed" }),
    ]);
    if (swErr) throw swErr;
    if (sw2Err) throw sw2Err;
    // The email failure switches apply to test sends only, never to a real client send.
    const loseOutcome = Boolean(loseOutcomeRaw) && Boolean(start.is_test);
    if (forced && start.is_test) {
      throw Object.assign(new Error("Simulated failure: email sending (failure switch is on)"), { code: "ESIMULATED" });
    }

    const { data: file, error: dErr } = await admin.storage.from(VERSION_BUCKET).download(v.pdf_path);
    if (dErr) throw dErr;
    const bytes = Buffer.from(await file.arrayBuffer());
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== v.pdf_sha256) {
      throw Object.assign(new Error("Stored PDF does not match the approved hash"), { code: "EINTEGRITY" });
    }

    smtpStarted = true;
    const result = await sendEmail(cfg, {
      from: fromHeader(preparer?.full_name ?? "", company, cfg.from),
      to: addressHeader(v.recipient_name, v.recipient_email),
      replyTo: v.reply_to,
      subject: start.subject!,
      text: v.email_body,
      messageId: start.message_id!,
      headers: { "X-Proposal-Reference": `${p.reference} v${v.number}`, "X-Delivery-Id": deliveryId },
      attachment: { filename: `${p.reference}-v${v.number}.pdf`, content: bytes },
    }, { checkFirst: true });
    accepted = true;

    if (loseOutcome) {
      // Failure switch (testing): behave as if the server died right after hand-over. Nothing is
      // recorded, so the row stays "sending" until the scheduled check marks it "not confirmed".
      const rep = await reportError(new Error("Simulated failure: email outcome not recorded (failure switch is on)"), {
        area: "delivery.finish",
        userId,
        details: { deliveryId, simulated: true },
      });
      return {
        ok: false,
        state: "sending",
        message: `The outcome of this send was not recorded (failure switch: “Email outcome lost after hand-over”). Within about 15 minutes it will be marked “not confirmed” and a manager will be alerted. Do not send it again. Reference ${rep.reference}.`,
        reference: rep.reference,
      };
    }

    const fErr = await finish("accepted", result.response, "");
    if (fErr) {
      const rep = await reportError(fErr, { area: "delivery.finish", userId, details: { deliveryId, outcome: "accepted" } });
      return {
        ok: false,
        state: "sending",
        message: `The email was accepted by the mail server, but the app could not record it (reference ${rep.reference}). Do not send it again.`,
        reference: rep.reference,
      };
    }
    return {
      ok: true,
      state: "accepted_by_provider",
      message: `Sent: the mail server accepted the email to ${v.recipient_email}${start.is_test ? " (test mode)" : ""}.`,
    };
  } catch (err) {
    if (accepted) throw err;
    const e = err as SmtpErrorLike;
    // Problems before the SMTP conversation (loading, failure switch, integrity) never sent anything.
    const outcome = smtpStarted ? classifySmtpError(e) : "failed";
    const detail = smtpErrorDetail(e);
    const rep = await reportError(err, { area: "delivery.send", userId, details: { deliveryId, versionId, outcome, smtp: detail } });
    const fErr = await finish(outcome, e.response ?? "", detail);
    if (fErr) await reportError(fErr, { area: "delivery.finish", userId, details: { deliveryId, outcome } });

    if (outcome === "failed") {
      const why =
        e.code === "ESIMULATED"
          ? "the failure switch is on (testing)"
          : e.code === "EAUTH"
            ? "the mail server refused the sign-in (check the SMTP settings)"
            : e.code === "EINTEGRITY"
              ? "the stored PDF no longer matches the approved file"
              : "the mail server could not be reached or refused it";
      return {
        ok: false,
        state: "failed",
        message: `Not sent: ${why}. Nothing was accepted by the mail server, so it is safe to try again. Reference ${rep.reference}.`,
        reference: rep.reference,
      };
    }
    return {
      ok: false,
      state: "not_confirmed",
      message: `The connection broke while the email was being handed over, so it may or may not have gone out. Check the Sent folder of the sending mailbox before doing anything else. It will not be sent again automatically. Reference ${rep.reference}.`,
      reference: rep.reference,
    };
  }
}
