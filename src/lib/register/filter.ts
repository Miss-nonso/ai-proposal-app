/**
 * The proposal register: what each row shows and how the filters apply.
 * Pure functions over rows the user is already allowed to see (RLS decides
 * which rows load; nothing here widens access).
 */
import { isValidIsoDate, todayInTimeZone } from "@/lib/intake/dates";
import { parseMoney } from "@/lib/intake/parse";
import { followUpDue, isOutcome, SENT_STATUSES, type Outcome } from "@/lib/proposals/outcome";
import type { VersionTotal } from "@/lib/versions/content";

export type RegisterRow = {
  id: string;
  reference: string;
  company: string;
  status: string;
  isTest: boolean;
  ownerId: string;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
  /** Latest submitted version, if any. */
  version: { number: number; state: string; submittedAt: string } | null;
  /** Totals per billing type (never added together). Frozen totals when a version is open. */
  totals: VersionTotal[];
  totalsFrozen: boolean;
  /** Sales outcome (kept apart from the delivery status). */
  outcome: Outcome | null;
  outcomeReason: string | null;
  /** Next follow-up date (YYYY-MM-DD, business time zone). */
  followUpOn: string | null;
  /** First time the mail server accepted a send of this proposal (ISO), if ever. */
  firstSentAt: string | null;
};

export type NextAction = { key: NextActionKey; label: string; who: "salesperson" | "manager" | "none" };
export type NextActionKey = "answer_questions" | "finish_and_submit" | "decide" | "revise" | "send" | "fix_delivery" | "follow_up" | "resubmit" | "none";

export const NEXT_ACTION_LABELS: Record<NextActionKey, string> = {
  answer_questions: "Decide the open intake questions",
  finish_and_submit: "Finish and submit for approval",
  decide: "Manager to approve or return",
  revise: "Make the requested changes",
  send: "Send to the client",
  fix_delivery: "Check the delivery problem",
  follow_up: "Follow up with the client",
  resubmit: "Resubmit with a new validity date",
  none: "Nothing to do",
};

/** The next step is decided by code from the status (and, once sent, the outcome). */
export function nextAction(status: string, outcome: string | null = null): NextAction {
  const make = (key: NextActionKey, who: NextAction["who"]): NextAction => ({ key, label: NEXT_ACTION_LABELS[key], who });
  switch (status) {
    case "needs_information":
      return make("answer_questions", "salesperson");
    case "draft":
      return make("finish_and_submit", "salesperson");
    case "awaiting_approval":
      return make("decide", "manager");
    case "changes_requested":
      return make("revise", "salesperson");
    case "approved":
    case "sending":
      return make("send", "salesperson");
    case "bounced":
    case "delivery_not_confirmed":
      return make("fix_delivery", "salesperson");
    case "accepted_by_provider":
    case "delivered":
      return outcome === "won" || outcome === "lost" ? make("none", "none") : make("follow_up", "salesperson");
    case "expired":
      return make("resubmit", "salesperson");
    default:
      return make("none", "none");
  }
}

export const STATUS_FILTERS = [
  "needs_information",
  "draft",
  "awaiting_approval",
  "changes_requested",
  "approved",
  "sent",
  "needs_attention",
  "expired",
  "archived",
] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

/** A status filter can cover several internal states (the six user labels). */
const STATUS_GROUPS: Record<StatusFilter, string[]> = {
  needs_information: ["needs_information"],
  draft: ["draft"],
  awaiting_approval: ["awaiting_approval"],
  changes_requested: ["changes_requested"],
  approved: ["approved", "sending"],
  sent: ["accepted_by_provider", "delivered"],
  needs_attention: ["bounced", "delivery_not_confirmed"],
  expired: ["expired"],
  archived: ["archived"],
};

export type RegisterFilters = {
  q: string;
  status: StatusFilter | "";
  owner: string;
  billing: "one_off" | "monthly";
  minCents: number | null;
  maxCents: number | null;
  version: "" | "none" | "one" | "several";
  olderThanDays: number | null;
  action: NextActionKey | "";
  hideTests: boolean;
  sort: "updated" | "oldest" | "amount";
  /** Sales outcome: won, lost, no_response, or "open" (sent with no outcome yet). */
  outcome: Outcome | "open" | "";
  /** Only proposals whose follow-up date is today or past. */
  followUpDue: boolean;
  /** "Created" or "first sent" between two dates (YYYY-MM-DD, business time zone, both included). */
  dateField: "created" | "sent";
  from: string | null;
  to: string | null;
};

export type ParsedFilters = { filters: RegisterFilters; problems: string[] };

const one = (v: string | string[] | undefined): string => (typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? "") : "");

