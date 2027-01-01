import "server-only";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";
import type { ClientAnswer } from "./response";
import { browserLabel, hashLinkToken } from "./token";

export type LinkView = {
  status: "ok" | "not_available" | "replaced" | "revoked" | "expired" | "not_found" | "busy" | "error";
  reference?: string;
  number?: number;
  client_company?: string;
  company?: string;
  contact_name?: string;
  contact_email?: string;
  can_request?: boolean;
  version_id?: string;
  pdf_path?: string;
  pdf_sha256?: string;
  pdf_bytes?: number;
  issue_date?: string;
  valid_until?: string;
  expires_at?: string;
  /** The client's answer on this link, if they gave one (shown instead of the Accept / Decline forms). */
  response?: { decision: "accepted" | "declined"; responded_at: string; responded_on: string } | null;
  errorReference?: string;
};

/** Looks a link up and logs the visit (time, what, outcome, browser type). Changes nothing else. */
export async function openLink(token: string, what: "page" | "pdf", userAgent: string | null): Promise<LinkView> {
  const hash = hashLinkToken(token);
  if (!hash) return { status: "not_found" };
  try {
    const { data, error } = await createServiceClient().rpc("open_link", { p_token_hash: hash, p_what: what, p_browser: browserLabel(userAgent) });
    if (error) throw error;
    return data as LinkView;
  } catch (err) {
    const rep = await reportError(err, { area: "link.open", details: { what } });
    return { status: "error", errorReference: rep.reference };
  }
}

export async function requestNewLink(token: string, userAgent: string | null): Promise<string> {
  const hash = hashLinkToken(token);
  if (!hash) return "not_found";
  try {
    const { data, error } = await createServiceClient().rpc("request_new_link", { p_token_hash: hash, p_browser: browserLabel(userAgent) });
    if (error) throw error;
    return String(data);
  } catch (err) {
    await reportError(err, { area: "link.request" });
    return "error";
  }
}

/**
 * Records the client's Accept / Decline. Returns recorded | already | invalid | busy | not_found | a link status
 * (the link stopped being active) | error. It alerts the salesperson; it never sets Won / Lost.
 */
export async function respondToLink(token: string, answer: ClientAnswer, userAgent: string | null): Promise<string> {
  const hash = hashLinkToken(token);
  if (!hash) return "not_found";
  try {
    const { data, error } = await createServiceClient().rpc("respond_to_link", {
      p_token_hash: hash,
      p_decision: answer.decision,
      p_name: answer.decision === "accepted" ? answer.name : "",
      p_reason: answer.decision === "declined" ? answer.reason : "",
      p_note: answer.decision === "declined" ? answer.note : "",
      p_browser: browserLabel(userAgent),
    });
    if (error) throw error;
    return String(data);
  } catch (err) {
    await reportError(err, { area: "link.respond", details: { decision: answer.decision } });
    return "error";
  }
}
