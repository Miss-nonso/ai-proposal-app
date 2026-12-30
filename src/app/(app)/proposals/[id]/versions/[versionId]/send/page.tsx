import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { formatIsoDate, todayInTimeZone } from "@/lib/intake/dates";
import { snapshotFromRows } from "@/lib/settings/schema";
import { totalsText } from "@/lib/versions/content";
import { loadVersion } from "@/lib/versions/load";
import { SendForm } from "./send-form";

export const metadata: Metadata = { title: "Send proposal · Proposals" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[9rem_1fr] sm:gap-3">
      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500 sm:pt-0.5">{label}</dt>
      <dd className="break-words text-sm text-zinc-900">{children}</dd>
    </div>
  );
}

async function SendContent({ params }: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await params;
  const { user, supabase } = await requireUserWithClient();
  const v = await loadVersion(supabase, id, versionId);
  if (!v) notFound();

  const [settingsRes, testModeRes, proposalRes, deliveryRes] = await Promise.all([
    supabase.from("app_settings").select("key, value"),
    supabase.rpc("test_mode_enabled"),
    supabase.from("proposals").select("is_test").eq("id", v.proposalId).single(),
    supabase.from("deliveries").select("state").eq("version_id", v.id).maybeSingle(),
  ]);
  if (settingsRes.error) throw settingsRes.error;
  if (testModeRes.error) throw testModeRes.error;
  if (proposalRes.error) throw proposalRes.error;
  if (deliveryRes.error) throw deliveryRes.error;
  const tz = snapshotFromRows(settingsRes.data ?? []).timeZone;
  const testLimited = Boolean(testModeRes.data) || Boolean(proposalRes.data.is_test);
  const subject = `${testLimited ? "[TEST] " : ""}${v.emailSubject}`;
  const backHref = `/proposals/${v.proposalId}/versions/${v.id}`;

  const mayAct = (v.ownerId === user.id && hasRole(user, "salesperson")) || hasRole(user, "manager");
  const expired = v.validUntil < todayInTimeZone(tz);
  const existing = deliveryRes.data?.state as string | undefined;
  const blocker = !mayAct
    ? "Only the salesperson who owns this proposal or a manager can send it."
    : v.state !== "approved"
      ? `This version is ${v.state.replace(/_/g, " ")}. Only an approved version can be sent.`
      : !v.isLatest
        ? "A newer version exists. Send the latest approved version."
        : expired
          ? `The price validity ended on ${formatIsoDate(v.validUntil)}. Reopen and resubmit with new dates.`
          : existing && existing !== "failed"
            ? "This version has already been sent (or a send is in progress or unconfirmed). See the version page."
            : v.proposalStatus !== "approved"
              ? `The proposal is ${v.proposalStatus.replace(/_/g, " ")}, so it can’t be sent now.`
              : null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-sm text-zinc-500">
          <Link href="/" className="hover:underline">
            Register
          </Link>{" "}
          /{" "}
          <Link href={`/proposals/${v.proposalId}`} className="hover:underline">
            {v.reference}
          </Link>{" "}
          /{" "}
          <Link href={backHref} className="hover:underline">
            Version {v.number}
          </Link>{" "}
          / Send
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">Send to the client</h1>
        <p className="mt-1 text-sm text-zinc-600">This sends the approved email with the approved PDF attached, exactly as approved.</p>
      </div>

      {testLimited ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <span className="font-semibold">Test mode{proposalRes.data.is_test ? " (test proposal)" : ""}:</span> the email can only go to an
          address on the allow-list in Admin → Settings, and its subject starts with “[TEST]”.
        </p>
      ) : null}

      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        <dl className="divide-y divide-zinc-100">
          <Row label="Recipient">
            {v.recipientName} &lt;{v.recipientEmail}&gt;
          </Row>
          <Row label="Reply-to">{v.replyTo}</Row>
          <Row label="Subject">{subject}</Row>
          <Row label="Amounts">
            <ul>
              {totalsText(v.totals).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </Row>
          <Row label="Valid until">{formatIsoDate(v.validUntil)}</Row>
          <Row label="Reference">
            {v.reference} · version {v.number}
          </Row>
          <Row label="Attached PDF">
            <a href={`/api/proposals/${v.proposalId}/versions/${v.id}/pdf`} target="_blank" rel="noopener" className="underline">
              {v.reference}-v{v.number}.pdf
            </a>
            <span className="mt-0.5 block break-all font-mono text-xs text-zinc-500">SHA-256 {v.pdfSha256}</span>
          </Row>
        </dl>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-zinc-700">Email text</summary>
          <div className="mt-2 whitespace-pre-wrap rounded-lg bg-zinc-50 p-4 text-sm leading-relaxed text-zinc-900">{v.emailBody}</div>
        </details>
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        {blocker ? (
          <div className="space-y-3">
            <p className="text-sm text-red-700">{blocker}</p>
            <Link href={backHref} className="inline-block rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50">
              Back to the version
            </Link>
          </div>
        ) : (
          <SendForm versionId={v.id} pdfSha256={v.pdfSha256} backHref={backHref} />
        )}
      </section>
    </div>
  );
}

export default function SendPage({ params }: PageProps<"/proposals/[id]/versions/[versionId]/send">) {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading" />}>
      <SendContent params={params} />
    </Suspense>
  );
}
