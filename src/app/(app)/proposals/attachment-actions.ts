"use server";

import { z } from "zod";
import { lookupCurrentUser } from "@/lib/auth";
import { extractAttachment } from "@/lib/attachments/extract";
import {
  MAX_FILE_BYTES,
  MAX_PASTED_CHARS,
  describeRejectedType,
  findSensitiveTerms,
  mimeForFileName,
} from "@/lib/attachments/rules";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";

const BUCKET = "proposal-files";

type Fail = { ok: false; message: string; reference?: string };

async function fail(err: unknown, area: string, userId: string | null, path: string, safe?: string): Promise<Fail> {
  const reported = await reportError(err, { area, userId, path });
  return { ok: false, message: safe ?? reported.message, reference: reported.reference };
}

function dbMessage(error: { code?: string; message: string }): string | null {
  // Messages raised by our own checks (permission, limits) are safe to show.
  if (error.code === "42501" || error.code === "P0001") return error.message;
  return null;
}

const requestSchema = z.object({
  proposalId: z.uuid(),
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().min(0),
  purpose: z.enum(["supporting", "old_proposal"]),
});

/**
 * Step 1 of an upload: checks the type, size and permission, records a
 * pending attachment, and returns a short-lived signed URL so the browser
 * uploads straight to private storage.
 */
export async function requestUpload(input: unknown): Promise<
  { ok: true; attachmentId: string; path: string; token: string; contentType: string } | Fail
> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "This upload couldn’t be started. Refresh the page and try again." };
  const { proposalId, fileName, sizeBytes, purpose } = parsed.data;

  const mime = mimeForFileName(fileName);
  if (!mime) return { ok: false, message: describeRejectedType(fileName) };
  if (sizeBytes === 0) return { ok: false, message: "The file is empty. Check you picked the right file." };
  if (sizeBytes > MAX_FILE_BYTES) return { ok: false, message: "Files must be 10 MB or smaller. Upload a smaller copy, or only the pages that matter." };

  const current = await lookupCurrentUser();
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again and retry." };

  const { data: attachmentId, error } = await current.supabase.rpc("register_attachment", {
    p_proposal_id: proposalId,
    p_file_name: fileName,
    p_mime_type: mime,
    p_size_bytes: sizeBytes,
    p_purpose: purpose,
  });
  if (error || !attachmentId) {
    const safe = error ? dbMessage(error) : null;
    if (safe) return { ok: false, message: safe };
    return fail(error, "attachment.register", current.user.id, `/proposals/${proposalId}`);
  }

  const path = `${proposalId}/${attachmentId}`;
  const service = createServiceClient();
  const { data: signed, error: signError } = await service.storage.from(BUCKET).createSignedUploadUrl(path);
  if (signError || !signed) {
    await service.from("attachments").update({ status: "not_read", status_reason: "the upload could not be started" }).eq("id", attachmentId);
    return fail(signError, "attachment.signed_url", current.user.id, `/proposals/${proposalId}`, "The upload could not be started. Try again.");
  }
  return { ok: true, attachmentId, path: signed.path, token: signed.token, contentType: mime };
}

/**
 * Step 2: after the browser has uploaded, the server downloads the file from
 * private storage, checks its real type and extracts the text.
 */
export async function finalizeUpload(attachmentId: string): Promise<{ ok: true; status: string } | Fail> {
  if (!z.uuid().safeParse(attachmentId).success) return { ok: false, message: "This file couldn’t be found. Refresh the page and try again." };
  const current = await lookupCurrentUser();
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again and retry." };

  // Visible only if the user can view the proposal (row-level security).
  const { data: att, error: attErr } = await current.supabase
    .from("attachments")
    .select("id, proposal_id, file_name, storage_path, status")
    .eq("id", attachmentId)
    .maybeSingle();
  if (attErr) return fail(attErr, "attachment.finalize.lookup", current.user.id, "/proposals");
  if (!att || !att.storage_path) return { ok: false, message: "This file couldn’t be found. Refresh the page and try again." };

  const { data: canEdit } = await current.supabase.rpc("can_edit_proposal", { p_proposal_id: att.proposal_id });
  if (canEdit !== true) return { ok: false, message: "You can’t change this proposal. Only its owner or a manager can, and only while it is a draft." };
  if (att.status !== "pending") return { ok: true, status: att.status };

  const service = createServiceClient();
  const { data: blob, error: dlErr } = await service.storage.from(BUCKET).download(att.storage_path);
  if (dlErr || !blob) {
    await service
      .from("attachments")
      .update({ status: "not_read", status_reason: "the upload did not complete; remove it and upload again" })
      .eq("id", attachmentId);
    return { ok: true, status: "not_read" };
  }

  let result;
  try {
    result = await extractAttachment(att.file_name, new Uint8Array(await blob.arrayBuffer()));
  } catch (err) {
    await service.from("attachments").update({ status: "not_read", status_reason: "the file could not be processed" }).eq("id", attachmentId);
    return fail(err, "attachment.extract", current.user.id, `/proposals/${att.proposal_id}`, "The file could not be processed. It is marked as not read.");
  }

  const { error: updErr } = await service
    .from("attachments")
    .update({
      status: result.status,
      status_reason: result.reason,
      mime_type: result.mimeType,
      size_bytes: blob.size,
      page_count: result.pageCount,
      extracted_text: result.text,
      sha256: result.sha256,
      sensitive_terms: result.sensitiveTerms,
    })
    .eq("id", attachmentId);
  if (updErr) return fail(updErr, "attachment.finalize.save", current.user.id, `/proposals/${att.proposal_id}`);

  await current.supabase.rpc("log_attachment_added", { p_attachment_id: attachmentId });

  return { ok: true, status: result.status };
}

