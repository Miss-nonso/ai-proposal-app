import "server-only";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";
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
