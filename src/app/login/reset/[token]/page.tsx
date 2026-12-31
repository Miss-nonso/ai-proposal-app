import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { hashLinkToken } from "@/lib/links/token";
import { createServiceClient } from "@/lib/supabase/admin";
import { ResetForm } from "../../password-forms";

export const metadata: Metadata = { title: "Choose a new password · Proposals", referrer: "no-referrer" };

const NOTICES: Record<string, string> = {
  unknown: "This reset link isn’t valid.",
  used: "This reset link was already used.",
  replaced: "A newer reset link was sent; only the latest one works.",
  expired: "This reset link has expired (links work for 30 minutes).",
};

/** Opening the page only checks the link; it is used up when the form is submitted. */
async function ResetBody({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const hash = hashLinkToken(token);
  let status = "unknown";
  if (hash) {
    const { data, error } = await createServiceClient().rpc("password_reset_status", { p_token_hash: hash });
    if (error) throw error;
    status = String(data);
  }
  if (status !== "valid") {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {NOTICES[status] ?? NOTICES.unknown}
        </p>
        <Link href="/login/forgot" className="block text-center text-sm text-zinc-700 underline">
          Ask for a new link
        </Link>
      </div>
    );
  }
  return <ResetForm token={token} />;
}

export default function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-16">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900">Choose a new password</h1>
        <div className="mt-6">
          <Suspense fallback={<div className="h-48" aria-hidden />}>
            <ResetBody params={params} />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
