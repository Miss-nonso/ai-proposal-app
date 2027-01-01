"use server";

import { z } from "zod";
import type { AiActionResult } from "@/lib/ai/run";
import { SECTION_KEYS } from "@/lib/ai/schemas";
import { chooseSectionVersion, confirmSectionCurrent, regenerateSection, saveSectionEdit } from "@/lib/draft/section-run";
import { lookupSession } from "@/lib/auth";
import { reportError } from "@/lib/errors";

const SIGNED_OUT: AiActionResult = { ok: false, message: "You are signed out. Sign in again, then retry." };

const base = {
  proposalId: z.uuid(),
  draftId: z.uuid(),
  key: z.enum(SECTION_KEYS),
  expectedRevision: z.number().int().min(0),
};

async function session(area: string) {
  try {
    return await lookupSession();
  } catch (err) {
    await reportError(err, { area });
    return undefined;
  }
}

async function withSession<T extends z.ZodRawShape>(
  shape: T,
  input: unknown,
  area: string,
  run: (s: NonNullable<Awaited<ReturnType<typeof lookupSession>>>, data: z.infer<z.ZodObject<T>>) => Promise<AiActionResult>,
): Promise<AiActionResult> {
  const parsed = z.object(shape).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await session(area);
  if (s === undefined) return { ok: false, message: "The service is unavailable. Try again shortly." };
  if (!s) return SIGNED_OUT;
  return run(s, parsed.data);
}

/** Saves a section written or changed by hand; the code checks run again. */
export async function saveSection(input: unknown): Promise<AiActionResult> {
  return withSession({ ...base, text: z.string().max(25_000) }, input, "draft.section_edit.auth", (s, d) =>
    saveSectionEdit(s.supabase, s.userId, d),
  );
}

/** Regenerates one section; the others are sent as read-only context. */
export async function regenerateOneSection(input: unknown): Promise<AiActionResult> {
  return withSession(
    { ...base, intakeRevision: z.number().int().min(1), instruction: z.string().max(300).default("") },
    input,
    "ai.section.auth",
    (s, d) => regenerateSection(s.supabase, s.userId, d),
  );
}

/** Chooses between hand-edited text and a waiting AI version. */
export async function chooseVersion(input: unknown): Promise<AiActionResult> {
  return withSession({ ...base, choice: z.enum(["new", "keep"]) }, input, "draft.section_choice.auth", (s, d) =>
    chooseSectionVersion(s.supabase, s.userId, d),
  );
}

/** Confirms a section is still right after the intake changed. */
export async function confirmSection(input: unknown): Promise<AiActionResult> {
  return withSession(base, input, "draft.section_confirm.auth", (s, d) => confirmSectionCurrent(s.supabase, s.userId, d));
}
