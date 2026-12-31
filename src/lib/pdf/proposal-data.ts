import "server-only";
import type { Block } from "@/lib/ai/schemas";
import { SECTION_TITLES, type SectionKey } from "@/lib/ai/schemas";
import { formatIsoDate, todayInTimeZone } from "@/lib/intake/dates";
import type { Intake, LineItem } from "@/lib/intake/types";
import { loadInputs, type UserClient } from "@/lib/ai/run";
import { toPrinted, type PrintedCaseStudy } from "@/lib/content/case-studies";
import { snapshotFromRows, type SettingsSnapshot } from "@/lib/settings/schema";
import { createServiceClient } from "@/lib/supabase/admin";
import type { ProposalDocData } from "@/pdf/proposal-document";
import { buildPricing, timelineText } from "./pricing";

/** Adds whole days to a YYYY-MM-DD date (calendar arithmetic in UTC, no clock involved). */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export type DocInputs = {
  reference: string;
  version?: number;
  issueDateIso: string;
  intake: Intake;
  lineItems: LineItem[];
  sections: { key: SectionKey; blocks: Block[] }[];
  /** Approved case studies, printed word for word after the prose sections. */
  caseStudies?: PrintedCaseStudy[];
  settings: SettingsSnapshot;
  owner: { name: string; title: string | null; email: string };
  logo: ProposalDocData["logo"];
  watermark: string | null;
};

/** Pure: turns saved data and a settings snapshot into what the PDF prints. */
export function buildDocData(x: DocInputs): ProposalDocData {
  const { settings, intake } = x;
  const p = settings.profile;
  const signatory =
    p.signatory_mode === "named"
      ? { name: p.signatory_name, title: p.signatory_title, email: "" }
      : { name: x.owner.name, title: x.owner.title ?? "", email: "" };
  signatory.email = p.reply_to_mode === "fixed" ? p.reply_to_email : x.owner.email;
  return {
    reference: x.reference,
    version: x.version,
    issueDate: formatIsoDate(x.issueDateIso),
    validUntil: intake.validity_days ? formatIsoDate(addDays(x.issueDateIso, intake.validity_days)) : null,
    watermark: x.watermark,
    company: { name: p.company_name, legalName: p.legal_name, address: p.address, website: p.website, phone: p.phone, colour: p.brand_colour },
    logo: x.logo,
    client: { company: intake.company_name.trim(), contact: intake.contact_name.trim() },
    signatory,
    sections: x.sections.map((sec) => ({ key: sec.key, title: SECTION_TITLES[sec.key], blocks: sec.blocks })),
    caseStudies: x.caseStudies ?? [],
    timeline: timelineText(intake, formatIsoDate),
    pricing: buildPricing(intake, x.lineItems, settings.terms),
    terms: {
      revisionRounds: settings.terms.revision_rounds,
      exclusions: settings.terms.exclusions,
      responsibilities: settings.terms.client_responsibilities,
      standardTerms: settings.terms.standard_terms,
      contractNote: settings.terms.contract_note,
    },
  };
}

/**
 * Loads a proposal's current working state for the draft preview, through
 * the user's row-level security. Returns null if they can't see it.
 */
export async function loadPreviewData(supabase: UserClient, proposalId: string): Promise<ProposalDocData | null> {
  const { data: proposal, error: pErr } = await supabase.from("proposals").select("id, reference, owner_id").eq("id", proposalId).maybeSingle();
  if (pErr) throw pErr;
  if (!proposal) return null;

  const [inputs, settingsRes, draftRes] = await Promise.all([
    loadInputs(supabase, proposalId),
    supabase.from("app_settings").select("key, value"),
    supabase
      .from("drafts")
      .select("id, draft_sections (key, position, blocks)")
      .eq("proposal_id", proposalId)
      .order("number", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (settingsRes.error) throw settingsRes.error;
  if (draftRes.error) throw draftRes.error;
  if (!inputs) return null;
  const settings = snapshotFromRows(settingsRes.data ?? []);

  const service = createServiceClient();
  const [ownerRes, logo] = await Promise.all([
    service.from("profiles").select("full_name, job_title, email").eq("id", proposal.owner_id).single(),
    settings.profile.logo_path ? service.storage.from("branding").download(settings.profile.logo_path) : Promise.resolve(null),
  ]);
  if (ownerRes.error) throw ownerRes.error;
  if (logo?.error) throw logo.error;

  const sections = [...((draftRes.data?.draft_sections ?? []) as { key: SectionKey; position: number; blocks: Block[] }[])].sort((a, b) => a.position - b.position);
  return buildDocData({
    reference: proposal.reference,
    issueDateIso: todayInTimeZone(settings.timeZone),
    intake: inputs.intake,
    lineItems: inputs.lineItems,
    sections,
    caseStudies: inputs.caseStudies.map(toPrinted),
    settings,
    owner: { name: ownerRes.data.full_name, title: ownerRes.data.job_title, email: ownerRes.data.email },
    logo: logo?.data
      ? { data: Buffer.from(await logo.data.arrayBuffer()), format: settings.profile.logo_path!.endsWith(".png") ? "png" : "jpg" }
      : null,
    watermark: "DRAFT — not approved",
  });
}
