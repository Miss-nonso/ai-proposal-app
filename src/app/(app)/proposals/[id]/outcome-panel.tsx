import type { UserClient } from "@/lib/ai/run";
import { hasRole, type CurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { addDays, followUpDue, isOutcome, LOST_REASONS, outcomeText, SENT_STATUSES } from "@/lib/proposals/outcome";
import { createServiceClient } from "@/lib/supabase/admin";
import { FollowUpForm, OutcomeForm, ReassignForm } from "./outcome-forms";

type ClientAnswerRow = {
  decision: "accepted" | "declined";
  signer_name: string;
  reason: string | null;
  note: string;
  responded_at: string;
  proposal_versions: { number: number } | null;
};

type Row = {
  status: string;
  owner_id: string;
  outcome: string | null;
  outcome_reason: string | null;
  outcome_note: string;
  outcome_at: string | null;
  outcome_by: string | null;
  follow_up_on: string | null;
  follow_up_reminded_on: string | null;
};

/**
 * Outcome, follow-up and (for managers) reassignment. Every change goes through a
 * database function that checks role and state again and logs it.
 */
export async function OutcomePanel({
  supabase,
  user,
  proposalId,
  timeZone,
  today,
}: {
  supabase: UserClient;
  user: CurrentUser;
  proposalId: string;
  timeZone: string;
  today: string;
}) {
  const { data, error } = await supabase
    .from("proposals")
    .select("status, owner_id, outcome, outcome_reason, outcome_note, outcome_at, outcome_by, follow_up_on, follow_up_reminded_on")
    .eq("id", proposalId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const p = data as Row;

  const isManager = hasRole(user, "manager");
  const isOwner = p.owner_id === user.id && hasRole(user, "salesperson");
  const sent = (SENT_STATUSES as readonly string[]).includes(p.status);
  const canAct = sent && (isOwner || isManager);
  const outcome = isOutcome(p.outcome) ? p.outcome : null;

  // Names (profiles are private under RLS; only the few needed here are read).
  const service = createServiceClient();
  const [byRes, peopleRes] = await Promise.all([
    p.outcome_by ? service.from("profiles").select("full_name").eq("id", p.outcome_by).maybeSingle() : Promise.resolve({ data: null, error: null }),
    isManager
      ? service.from("profiles").select("id, full_name").eq("is_active", true).contains("roles", ["salesperson"]).order("full_name")
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (byRes.error) throw byRes.error;
  if (peopleRes.error) throw peopleRes.error;
  // The client's Accept / Decline on the link (DECISIONS 47). Read under RLS. It informs; it never sets the outcome.
  // If it can't be read, the rest of the panel still works and the error is reported.
  const answersRes = await supabase
    .from("client_responses")
    .select("decision, signer_name, reason, note, responded_at, proposal_versions(number)")
    .eq("proposal_id", proposalId)
    .order("responded_at", { ascending: false });
  if (answersRes.error) await reportError(answersRes.error, { area: "outcome.client_answers" });
  const answers = (answersRes.data ?? []) as unknown as ClientAnswerRow[];

  const people = ((peopleRes.data ?? []) as Array<{ id: string; full_name: string }>)
    .filter((x) => x.id !== p.owner_id)
    .map((x) => ({ id: x.id, name: x.full_name }));

  if (!sent && !outcome && !isManager) return null;

  const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", dateStyle: "medium" });
  const fmtTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const due = followUpDue({ status: p.status, outcome, followUpOn: p.follow_up_on }, today);
  const showFollowUp = sent && outcome !== "won" && outcome !== "lost";

  return (
    <section aria-labelledby="outcome-h" className="rounded-xl border border-zinc-200 bg-white p-5">
      <h2 id="outcome-h" className="text-base font-semibold text-zinc-900">
        Outcome and follow-up
      </h2>

      {answers.length ? (
        <ul className="mt-3 space-y-2" aria-label="The client's answers on the proposal link">
          {answers.map((a) => (
            <li
              key={a.responded_at}
              className={`rounded-md px-3 py-2 text-sm ${a.decision === "accepted" ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}
            >
              <span className="font-medium">
                {a.decision === "accepted"
                  ? `The client accepted version ${a.proposal_versions?.number ?? "?"} on the link`
                  : `The client declined version ${a.proposal_versions?.number ?? "?"} on the link`}
              </span>{" "}
              · {fmtTime(a.responded_at)}
              {a.decision === "accepted" ? (
                <> · name given: “{a.signer_name}”</>
              ) : (
                <>
                  {" "}
                  · reason: {LOST_REASONS.find((x) => x.value === a.reason)?.label.replace(/ \(say in the note\)$/, "") ?? a.reason}
                  {a.note ? ` – ${a.note}` : ""}
                </>
              )}
              {!outcome ? <span className="block text-xs">Confirm with the client, then record the result below.</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {sent || outcome ? (
        <div className="mt-3 grid gap-6 md:grid-cols-2">
          <div className="space-y-3">
            <div className="text-sm text-zinc-700">
              {outcome ? (
                <>
                  <span className="font-medium text-zinc-900">{outcomeText(outcome, p.outcome_reason)}</span>
                  {p.outcome_at ? (
                    <span className="text-zinc-500">
                      {" "}
                      · {byRes.data?.full_name ?? "someone"}, {fmtTime(p.outcome_at)}
                    </span>
                  ) : null}
                  {p.outcome_note ? <p className="mt-1 whitespace-pre-wrap text-zinc-600">{p.outcome_note}</p> : null}
                </>
              ) : (
                <span className="text-zinc-500">No outcome recorded yet.</span>
              )}
            </div>
            {canAct ? (
              <OutcomeForm proposalId={proposalId} current={{ outcome, reason: p.outcome_reason, note: p.outcome_note }} />
            ) : !sent ? (
              <p className="text-xs text-zinc-500">The outcome can be changed again once the proposal is sent.</p>
            ) : null}
          </div>

          {showFollowUp ? (
            <div className="space-y-3">
              <p className={`text-sm ${due ? "font-medium text-amber-900" : "text-zinc-700"}`}>
                {p.follow_up_on
                  ? `${due ? "Follow-up due" : "Follow up on"} ${fmtDate(p.follow_up_on)}${p.follow_up_reminded_on === p.follow_up_on ? " (reminder sent)" : ""}.`
                  : "No follow-up date."}
              </p>
              {canAct ? <FollowUpForm proposalId={proposalId} current={p.follow_up_on} today={today} max={addDays(today, 365)} /> : null}
              <p className="text-xs text-zinc-500">
                The owner is reminded at 09:00 on the date; managers are alerted if nothing changes within 3 days.
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 text-sm text-zinc-500">An outcome and follow-up date can be recorded once the proposal is sent.</p>
      )}

      {isManager ? (
        <div className="mt-6 border-t border-zinc-100 pt-4">
          <h3 className="text-sm font-medium text-zinc-900">Reassign</h3>
          <p className="mb-2 text-xs text-zinc-500">
            Moves this proposal to another active salesperson. Versions already submitted keep their signature and reply-to address.
          </p>
          {p.status === "sending" || p.status === "delivery_not_confirmed" ? (
            <p className="text-sm text-amber-900">A send is in progress or unconfirmed. Resolve it before reassigning.</p>
          ) : (
            <ReassignForm proposalId={proposalId} people={people} />
          )}
        </div>
      ) : null}
    </section>
  );
}

/** Warns when the open version was prepared by someone other than the current owner (DECISIONS row 32). */
export async function PreparedByOtherNotice({ supabase, proposalId, ownerId }: { supabase: UserClient; proposalId: string; ownerId: string }) {
  const { data, error } = await supabase
    .from("proposal_versions")
    .select("number, state, created_by, reply_to")
    .eq("proposal_id", proposalId)
    .in("state", ["in_review", "approved"])
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.created_by === ownerId) return null;
  const { data: prep, error: pErr } = await createServiceClient().from("profiles").select("full_name").eq("id", data.created_by).maybeSingle();
  if (pErr) throw pErr;
  const name = prep?.full_name ?? "the previous owner";
  return (
    <div role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      Version {data.number} ({data.state === "in_review" ? "in review" : "approved"}) was prepared by {name}. Its email is signed by {name}, sent with{" "}
      {name}’s name, and replies go to {data.reply_to}. To change that, the new owner reopens it and submits a new version.
    </div>
  );
}
