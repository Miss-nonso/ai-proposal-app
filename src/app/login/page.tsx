import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · Proposals" };

const NOTICES: Record<string, string> = {
  disabled: "This account is disabled. Contact your administrator.",
  signed_out: "You have been signed out.",
};

async function LoginFormWithParams({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const { next, reason } = await searchParams;
  return <LoginForm next={next} notice={reason ? NOTICES[reason] : undefined} />;
}

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-16">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900">Sign in</h1>
        <p className="mt-1 text-sm text-zinc-600">Proposal preparation and approval</p>
        <div className="mt-6">
          <Suspense fallback={<div className="h-64" aria-hidden />}>
            <LoginFormWithParams searchParams={searchParams} />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
