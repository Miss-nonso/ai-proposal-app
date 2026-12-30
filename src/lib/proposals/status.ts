/** Plain-language names for proposal statuses (the six user-facing labels plus closed states). */
export const STATUS_LABELS: Record<string, string> = {
  needs_information: "Needs information",
  draft: "Draft",
  awaiting_approval: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  sending: "Sending",
  accepted_by_provider: "Sent",
  delivered: "Sent",
  bounced: "Needs attention",
  delivery_not_confirmed: "Needs attention",
  expired: "Expired",
  superseded: "Superseded",
  archived: "Archived",
};

/** States of a submitted version. */
export const VERSION_STATE_LABELS: Record<string, string> = {
  in_review: "Waiting for approval",
  approved: "Approved",
  changes_requested: "Changes requested",
  withdrawn: "Withdrawn",
  superseded: "Replaced",
};
