"use client";

import Link from "next/link";
import { useActionState } from "react";
import { buttonCls, inputCls } from "@/app/login/password-forms";
import { changePassword, type ChangeState } from "./actions";

export function ChangePasswordForm({ required }: { required: boolean }) {
  const [state, action, pending] = useActionState<ChangeState, FormData>(changePassword, {});
  if (state.done) {
    return (
      <div className="space-y-5">
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          Password changed. Your other sessions were signed out.
        </p>
        <Link href="/" prefetch={false} className={`${buttonCls} block text-center`}>
          Continue to the app
        </Link>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error ? (
        <div role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          <p>{state.error}</p>
          {state.reference ? <p className="mt-1 font-mono text-xs">Reference: {state.reference}</p> : null}
        </div>
      ) : null}
      <div>
        <label htmlFor="current" className="block text-sm font-medium text-zinc-800">
          {required ? "Temporary password (from the invite email)" : "Current password"}
        </label>
        <input id="current" name="current" type="password" autoComplete="current-password" required className={inputCls} />
      </div>
      <div>
        <label htmlFor="password" className="block text-sm font-medium text-zinc-800">
          New password
        </label>
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={12} className={inputCls} />
        <p className="mt-1 text-xs text-zinc-500">At least 12 characters, not containing your email name.</p>
      </div>
      <div>
        <label htmlFor="confirm" className="block text-sm font-medium text-zinc-800">
          Type it again
        </label>
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" required className={inputCls} />
      </div>
      <button type="submit" disabled={pending} className={buttonCls}>
        {pending ? "Saving…" : "Change password"}
      </button>
      {required ? null : (
        <p className="text-center text-sm">
          <Link href="/" className="text-zinc-700 underline">
            Back to the app
          </Link>
        </p>
      )}
    </form>
  );
}