const pastedSchema = z.object({
  proposalId: z.uuid(),
  title: z.string().trim().min(1, "Give the pasted text a short title.").max(120),
  text: z.string().max(MAX_PASTED_CHARS, `Pasted text can be at most ${MAX_PASTED_CHARS.toLocaleString("en-US")} characters.`),
});

export async function addPastedText(input: unknown): Promise<{ ok: true } | Fail> {
  const parsed = pastedSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const { proposalId, title, text } = parsed.data;
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (!clean) return { ok: false, message: "The pasted text is empty. Paste some text first." };

  const current = await lookupCurrentUser();
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again and retry." };

  const { data: attachmentId, error } = await current.supabase.rpc("register_attachment", {
    p_proposal_id: proposalId,
    p_file_name: title,
    p_mime_type: "text/plain",
    p_size_bytes: Buffer.byteLength(clean, "utf8"),
    p_purpose: "pasted",
  });
  if (error || !attachmentId) {
    const safe = error ? dbMessage(error) : null;
    if (safe) return { ok: false, message: safe };
    return fail(error, "attachment.paste", current.user.id, `/proposals/${proposalId}`);
  }

  const { createHash } = await import("node:crypto");
  const service = createServiceClient();
  const { error: updErr } = await service
    .from("attachments")
    .update({
      status: "read",
      extracted_text: clean,
      sha256: createHash("sha256").update(clean).digest("hex"),
      sensitive_terms: findSensitiveTerms(clean),
    })
    .eq("id", attachmentId);
  if (updErr) return fail(updErr, "attachment.paste.save", current.user.id, `/proposals/${proposalId}`);

  await current.supabase.rpc("log_attachment_added", { p_attachment_id: attachmentId });
  return { ok: true };
}

const flagsSchema = z.object({
  attachmentId: z.uuid(),
  isInternal: z.boolean(),
  purpose: z.enum(["supporting", "old_proposal", "pasted"]),
});

export async function updateAttachmentFlags(input: unknown): Promise<{ ok: true } | Fail> {
  const parsed = flagsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const current = await lookupCurrentUser();
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again and retry." };
  const { error } = await current.supabase.rpc("update_attachment_flags", {
    p_attachment_id: parsed.data.attachmentId,
    p_is_internal: parsed.data.isInternal,
    p_purpose: parsed.data.purpose,
  });
  if (error) {
    const safe = dbMessage(error);
    if (safe) return { ok: false, message: safe };
    return fail(error, "attachment.flags", current.user.id, "/proposals");
  }
  return { ok: true };
}

export async function deleteAttachment(attachmentId: string): Promise<{ ok: true } | Fail> {
  if (!z.uuid().safeParse(attachmentId).success) return { ok: false, message: "This file couldn’t be found. Refresh the page and try again." };
  const current = await lookupCurrentUser();
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again and retry." };
  const { data: storagePath, error } = await current.supabase.rpc("delete_attachment", { p_attachment_id: attachmentId });
  if (error) {
    const safe = dbMessage(error);
    if (safe) return { ok: false, message: safe };
    return fail(error, "attachment.delete", current.user.id, "/proposals");
  }
  if (storagePath) {
    // The record is already marked removed; a failed file clean-up is logged, not shown.
    const { error: rmErr } = await createServiceClient().storage.from(BUCKET).remove([storagePath as string]);
    if (rmErr) await reportError(rmErr, { area: "attachment.storage_remove", userId: current.user.id, path: "/proposals" });
  }
  return { ok: true };
}
