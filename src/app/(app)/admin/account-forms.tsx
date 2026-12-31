"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useStoredDraft } from "@/lib/client/stored-draft";
import { RestoredNote } from "@/components/restored-note";
import { inviteUser, resendInvite, sendResetLink, type AccountActionResult } from "./account-actions";

const field = "mt-1 block w-full rounded-md border border-zinc-300 px-2.5 py-1.5 text-sm";
const btn = "rounded-md border border-zinc-300 px-2.5 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50";
type Msg = { ok: boolean; text: string } | null;

function useRun() {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const inFlight = useRef(false);
  async function run(fn: () => Promise<AccountActionResult>, onOk?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ ok: r.ok, text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      if (r.ok && onOk) onOk();
      startTransition(() => router.refresh());
    } catch {
      setMsg({ ok: false, text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, msg, run };
}

function Message({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-800" : "text-red-700"}`}>
      {msg.text}
    </p>
  );
}

export function InviteForm() {
  const blank = { email: "", fullName: "", jobTitle: "", roles: ["salesperson"] };
  const { value: form, set: setForm, clear: clearForm, restored } = useStoredDraft<typeof blank>("invite", blank);
  const { email, fullName, jobTitle, roles } = form;
  const setEmail = (v: string) => setForm((f) => ({ ...f, email: v }));
  const setFullName = (v: string) => setForm((f) => ({ ...f, fullName: v }));
  const setJobTitle = (v: string) => setForm((f) => ({ ...f, jobTitle: v }));
  const setRoles = (fn: (cur: string[]) => string[]) => setForm((f) => ({ ...f, roles: fn(f.roles) }));
  const { busy, msg, run } = useRun();
  const ask = useConfirm();
  const toggle = (r: string) => setRoles((cur) => (cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r]));
  return (
    <form
      className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await ask({
          title: `Invite ${email.trim()}?`,
          body: "They’ll get an email with a temporary password that works for 3 days, and must choose their own password when they first sign in.",
          confirmLabel: "Send invite",
        });
        if (!ok) return;
        void run(
          () => inviteUser({ email, fullName, jobTitle, roles }),
          () => clearForm(blank),
        );
      }}
    >
      <h3 className="text-sm font-medium text-zinc-900">Invite someone</h3>
      {restored ? <RestoredNote what="invite details" onDiscard={() => clearForm(blank)} /> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-xs font-medium text-zinc-600">
          Work email
          <input type="email" required maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
        </label>
        <label className="block text-xs font-medium text-zinc-600">
          Full name (signs their proposals)
          <input required maxLength={200} value={fullName} onChange={(e) => setFullName(e.target.value)} className={field} />
        </label>
        <label className="block text-xs font-medium text-zinc-600">
          Job title (optional)
          <input maxLength={200} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} className={field} />
        </label>
      </div>
      <fieldset className="flex flex-wrap gap-4 text-sm text-zinc-800">
        <legend className="mb-1 text-xs font-medium text-zinc-600">Roles</legend>
        {["salesperson", "manager", "admin"].map((r) => (
          <label key={r} className="flex items-center gap-1.5">
            <input type="checkbox" checked={roles.includes(r)} onChange={() => toggle(r)} className="h-4 w-4" />
            {r}
          </label>
        ))}
      </fieldset>
      <button
        type="submit"
        disabled={busy || !email.trim() || !fullName.trim() || roles.length === 0}
        className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
      >
        {busy ? "Inviting…" : "Send invite"}
      </button>
      <p className="text-xs text-zinc-500">
        The email contains a temporary password (it stays in their mailbox and the Sent folder until it’s changed or expires). They must
        choose their own password at first sign-in. In test mode the address must be on the allow-list.
      </p>
      <Message msg={msg} />
    </form>
  );
}

export function AccountButtons({ userId, email, pending, active }: { userId: string; email: string; pending: boolean; active: boolean }) {
  const { busy, msg, run } = useRun();
  const ask = useConfirm();
  if (!active) return null;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        {pending ? (
          <button
            type="button"
            className={btn}
            disabled={busy}
            onClick={async () => {
              const ok = await ask({ title: `Send ${email} a new temporary password?`, body: "The one sent earlier stops working straight away.", confirmLabel: "Resend invite" });
              if (!ok) return;
              void run(() => resendInvite({ userId }));
            }}
          >
            Resend invite
          </button>
        ) : null}
        <button
          type="button"
          className={btn}
          disabled={busy}
          onClick={async () => {
            const ok = await ask({ title: `Email ${email} a password reset link?`, body: "The link works once, for 30 minutes. Their current password keeps working until they use it.", confirmLabel: "Send reset link" });
            if (!ok) return;
            void run(() => sendResetLink({ userId }));
          }}
        >
          Send reset link
        </button>
      </div>
      <Message msg={msg} />
    </div>
  );
}
