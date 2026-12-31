/**
 * The proposal page is split into steps. This file decides which step opens
 * first, where the proposal is on the status track, and what the one
 * "what happens next" line says. Pure functions, so they can be unit-tested.
 */

export const STEP_KEYS = ["files", "details", "draft", "review", "outcome", "activity"] as const;
export type StepKey = (typeof STEP_KEYS)[number];

export function isStepKey(v: unknown): v is StepKey {
  return typeof v === "string" && (STEP_KEYS as readonly string[]).includes(v);
}

const EDITABLE = ["draft", "needs_information", "changes_requested"];
const IN_APPROVAL = ["awaiting_approval", "approved", "sending", "expired"];
const SENT = ["accepted_by_provider", "delivered", "bounced", "delivery_not_confirmed"];

export type StepContext = {
  status: string;
  hasDraft: boolean;
  hasAttachments: boolean;
  hasCompany: boolean;
  isOwner: boolean;
  /** Managers approve versions and can record outcomes on any proposal. */
  isManager?: boolean;
};

/** The step that opens when no step is named in the address. */
export function defaultStep(c: StepContext): StepKey {
  if (c.status === "bounced" || c.status === "delivery_not_confirmed") return "review";
  if (SENT.includes(c.status)) return "outcome";
  if (IN_APPROVAL.includes(c.status) || c.status === "changes_requested") return "review";
  if (c.status === "archived" || c.status === "superseded") return "activity";
  if (c.hasDraft) return "draft";
  if (!c.hasCompany && !c.hasAttachments) return "files";
  return "details";
}

/** Position on the four-stage track: 0 draft, 1 in review, 2 approved, 3 sent. -1 when closed. */
export function trackStage(status: string): number {
  if (EDITABLE.includes(status)) return 0;
  if (status === "awaiting_approval") return 1;
  if (IN_APPROVAL.includes(status)) return 2;
  if (SENT.includes(status)) return 3;
  return -1;
}

export type NextAction = { tone: "info" | "attention" | "done"; text: string; step: StepKey; label: string } | null;

/** One sentence on what to do now, and the step that does it. */
export function nextAction(c: StepContext): NextAction {
  const own = c.isOwner;
  const manager = !!c.isManager;
  switch (c.status) {
    case "needs_information":
      return { tone: "attention", text: own ? "Some required details are missing. Fill them in, then check the details again on the Draft step." : "Some required details are missing.", step: "details", label: "Go to details" };
    case "draft":
      return c.hasDraft
        ? { tone: "info", text: own ? "Read the draft, fix anything flagged, then submit it for approval." : "A draft exists but hasn’t been submitted yet.", step: "review", label: own ? "Review and submit" : "Open review" }
        : {
            tone: "info",
            text: own ? "When the details are in, write the draft." : "No draft has been written yet.",
            step: c.hasCompany || c.hasAttachments ? "draft" : "files",
            label: c.hasCompany || c.hasAttachments ? "Go to draft" : own ? "Add files" : "Open files",
          };
    case "changes_requested":
      return { tone: "attention", text: own ? "A manager asked for changes. Read their comment, edit, then submit again." : "A manager asked for changes.", step: "review", label: "See the comment" };
    case "awaiting_approval":
      return {
        tone: "info",
        text: own
          ? "Waiting for a manager to approve this version. Withdraw it if something needs changing."
          : manager
            ? "Waiting for approval. Open the version to approve it or ask for changes."
            : "Waiting for a manager to approve this version.",
        step: "review",
        label: "Open review",
      };
    case "approved":
      return { tone: "done", text: own ? "Approved. Send it to the client from the approved version." : "Approved and ready to send.", step: "review", label: "Go to sending" };
    case "sending":
      return { tone: "info", text: "A send is in progress or unconfirmed. Check the version page before doing anything else.", step: "review", label: "Open review" };
    case "expired":
      return { tone: "attention", text: "The approved version expired before it was sent. Reopen it and submit new dates.", step: "review", label: "Open review" };
    case "bounced":
      return { tone: "attention", text: "The email bounced. Correct the address or reopen the proposal.", step: "review", label: "Fix delivery" };
    case "delivery_not_confirmed":
      return { tone: "attention", text: "The mail server didn’t confirm the send. Check the version page before trying again.", step: "review", label: "Check delivery" };
    case "accepted_by_provider":
    case "delivered":
      return {
        tone: "done",
        text: own ? "Sent. Record the outcome when you hear back." : manager ? "Sent to the client. The owner or a manager records the outcome." : "Sent to the client.",
        step: "outcome",
        label: own || manager ? "Record outcome" : "Open outcome",
      };
    default:
      return null;
  }
}
