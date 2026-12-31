/** The same rules as the database's link_status(), for showing a link to staff. */
export type LinkStatus = "not_available" | "replaced" | "revoked" | "expired" | "ok";

export function linkStatus(
  link: { revoked_at: string | null; revoke_reason: string | null; expires_at: string },
  acceptedDelivery: boolean,
  now: Date = new Date(),
): LinkStatus {
  if (!acceptedDelivery) return "not_available";
  if (link.revoked_at) return link.revoke_reason === "replaced" ? "replaced" : "revoked";
  if (now.getTime() >= Date.parse(link.expires_at)) return "expired";
  return "ok";
}

export const LINK_STATUS_LABELS: Record<LinkStatus, string> = {
  not_available: "Not active yet (works once the email is accepted by the mail server)",
  ok: "Working",
  expired: "Expired (shows no price; the client can ask for an updated proposal)",
  replaced: "Replaced (this version was reopened)",
  revoked: "Revoked",
};
