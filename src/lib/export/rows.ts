/**
 * Rows for the CSV exports. Pure: the routes load data through the user's
 * row-level security and pass it in; nothing here widens access.
 */
import { followUpDue, OUTCOME_LABELS } from "@/lib/proposals/outcome";
import { STATUS_LABELS, VERSION_STATE_LABELS } from "@/lib/proposals/status";
import { nextAction, type RegisterRow } from "@/lib/register/filter";
import type { Billing } from "@/lib/intake/types";
import { centsToDecimal, formatLocalDateTime, type Cell } from "./csv";

const BILLINGS: { key: Billing; label: string }[] = [
  { key: "one_off", label: "One-off" },
  { key: "monthly", label: "Monthly" },
  { key: "milestone", label: "Milestones" },
];

export const REGISTER_HEADER = [
  "Reference",
  "Client",
  "Owner",
  "Status",
  "Test",
  "Latest version",
  "Version state",
  "Submitted",
  "Currency",
  ...BILLINGS.flatMap((b) => [`${b.label} total`, `${b.label} total (max of range)`]),
  "Totals frozen in version",
  "Outcome",
  "Outcome reason",
  "Follow up on",
  "Follow-up due",
  "Next step",
  "Created",
  "Last updated",
];

/** One line per proposal. One-off, monthly and milestone totals stay in separate columns. */
export function registerCsvRows(rows: RegisterRow[], timeZone: string, today: string): Cell[][] {
  return rows.map((r) => {
    const money = BILLINGS.flatMap((b) => {
      const t = r.totals.find((x) => x.billing === b.key);
      return [t ? centsToDecimal(t.total_cents) : "", t ? centsToDecimal(t.total_max_cents) : ""];
    });
    return [
      r.reference,
      r.company,
      r.ownerName,
      STATUS_LABELS[r.status] ?? r.status,
      r.isTest ? "yes" : "no",
      r.version ? r.version.number : "",
      r.version ? (VERSION_STATE_LABELS[r.version.state] ?? r.version.state) : "",
      r.version ? formatLocalDateTime(r.version.submittedAt, timeZone) : "",
      "USD",
      ...money,
      r.totalsFrozen ? "yes" : "no",
      r.outcome ? OUTCOME_LABELS[r.outcome] : "",
      r.outcomeReason ?? "",
      r.followUpOn ?? "",
      followUpDue(r, today) ? "yes" : "no",
      nextAction(r.status, r.outcome).label,
      formatLocalDateTime(r.createdAt, timeZone),
      formatLocalDateTime(r.updatedAt, timeZone),
    ];
  });
}

export type EventRow = {
  id: number;
  occurred_at: string;
  event_type: string;
  summary: string;
  actor_id: string | null;
  proposal_id: string | null;
};

export const EVENTS_HEADER = ["Event ID", "Time (business time zone)", "Time (UTC)", "Type", "Who", "Proposal", "Summary"];

export function eventCsvRows(
  events: EventRow[],
  names: Map<string, string>,
  references: Map<string, string>,
  timeZone: string,
): Cell[][] {
  return events.map((e) => [
    e.id,
    formatLocalDateTime(e.occurred_at, timeZone),
    new Date(e.occurred_at).toISOString(),
    e.event_type,
    e.actor_id ? (names.get(e.actor_id) ?? "Unknown user") : "System",
    e.proposal_id ? (references.get(e.proposal_id) ?? "") : "",
    e.summary,
  ]);
}

export const EVENT_PERIODS = [7, 30, 90, 365] as const;
export const EVENT_EXPORT_LIMIT = 10_000;
