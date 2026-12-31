import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";
import { formatIsoDate } from "@/lib/intake/dates";
import { openLink, type LinkView } from "@/lib/links/open";

export const metadata: Metadata = {
  title: "Proposal",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function Shell({ title, company, children }: { title: string; company?: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-10 sm:py-16">
      {company ? <p className="text-sm font-medium tracking-wide text-zinc-500">{company}</p> : null}
      <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">{title}</h1>
      <div className="mt-6 space-y-4 text-zinc-700">{children}</div>
    </main>
  );
}

function Contact({ v }: { v: LinkView }) {
  if (!v.contact_email) return null;
  return (
    <p className="text-sm">
      Questions? Contact {v.contact_name || "us"} at{" "}
      <a className="font-medium text-zinc-900 underline" href={`mailto:${v.contact_email}`}>
        {v.contact_email}
      </a>
      .
    </p>
  );
}

const REQUESTED: Record<string, string> = {
  requested: "Thank you. We’ve let the team know, and they’ll be in touch with an updated proposal.",
  already: "A new link has already been requested. The team will be in touch.",
};

async function LinkContent({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ requested?: string }> }) {
  const [{ token }, sp, h] = await Promise.all([params, searchParams, headers()]);
  const v = await openLink(token, "page", h.get("user-agent"));
  const label = v.reference ? `${v.reference}${v.client_company ? ` · ${v.client_company}` : ""}` : "";

  switch (v.status) {
    case "ok":
      return (
        <Shell title={`Proposal for ${v.client_company || "you"}`} company={v.company}>
          <p className="text-sm text-zinc-500">
            Reference {v.reference}, version {v.number} · issued {formatIsoDate(v.issue_date!)} · prices valid until {formatIsoDate(v.valid_until!)}
          </p>
          <p>
            <a
              href={`/p/${token}/pdf`}
              className="inline-block rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700"
            >
              Open the proposal (PDF)
            </a>
          </p>
          <p className="text-sm">This is the same document that was attached to our email. This link works until {formatIsoDate(v.valid_until!)}.</p>
          <Contact v={v} />
        </Shell>
      );
    case "expired":
      return (
        <Shell title="This link has expired" company={v.company}>
          <p>The prices in this proposal ({label}) were valid for a limited time, and that time has passed.</p>
          {sp.requested && REQUESTED[sp.requested] ? (
            <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              {REQUESTED[sp.requested]}
            </p>
          ) : v.can_request ? (
            <form method="post" action={`/p/${token}/request`}>
              <button type="submit" className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700">
                Request an updated proposal
              </button>
            </form>
          ) : (
            <p className="text-sm">An updated proposal has been requested. The team will be in touch.</p>
          )}
          <Contact v={v} />
        </Shell>
      );
    case "replaced":
      return (
        <Shell title="This proposal was replaced" company={v.company}>
          <p>We’ve replaced this proposal ({label}) with a newer version. Please use the latest proposal we sent you.</p>
          <Contact v={v} />
        </Shell>
      );
    case "revoked":
      return (
        <Shell title="This link is no longer available" company={v.company}>
          <p>This link to {label || "the proposal"} has been withdrawn.</p>
          <Contact v={v} />
        </Shell>
      );
    case "not_available":
      return (
        <Shell title="This proposal isn’t available yet" company={v.company}>
          <p>Please use the email we sent you, or contact us.</p>
          <Contact v={v} />
        </Shell>
      );
    case "busy":
      return (
        <Shell title="Please try again shortly">
          <p>Too many requests were made just now. Wait a few minutes and reload this page.</p>
        </Shell>
      );
    case "error":
      return (
        <Shell title="Something went wrong">
          <p>We couldn’t load this page. Please try again in a moment. (Reference {v.errorReference})</p>
        </Shell>
      );
    default:
      return (
        <Shell title="Link not found">
          <p>This link isn’t valid. Check that it was copied in full from the email.</p>
        </Shell>
      );
  }
}

export default function ProposalLinkPage(props: PageProps<"/p/[token]">) {
  return (
    <Suspense fallback={<main className="mx-auto h-40 w-full max-w-2xl" aria-hidden />}>
      <LinkContent params={props.params} searchParams={props.searchParams as Promise<{ requested?: string }>} />
    </Suspense>
  );
}
