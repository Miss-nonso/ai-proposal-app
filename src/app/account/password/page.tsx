import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { lookupCurrentUser } from "@/lib/auth";
import { ChangePasswordForm } from "./change-form";

export const metadata: Metadata = { title: "Change password · Proposals" };

/** Reachable while a password change is required (every other page sends the user here). */
async function Body() {
  const c = await lookupCurrentUser();
  if (c.status === "signed_out") redirect("/login?next=/account/password");
  if (c.status === "disabled") redirect("/auth/signout?reason=disabled");
  const required = c.status === "password_change_required";
  if (required && c.expired) {
    return (
      <div className="space-y-4">
        <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Your temporary password has expired. Ask your administrator to send a new one.
        </p>
        <form action="/auth/signout" method="post">
          <button type="submit" className="w-full rounded-md border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-50">
            Sign out
          </button>
        </form>
      </div>
    );
  }
  return (
    <>
      <p className="mb-6 text-sm text-zinc-600">
        {required
          ? `Welcome, ${c.user.fullName}. Choose your own password to finish setting up your account.`
          : `Signed in as ${c.user.email}. Changing your password signs you out on your other devices.`}
      </p>
      <ChangePasswordForm required={required} />
      {required ? (
        <form action="/auth/signout" method="post" className="mt-4 text-center">
          <button type="submit" className="text-sm text-zinc-600 underline">
            Sign out
          </button>
        </form>
      ) : null}
    </>
  );
}

export default function AccountPasswordPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-16">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900">Change password</h1>
        <div className="mt-4">
          <Suspense fallback={<div className="h-64" aria-hidden />}>
            <Body />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
