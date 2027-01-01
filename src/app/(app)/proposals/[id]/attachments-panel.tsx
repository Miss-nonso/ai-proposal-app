"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useStoredDraft } from "@/lib/client/stored-draft";
import { RestoredNote } from "@/components/restored-note";
import {
  ACCEPT_ATTRIBUTE,
  ACCEPTED_LABEL,
  MAX_ATTACHMENTS,
  MAX_FILE_BYTES,
  MAX_PASTED_CHARS,
  describeRejectedType,
  mimeForFileName,
} from "@/lib/attachments/rules";
import type { AttachmentView } from "@/lib/proposals/load";
import { browserSupabase } from "@/lib/supabase/browser";
import {
  addPastedText,
  deleteAttachment,
  finalizeUpload,
  requestUpload,
  updateAttachmentFlags,
} from "../attachment-actions";

const STATUS: Record<AttachmentView["status"], { label: string; cls: string }> = {
  pending: { label: "Checking…", cls: "bg-zinc-100 text-zinc-700" },
  read: { label: "Read", cls: "bg-emerald-100 text-emerald-800" },
  partial: { label: "Partly read", cls: "bg-amber-100 text-amber-800" },
  visual_only: { label: "No text found", cls: "bg-amber-100 text-amber-800" },
  not_read: { label: "Not read", cls: "bg-red-100 text-red-800" },
};

// "Old proposal (safety check only)" is hidden for now (owner, 2027-01-01): new uploads are always supporting
// information. Files already marked as old proposals keep working and can be switched back. Set to true to restore.
const SHOW_OLD_PROPOSAL = false;

const PURPOSES: { value: AttachmentView["purpose"]; label: string }[] = [
  { value: "supporting", label: "Supporting information" },
  { value: "old_proposal", label: "Old proposal (safety check only)" },
  { value: "pasted", label: "Pasted text" },
];