/** Reads filters from the URL. Unknown values are ignored; bad amounts are reported, not guessed. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): ParsedFilters {
  const problems: string[] = [];
  const status = one(sp.status);
  const version = one(sp.version);
  const action = one(sp.action);
  const sort = one(sp.sort);
  const billing = one(sp.billing);
  const age = Number.parseInt(one(sp.older), 10);

  const money = (raw: string, label: string): number | null => {
    if (!raw.trim()) return null;
    const r = parseMoney(raw);
    if (!r.ok || r.value === null) {
      problems.push(`${label} isn’t a valid amount, so it was ignored.`);
      return null;
    }
    return r.value;
  };

  const owner = one(sp.owner);
  const outcome = one(sp.outcome);
  const day = (raw: string, label: string): string | null => {
    const v = raw.trim();
    if (!v) return null;
    if (!isValidIsoDate(v)) {
      problems.push(`${label} isn’t a valid date, so it was ignored.`);
      return null;
    }
    return v;
  };
  let from = day(one(sp.from), "The “from” date");
  let to = day(one(sp.to), "The “to” date");
  if (from && to && from > to) {
    problems.push("The “from” date is after the “to” date, so the dates were ignored.");
    from = null;
    to = null;
  }
  return {
    filters: {
      q: one(sp.q).trim().slice(0, 100),
      status: (STATUS_FILTERS as readonly string[]).includes(status) ? (status as StatusFilter) : "",
      owner: /^[0-9a-f-]{36}$/i.test(owner) ? owner : "",
      billing: billing === "monthly" ? "monthly" : "one_off",
      minCents: money(one(sp.min), "Minimum amount"),
      maxCents: money(one(sp.max), "Maximum amount"),
      version: version === "none" || version === "one" || version === "several" ? version : "",
      olderThanDays: [7, 14, 30, 90].includes(age) ? age : null,
      action: action in NEXT_ACTION_LABELS ? (action as NextActionKey) : "",
      hideTests: one(sp.tests) === "hide",
      sort: sort === "oldest" || sort === "amount" ? sort : "updated",
      outcome: outcome === "open" || isOutcome(outcome) ? outcome : "",
      followUpDue: one(sp.due) === "1",
      dateField: one(sp.datefield) === "sent" ? "sent" : "created",
      from,
      to,
    },
    problems,
  };
}

/** The amount used for filtering and sorting: the chosen billing type only (low end of a range). */
export function amountFor(row: Pick<RegisterRow, "totals">, billing: RegisterFilters["billing"]): number | null {
  return row.totals.find((t) => t.billing === billing)?.total_cents ?? null;
}

/** Whole days between an ISO timestamp's date and today (both as YYYY-MM-DD). */
export function ageInDays(iso: string, today: string): number {
  return Math.max(0, Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)) / 86_400_000));
}

/** Business-time-zone calendar date (YYYY-MM-DD) of an ISO timestamp. */
export function dayIn(iso: string, timeZone: string): string {
  return todayInTimeZone(timeZone, new Date(iso));
}

export function applyFilters(rows: RegisterRow[], f: RegisterFilters, today: string, timeZone = "UTC"): RegisterRow[] {
  const q = f.q.toLowerCase();
  const out = rows.filter((r) => {
    if (f.status) {
      if (!STATUS_GROUPS[f.status].includes(r.status)) return false;
    } else if (r.status === "archived") {
      return false; // archived only when asked for
    }
    if (q && !r.reference.toLowerCase().includes(q) && !r.company.toLowerCase().includes(q)) return false;
    if (f.owner && r.ownerId !== f.owner) return false;
    if (f.hideTests && r.isTest) return false;
    if (f.minCents !== null || f.maxCents !== null) {
      const a = amountFor(r, f.billing);
      if (a === null) return false;
      if (f.minCents !== null && a < f.minCents) return false;
      if (f.maxCents !== null && a > f.maxCents) return false;
    }
    if (f.version === "none" && r.version) return false;
    if (f.version === "one" && r.version?.number !== 1) return false;
    if (f.version === "several" && !(r.version && r.version.number >= 2)) return false;
    if (f.olderThanDays !== null && ageInDays(r.createdAt, today) < f.olderThanDays) return false;
    if (f.action && nextAction(r.status, r.outcome).key !== f.action) return false;
    if (f.outcome === "open" && !((SENT_STATUSES as readonly string[]).includes(r.status) && r.outcome === null)) return false;
    if (f.outcome && f.outcome !== "open" && r.outcome !== f.outcome) return false;
    if (f.followUpDue && !followUpDue(r, today)) return false;
    if (f.from || f.to) {
      const iso = f.dateField === "sent" ? r.firstSentAt : r.createdAt;
      if (!iso) return false; // "sent between" leaves out proposals never sent
      const d = dayIn(iso, timeZone);
      if (f.from && d < f.from) return false;
      if (f.to && d > f.to) return false;
    }
    return true;
  });

  const byUpdated = (a: RegisterRow, b: RegisterRow) => b.updatedAt.localeCompare(a.updatedAt);
  if (f.sort === "oldest") out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  else if (f.sort === "amount") out.sort((a, b) => (amountFor(b, f.billing) ?? -1) - (amountFor(a, f.billing) ?? -1) || byUpdated(a, b));
  else out.sort(byUpdated);
  return out;
}

export function hasActiveFilters(f: RegisterFilters): boolean {
  return !!(f.q || f.status || f.owner || f.minCents !== null || f.maxCents !== null || f.version || f.olderThanDays !== null || f.action || f.hideTests || f.outcome || f.followUpDue || f.from || f.to);
}
