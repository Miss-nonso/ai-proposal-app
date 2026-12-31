"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useStoredDraft } from "@/lib/client/stored-draft";
import { readdressVersion, recordBounce, resolveDelivery, revokeLink } from "../../../send-actions";

const btn = "rounded-md border border-zinc-300 px-2.5 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50";
type Msg = { tone: "ok" | "error"; text: string } | null;
type R = { ok: boolean; message: string; reference?: string; stale?: boolean; versionId?: string };

function useAction() {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const inFlight = useRef(false);
  async function run(fn: () => Promise<R>, after?: (r: R) => void): Promise<R | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ tone: r.ok ? "ok" : "error", text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      if (r.ok && after) after(r);
      else if (r.ok || r.stale) startTransition(() => router.refresh());
      return r;
    } catch {
      setMsg({ tone: "error", text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, msg, run, router };
}

function Message({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p role={msg.tone === "error" ? "alert" : "status"} className={`text-xs ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
      {msg.text}
    </p>
  );
}

/** Mark an accepted email as bounced, from the bounce email in the sending mailbox. */
export function BounceForm({ deliveryId }: { deliveryId: string }) {
  const [open, setOpen] = useState(false);
  const { value: note, set: setNote, clear: clearNote, restored } = useStoredDraft(`bounce:${deliveryId}`, "");
  useEffect(() => {
    if (restored) queueMicrotask(() => setOpen(true));
  }, [restored]);
  const { busy, msg, run } = useAction();
  const ask = useConfirm();
  if (!open) {
    return (
      <div className="mt-2 space-y-1">
        <button type="button" className={btn} onClick={() => setOpen(true)}>
          Record a bounce…
        </button>
        <Message msg={msg} />
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-2 rounded-md bg-zinc-50 p-3">
      <label className="block text-xs text-zinc-700">
        What did the bounce email say? (e.g. “550 5.1.1 address does not exist”)
        <textarea
          className="mt-1 block w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm"
          rows={2}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
          disabled={busy || note.trim().length < 3}
          onClick={async () => {
            const ok = await ask({
              title: "Mark this email as bounced?",
              body: "The owner and admins will be alerted. This can’t be undone.",
              confirmLabel: "Mark as bounced",
              danger: true,
            });
            if (!ok) return;
            const r = await run(() => recordBounce({ deliveryId, note }));
            if (r?.ok) clearNote();
          }}
        >
          {busy ? "Saving…" : "Mark as bounced"}
        </button>
        <button
          type="button"
          className={btn}
          disabled={busy}
          onClick={() => {
            clearNote("");
            setOpen(false);
          }}
        >
          Cancel
        </button>
      </div>
      <Message msg={msg} />
    </div>
  );
}

/** A manager records what the Sent folder shows for an unconfirmed send. */
export function ResolveForm({ deliveryId, subject }: { deliveryId: string; subject: string }) {
  const { value: note, set: setNote, clear: clearNote } = useStoredDraft(`resolve:${deliveryId}`, "");
  const { busy, msg, run } = useAction();
  const ask = useConfirm();
  const go = async (wasSent: boolean) => {
    const ok = await ask(
      wasSent
        ? { title: "Mark as sent?", body: "Only do this if the email is in the sending mailbox’s Sent folder.", confirmLabel: "Mark as sent" }
        : {
            title: "Mark as not sent?",
            body: "Only do this if the email is NOT in the Sent folder. It can then be sent again, so a mistake here means the client gets it twice.",
            confirmLabel: "Mark as not sent",
            danger: true,
          },
    );
    if (!ok) return;
    const r = await run(() => resolveDelivery({ deliveryId, wasSent, note }));
    if (r?.ok) clearNote();
  };
  return (
    <div className="mt-2 space-y-2 rounded-md bg-amber-50 p-3">
      <p className="text-xs text-amber-950">
        Search the sending mailbox’s Sent folder for “{subject}”, then record what you found.
      </p>
      <label className="block text-xs text-zinc-700">
        What you found (required)
        <textarea
          className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm"
          rows={2}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={busy || note.trim().length < 3} onClick={() => go(true)}>
          It was sent
        </button>
        <button type="button" className={btn} disabled={busy || note.trim().length < 3} onClick={() => go(false)}>
          It was not sent
        </button>
      </div>
      <Message msg={msg} />
    </div>
  );
}

/** The owner enters a corrected address; a new version with the same PDF goes for approval. */
export function ReaddressForm({ versionId, proposalId, bounced }: { versionId: string; proposalId: string; bounced: string }) {
  const [open, setOpen] = useState(false);
  // The address is kept across a refresh; the confirmation is always retyped.
  const { value: email, set: setEmail, clear: clearEmail, restored } = useStoredDraft(`readdress:${versionId}`, "");
  useEffect(() => {
    if (restored) queueMicrotask(() => setOpen(true));
  }, [restored]);
  const [confirm, setConfirm] = useState("");
  const { busy, msg, run, router } = useAction();
  if (!open) {
    return (
      <div className="mt-2">
        <button type="button" className={btn} onClick={() => setOpen(true)}>
          Correct the address…
        </button>
      </div>
    );
  }
  const same = email.trim().toLowerCase() === confirm.trim().toLowerCase();
  return (
    <div className="mt-2 space-y-2 rounded-md bg-zinc-50 p-3">
      <p className="text-xs text-zinc-700">
        This creates a new version with the same approved PDF and email text, addressed to the corrected address. It needs a new approval before it
        can be sent. The bounced address was {bounced}.
      </p>
      <label className="block text-xs text-zinc-700">
        Corrected client email
        <input
          type="email"
          className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm"
          maxLength={320}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label className="block text-xs text-zinc-700">
        Type it again
        <input
          type="email"
          className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm"
          maxLength={320}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          onPaste={(e) => e.preventDefault()}
        />
      </label>
      {email && confirm && !same ? <p className="text-xs text-red-700">The two addresses don’t match.</p> : null}
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
          disabled={busy || !email.trim() || !same}
          onClick={() =>
            void run(
              () => readdressVersion({ versionId, email, confirm }),
              (r) => {
                clearEmail();
                router.push(`/proposals/${proposalId}/versions/${r.versionId}`);
              },
            )
          }
        >
          {busy ? "Creating…" : "Create version for approval"}
        </button>
        <button
          type="button"
          className={btn}
          disabled={busy}
          onClick={() => {
            clearEmail("");
            setOpen(false);
          }}
        >
          Cancel
        </button>
      </div>
      <Message msg={msg} />
    </div>
  );
}

/** Owner or manager: stop a private link working (logged; can't be undone). */
export function RevokeLinkButton({ linkId }: { linkId: string }) {
  const { busy, msg, run } = useAction();
  const ask = useConfirm();
  return (
    <div className="space-y-1">
      <button
        type="button"
        className={btn}
        disabled={busy}
        onClick={async () => {
          const ok = await ask({
            title: "Revoke this link?",
            body: "The client will see “no longer available”. This can’t be undone; a new link needs a new version.",
            confirmLabel: "Revoke link",
            danger: true,
          });
          if (!ok) return;
          void run(() => revokeLink({ linkId }));
        }}
      >
        {busy ? "Revoking…" : "Revoke link"}
      </button>
      <Message msg={msg} />
    </div>
  );
}
