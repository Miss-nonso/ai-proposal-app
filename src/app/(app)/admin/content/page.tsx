import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import type { CaseStudy } from "@/lib/content/case-studies";
import { buildHistory, type RevisionRow } from "@/lib/content/history";
import { missingRequiredSettings, snapshotFromRows } from "@/lib/settings/schema";
import { createServiceClient } from "@/lib/supabase/admin";
import { createUserClient } from "@/lib/supabase/server";
import { CompanyContentForm, RateCardContentForm, TermsContentForm } from "../settings/settings-forms";
import { CaseStudies } from "./case-studies";
import { History } from "./history";

export const metadata: Metadata = { title: "Content library · Proposals" };

const HISTORY_LIMIT = 2_000;

function Section({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-zinc-900">{title}</h2>
        <p className="text-sm text-zinc-600">{description}</p>
      </div>
      {children}
    </section>
  );
}

async function ContentLibrary() {
  await requireRole("admin");
  const supabase = await createUserClient();
  const [settingsRes, casesRes, revisionsRes] = await Promise.all([
    supabase.from("app_settings").select("key, value"),
    supabase
      .from("case_studies")
      .select("id, title, client_label, summary, body, cleared, archived_at, revision, updated_at")
      .order("updated_at", { ascending: false }),
    supabase
      .from("content_revisions")
      .select("id, content_type, content_key, value, changed_fields, is_baseline, changed_by, changed_at")
      .order("id", { ascending: false })
      .limit(HISTORY_LIMIT),
  ]);
  for (const r of [settingsRes, casesRes, revisionsRes]) if (r.error) throw r.error;
  const snapshot = snapshotFromRows(settingsRes.data ?? []);
  const timeZone = snapshot.timeZone;
  const cases = (casesRes.data ?? []) as CaseStudy[];
  const revisions = (revisionsRes.data ?? []) as RevisionRow[];

  // Names of the people in the history (profiles are private under RLS; this page is admin-only).
  const service = createServiceClient();
  const ids = [...new Set(revisions.map((r) => r.changed_by).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data, error } = await service.from("profiles").select("id, full_name").in("id", ids);
    if (error) throw error;
    for (const p of data ?? []) names.set(p.id as string, p.full_name as string);
  }
  const historyOf = (type: RevisionRow["content_type"], key: string) =>
    buildHistory(
      revisions.filter((r) => r.content_type === type && r.content_key === key),
      names,
    );

  // Short-lived link so the admin can see the current logo (the bucket is private).
  let logoUrl: string | null = null;
  if (snapshot.profile.logo_path) {
    const { data: signed } = await service.storage.from("branding").createSignedUrl(snapshot.profile.logo_path, 300);
    logoUrl = signed?.signedUrl ?? null;
  }
  const missing = missingRequiredSettings(snapshot);
  const histories = Object.fromEntries(cases.map((c) => [c.id, <History key={c.id} entries={historyOf("case_study", c.id)} timeZone={timeZone} />]));

  return (
    <div className="space-y-10">
      <div>
        <p className="text-sm text-zinc-500">
          <Link href="/admin" className="hover:underline">
            Admin
          </Link>{" "}
          / Content library
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">Content library</h1>
        <p className="mt-1 text-sm text-zinc-600">
          What every proposal prints: company details, terms, payment wording, the rate card and case studies. Every change is logged and
          kept in each item’s history (who, when, before and after; times in {timeZone}). Versions already submitted keep the content they
          were frozen with.
        </p>
        <nav className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Sections">
          <a href="#company" className="text-zinc-700 underline hover:text-zinc-900">
            Company profile
          </a>
          <a href="#terms" className="text-zinc-700 underline hover:text-zinc-900">
            Terms and payment wording
          </a>
          <a href="#rate-card" className="text-zinc-700 underline hover:text-zinc-900">
            Rate card
          </a>
          <a href="#case-studies" className="text-zinc-700 underline hover:text-zinc-900">
            Case studies
          </a>
        </nav>
      </div>
      {missing.length ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Still needed before proposals can be submitted: {missing.join(", ")}.
        </p>
      ) : null}

      <Section id="company" title="Company profile" description="Printed on the cover and in the footer of every proposal.">
        <CompanyContentForm profile={snapshot.profile} logoUrl={logoUrl} />
        <History entries={historyOf("setting", "business_profile")} timeZone={timeZone} />
      </Section>

      <Section id="terms" title="Terms and payment wording" description="Printed in the Terms section. Have the standard terms reviewed by someone qualified.">
        <TermsContentForm terms={snapshot.terms} />
        <History entries={historyOf("setting", "proposal_terms")} timeZone={timeZone} />
      </Section>

      <Section id="rate-card" title="Rate card" description="Minimum prices and the discount limit. Used only for warnings to the approver; never printed and never sent to the AI.">
        <RateCardContentForm rateCard={snapshot.rateCard} />
        <History entries={historyOf("setting", "rate_card")} timeZone={timeZone} />
      </Section>

      <Section
        id="case-studies"
        title="Case studies"
        description="Examples of past work a salesperson can add to a proposal (up to 3). The printed text appears word for word under “Relevant experience”; the AI sees only the title and summary."
      >
        <CaseStudies items={cases} histories={histories} />
      </Section>
    </div>
  );
}

export default function ContentPage() {
  return (
    <Suspense fallback={<div className="h-40" aria-hidden />}>
      <ContentLibrary />
    </Suspense>
  );
}