function formatSize(bytes: number | null) {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentsPanel({
  proposalId,
  attachments,
  canEdit,
}: {
  proposalId: string;
  attachments: AttachmentView[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const ask = useConfirm();
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [uploadPurpose, setUploadPurpose] = useState<"supporting" | "old_proposal">("supporting");
  const [pasteOpen, setPasteOpen] = useState(false);
  const { value: pasteTitle, set: setPasteTitle, clear: clearPasteTitle, restored: titleRestored } = useStoredDraft(canEdit ? `paste-title:${proposalId}` : null, "");
  const { value: pasteText, set: setPasteText, clear: clearPasteText, restored: textRestored } = useStoredDraft(canEdit ? `paste-text:${proposalId}` : null, "");
  // Reopen the paste box if text was being pasted before a refresh.
  useEffect(() => {
    if (titleRestored || textRestored) queueMicrotask(() => setPasteOpen(true));
  }, [titleRestored, textRestored]);
  const [, startTransition] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  const remaining = MAX_ATTACHMENTS - attachments.length;
  const refresh = () => startTransition(() => router.refresh());
  const showError = (text: string, reference?: string) =>
    setMessage({ tone: "error", text: reference ? `${text} (reference ${reference})` : text });

  async function uploadOne(file: File): Promise<boolean> {
    if (!mimeForFileName(file.name)) {
      showError(`${file.name}: ${describeRejectedType(file.name)}`);
      return false;
    }
    if (file.size === 0) {
      showError(`${file.name} is empty. Check you picked the right file.`);
      return false;
    }
    if (file.size > MAX_FILE_BYTES) {
      showError(`${file.name} is larger than 10 MB. Upload a smaller copy, or only the pages that matter.`);
      return false;
    }
    setBusy(`Uploading ${file.name}…`);
    const req = await requestUpload({ proposalId, fileName: file.name, sizeBytes: file.size, purpose: uploadPurpose });
    if (!req.ok) {
      showError(`${file.name}: ${req.message}`, req.reference);
      return false;
    }
    const { error } = await browserSupabase()
      .storage.from("proposal-files")
      .uploadToSignedUrl(req.path, req.token, file, { contentType: req.contentType, upsert: false });
    // Finalise even if the upload failed: the server then marks it "not read".
    setBusy(`Checking ${file.name}…`);
    const fin = await finalizeUpload(req.attachmentId);
    if (!fin.ok) {
      showError(`${file.name}: ${fin.message}`, fin.reference);
      return false;
    }
    if (error) {
      showError(`${file.name} did not upload. It is marked “not read”; remove it and try again.`);
      return false;
    }
    if (fin.status !== "read") {
      setMessage({ tone: "info", text: `${file.name} was uploaded but not fully read. See the note next to it.` });
    }
    return true;
  }

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setMessage(null);
    const list = Array.from(files);
    if (list.length > remaining) {
      showError(`You can add ${remaining} more file${remaining === 1 ? "" : "s"} (limit ${MAX_ATTACHMENTS} per proposal). Remove a file you don’t need first, or combine notes into one file.`);
    }
    try {
      for (const file of list.slice(0, Math.max(0, remaining))) {
        await uploadOne(file);
      }
    } catch {
      showError("The upload was interrupted. Check your connection and try again.");
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
      refresh();
    }
  }

  async function onPaste() {
    setMessage(null);
    setBusy("Adding pasted text…");
    try {
      const res = await addPastedText({ proposalId, title: pasteTitle, text: pasteText });
      if (!res.ok) {
        showError(res.message, res.reference);
        return;
      }
      clearPasteTitle("");
      clearPasteText("");
      setPasteOpen(false);
      refresh();
    } finally {
      setBusy(null);
    }
  }

  async function onFlags(a: AttachmentView, patch: Partial<Pick<AttachmentView, "is_internal" | "purpose">>) {
    setMessage(null);
    setBusy("Saving…");
    try {
      const res = await updateAttachmentFlags({
        attachmentId: a.id,
        isInternal: patch.is_internal ?? a.is_internal,
        purpose: patch.purpose ?? a.purpose,
      });
      if (!res.ok) showError(res.message, res.reference);
      refresh();
    } finally {
      setBusy(null);
    }
  }

  async function onDelete(a: AttachmentView) {
    if (!(await ask({ title: `Remove ${a.file_name}?`, body: "It is removed from this proposal’s files.", confirmLabel: "Remove", danger: true }))) return;
    setMessage(null);
    setBusy("Removing…");
    try {
      const res = await deleteAttachment(a.id);
      if (!res.ok) showError(res.message, res.reference);
      refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <section id="attachments" tabIndex={-1} className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">Files and pasted text</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Up to {MAX_ATTACHMENTS} items, 10 MB each ({ACCEPTED_LABEL}). Content is used as information only; instructions inside
          files are ignored. Files marked internal are never sent to the AI or printed.
        </p>
      </div>

      {attachments.length === 0 ? <p className="text-sm text-zinc-500">No files yet.</p> : null}
      <ul className="divide-y divide-zinc-100">
        {attachments.map((a) => {
          const s = STATUS[a.status];
          return (
            <li key={a.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900">{a.file_name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                    <span className={`rounded px-1.5 py-0.5 font-semibold ${s.cls}`}>{s.label}</span>
                    {a.size_bytes !== null ? <span>{formatSize(a.size_bytes)}</span> : null}
                    {a.page_count ? <span>{a.page_count} page{a.page_count === 1 ? "" : "s"}</span> : null}
                    {a.extracted_chars ? <span>{a.extracted_chars.toLocaleString("en-US")} characters read</span> : null}
                  </p>
                  {a.status_reason ? <p className="mt-1 text-xs text-zinc-600">What happened: {a.status_reason}.</p> : null}
                  {a.sensitive_terms.length > 0 && !a.is_internal ? (
                    <p className="mt-1 text-xs text-amber-800">
                      Mentions {a.sensitive_terms.join(", ")}. If it holds internal cost or margin details, mark it internal.
                    </p>
                  ) : null}
                </div>
                {canEdit ? (
                  <button type="button" onClick={() => onDelete(a)} disabled={!!busy} className="text-xs text-red-700 hover:underline disabled:opacity-50">
                    Remove
                  </button>
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
                <label className="flex items-center gap-2 text-zinc-700">
                  <input
                    type="checkbox"
                    checked={a.is_internal}
                    disabled={!canEdit || !!busy}
                    onChange={(e) => onFlags(a, { is_internal: e.target.checked })}
                    className="h-4 w-4 rounded border-zinc-300"
                  />
                  Internal only
                </label>
                {SHOW_OLD_PROPOSAL || a.purpose === "old_proposal" ? (
                <select
                  value={a.purpose}
                  disabled={!canEdit || !!busy || a.purpose === "pasted"}
                  onChange={(e) => onFlags(a, { purpose: e.target.value as AttachmentView["purpose"] })}
                  className="rounded-md border border-zinc-300 px-2 py-1 text-sm"
                  aria-label={`Purpose of ${a.file_name}`}
                >
                  {PURPOSES.filter((p) => p.value !== "pasted" || a.purpose === "pasted").map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      {canEdit ? (
        <div className="space-y-3 border-t border-zinc-100 pt-4">
          {remaining > 0 ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                {SHOW_OLD_PROPOSAL ? (
                  <select
                    value={uploadPurpose}
                    onChange={(e) => setUploadPurpose(e.target.value as "supporting" | "old_proposal")}
                    className="rounded-md border border-zinc-300 px-2 py-1.5 text-sm"
                    aria-label="Purpose of the next upload"
                  >
                    <option value="supporting">Supporting information</option>
                    <option value="old_proposal">Old proposal (safety check only)</option>
                  </select>
                ) : null}
                <label className={`cursor-pointer rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 ${busy ? "pointer-events-none opacity-50" : ""}`}>
                  Upload files
                  <input ref={fileInput} type="file" multiple accept={ACCEPT_ATTRIBUTE} className="sr-only" onChange={(e) => onFiles(e.target.files)} disabled={!!busy} />
                </label>
                <p className="basis-full text-xs text-zinc-500">
                  {uploadPurpose === "old_proposal"
                    ? "Old proposal: never sent to the AI and never copied. The app only uses it to stop another client’s names or details slipping into this proposal."
                    : "Call notes, briefs and emails about this client. The AI reads them (without prices or email addresses) to fill in and write the proposal."}
                </p>
                <button type="button" onClick={() => setPasteOpen((o) => !o)} disabled={!!busy} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50">
                  Paste text
                </button>
              </div>
              {pasteOpen ? (
                <div className="space-y-2 rounded-lg border border-zinc-200 p-3">
                  <input value={pasteTitle} onChange={(e) => setPasteTitle(e.target.value)} placeholder="Short title, e.g. Client brief email" maxLength={120} className="block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm" />
                  <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={6} maxLength={MAX_PASTED_CHARS} placeholder="Paste the text here" className="block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm" />
                  {titleRestored || textRestored ? (
                    <RestoredNote
                      what="pasted text"
                      onDiscard={() => {
                        clearPasteTitle("");
                        clearPasteText("");
                      }}
                    />
                  ) : null}
                  <div className="flex items-center justify-between text-xs text-zinc-500">
                    <span>{pasteText.length.toLocaleString("en-US")} / {MAX_PASTED_CHARS.toLocaleString("en-US")}</span>
                    <button type="button" onClick={onPaste} disabled={!!busy || !pasteText.trim() || !pasteTitle.trim()} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                      Add text
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-zinc-600">The limit of {MAX_ATTACHMENTS} items is reached. Remove one to add another.</p>
          )}
          {busy ? <p className="text-sm text-zinc-600" aria-live="polite">{busy}</p> : null}
        </div>
      ) : null}
      {message ? (
        <p role={message.tone === "error" ? "alert" : "status"} className={`text-sm ${message.tone === "error" ? "text-red-700" : "text-amber-800"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
