/**
 * Output shapes Claude must return (structured outputs), and the shapes the
 * app stores. Limits are enforced in code after parsing, by trimming, so a
 * slightly long answer is shortened rather than thrown away.
 */
import { z } from "zod";
import { SENT_FIELDS } from "./redact";

export const FINDING_KINDS = ["missing", "vague", "mismatch", "conflict", "question"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

const FIELD_KEYS: [string, ...string[]] = ["none", "pricing", "timeline", ...SENT_FIELDS.map(([k]) => k)];

export const analysisOutputSchema = z.object({
  summary: z.string().describe("Two or three sentences on how ready this intake is for writing a proposal."),
  findings: z
    .array(
      z.object({
        kind: z.enum(FINDING_KINDS),
        blocking: z
          .boolean()
          .describe("True only for missing information without which the proposal prose cannot be written honestly."),
        field: z.enum(FIELD_KEYS).describe("The intake field this is about, or none."),
        title: z.string().describe("Short heading, at most 12 words."),
        detail: z.string().describe("What is missing, vague or inconsistent, in at most 2 sentences."),
        question_for_client: z.string().describe("A question the salesperson could ask the client, or an empty string."),
        file_ref: z.string().describe("The file ref (F1, F2…) this is about, or an empty string."),
        quote: z.string().describe("For conflicts: the exact words from the file, copied verbatim. Otherwise empty."),
      }),
    )
    .describe("At most 15 findings, most important first."),
});
export type AnalysisOutput = z.infer<typeof analysisOutputSchema>;

export const SECTION_KEYS = [
  "introduction",
  "understanding",
  "approach",
  "scope",
  "deliverables",
  "implementation",
  "assumptions",
  "next_steps",
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_TITLES: Record<SectionKey, string> = {
  introduction: "Introduction",
  understanding: "Understanding of your needs",
  approach: "Recommended approach",
  scope: "Project scope",
  deliverables: "Deliverables",
  implementation: "Implementation, testing and feedback",
  assumptions: "Assumptions and client responsibilities",
  next_steps: "Next steps",
};

export const REQUIRED_SECTIONS: SectionKey[] = SECTION_KEYS.filter((k) => k !== "implementation");

export const draftOutputSchema = z.object({
  sections: z.array(
    z.object({
      key: z.enum(SECTION_KEYS),
      blocks: z
        .array(
          z.object({
            type: z.enum(["paragraph", "bullets"]),
            text: z.string().describe("Paragraph text (empty for bullets). Only **bold** markup is allowed."),
            items: z.array(z.string()).describe("Bullet items (empty for paragraphs)."),
          }),
        )
        .describe("At most 6 blocks."),
      claims: z
        .array(
          z.object({
            statement: z.string().describe("A factual statement made in this section about the client or the work."),
            source: z.string().describe("Where it comes from: an intake field id like intake.project_scope, a case study id like C1, or a file ref like F1."),
            quote: z.string().describe("The exact supporting words copied verbatim from that source (at most 25 words)."),
          }),
        )
        .describe("Every factual claim about the client or the work, each with its source."),
    }),
  ),
  notes_for_salesperson: z
    .array(z.string())
    .describe("Short notes: what you could not write because information is missing, or placeholders you left."),
});
export type DraftOutput = z.infer<typeof draftOutputSchema>;

/** One regenerated section. */
export const sectionOutputSchema = z.object({
  blocks: draftOutputSchema.shape.sections.element.shape.blocks,
  claims: draftOutputSchema.shape.sections.element.shape.claims,
  note_for_salesperson: z.string().describe("One short note for the salesperson, or an empty string."),
});
export type SectionOutput = z.infer<typeof sectionOutputSchema>;

/** Stored shapes. */
export type Block = { type: "paragraph"; text: string } | { type: "bullets"; items: string[] };

export type FlagKind =
  | "money"
  | "number"
  | "date"
  | "guarantee"
  | "name"
  | "other_client"
  | "old_proposal"
  | "unverified_source"
  | "source_label"
  | "markup";

export type Flag = { severity: "blocked" | "review"; kind: FlagKind; text: string; message: string };

export type SourceRef = { statement: string; source: string; sourceLabel: string; quote: string; verified: boolean };

export type StoredSection = {
  key: SectionKey;
  title: string;
  blocks: Block[];
  sources: SourceRef[];
  flags: Flag[];
  /** Fingerprints of the intake parts this text was based on (see lib/draft/basis). */
  basis?: Record<string, string>;
};

export type StoredFinding = {
  id: string;
  kind: FindingKind;
  blocking: boolean;
  field: string;
  title: string;
  detail: string;
  question_for_client: string;
  file_ref: string;
  file_name: string;
  quote: string;
  quote_verified: boolean | null;
  origin: "code" | "ai";
};
