/**
 * "May be out of date" tracking. When a section is written, edited or
 * confirmed, it stores a fingerprint of the intake parts it may rely on.
 * When one of those parts changes later, the section is marked for review.
 * Runs in the browser (live) and on the server (when saving).
 */
import type { Intake, LineItem } from "@/lib/intake/types";
import type { SectionKey, StoredSection } from "@/lib/ai/schemas";

export const BASIS_PARTS = ["scope", "services", "deliverables", "timeline", "pricing", "case_studies"] as const;
export type BasisPart = (typeof BASIS_PARTS)[number];
export type Basis = Partial<Record<BasisPart, string>>;

export const BASIS_LABELS: Record<BasisPart, string> = {
  scope: "project scope",
  services: "recommended services",
  deliverables: "deliverables",
  timeline: "timeline",
  pricing: "pricing type or priced items",
  case_studies: "chosen case studies",
};

/** FNV-1a 32-bit, hex. Not for security: only to notice that text changed. */
export function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const norm = (s: string | null | undefined) => String(s ?? "").replace(/\s+/g, " ").trim();

export function computeBasis(
  intake: Pick<
    Intake,
    | "project_scope"
    | "recommended_services"
    | "deliverables"
    | "timeline_mode"
    | "duration_value"
    | "duration_unit"
    | "start_date"
    | "end_date"
    | "start_condition"
    | "timeline_notes"
    | "pricing_type"
  >,
  lineItems: Pick<LineItem, "kind" | "description" | "billing" | "is_optional">[],
  caseStudyIds: readonly string[] = [],
): Required<Basis> {
  return {
    scope: fingerprint(norm(intake.project_scope)),
    services: fingerprint(norm(intake.recommended_services)),
    deliverables: fingerprint(norm(intake.deliverables)),
    timeline: fingerprint(
      [intake.timeline_mode, intake.duration_value, intake.duration_unit, intake.start_date, intake.end_date, norm(intake.start_condition), norm(intake.timeline_notes)].join("|"),
    ),
    pricing: fingerprint(
      [
        intake.pricing_type,
        ...lineItems.filter((l) => l.kind === "item").map((l) => `${norm(l.description)}:${l.billing}:${l.is_optional ? 1 : 0}`),
      ].join("|"),
    ),
    // Only sections that cite a case study (C1, C2…) depend on this.
    case_studies: fingerprint(caseStudyIds.join("|")),
  };
}

/** Parts each section relies on even when it cites nothing. */
const DEFAULT_DEPENDS: Record<SectionKey, BasisPart[]> = {
  introduction: [],
  understanding: [],
  approach: ["scope", "services"],
  scope: ["scope", "services"],
  deliverables: ["deliverables", "scope"],
  implementation: ["scope", "timeline", "deliverables"],
  assumptions: ["scope"],
  next_steps: [],
};

const SOURCE_PART: Record<string, BasisPart> = {
  "intake.project_scope": "scope",
  "intake.recommended_services": "services",
  "intake.deliverables": "deliverables",
  "intake.start_condition": "timeline",
  "intake.timeline_notes": "timeline",
  timeline: "timeline",
  pricing: "pricing",
};

export function sectionDependencies(section: Pick<StoredSection, "key" | "sources">): BasisPart[] {
  const parts = new Set<BasisPart>(DEFAULT_DEPENDS[section.key] ?? []);
  for (const s of section.sources ?? []) {
    const p = SOURCE_PART[s.source] ?? (/^C\d+$/.test(s.source) ? "case_studies" : undefined);
    if (p) parts.add(p);
  }
  return BASIS_PARTS.filter((p) => parts.has(p));
}

/**
 * Parts the section relied on that changed since it was written. A section
 * saved before tracking existed (empty basis) reports nothing here; the draft's
 * intake revision covers that case.
 */
export function changedParts(section: Pick<StoredSection, "key" | "sources"> & { basis?: Basis }, current: Basis): BasisPart[] {
  const basis = section.basis ?? {};
  if (!Object.keys(basis).length) return [];
  return sectionDependencies(section).filter((p) => basis[p] !== undefined && basis[p] !== current[p]);
}
