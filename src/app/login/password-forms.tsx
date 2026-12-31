"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestPasswordReset, resetPassword, type PasswordFormState } from "./password-actions";

export const inputCls =
  "mt-1 block w-full rounded-md border border-zinc-300 px-3 py-2 text-zinc-900 shadow-sm focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900";
export const buttonCls =
  "w-full rounded-md bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60";

export function FormMessage({ state }: { state: PasswordFormState }) {
  if (state.error) {
    return (
      <div role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
        <p>{state.error}</p>
        {state.reference ? <p className="mt-1 font-mono text-xs">Reference: {state.reference}</p> : null}
      </div>
    );
  }
  if (state.done) {
    return (
      <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
        {state.done}
      </p>
    );
  }
  return null;
}

export function ForgotForm() {
  const [state, action, pending] = useActionState<PasswordFormState, FormData>(requestPasswordReset, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      <FormMessage state={state} />
      {state.done ? null : (
        <>
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-zinc-800">
              Email
            </label>
            <input id="email" name="email" type="email" autoComplete="username" required maxLength={320} className={inputCls} />
          </div>
          <button type="submit" disabled={pending} className={buttonCls}>
            {pending ? "Sending…" : "Send reset link"}
          </button>
        </>
      )}
      <p className="text-center text-sm">
        <Link href="/login" className="text-zinc-700 underline">
          Back to sign in
        </Link>
      </p>
    </form>
  );
}

export function ResetForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<PasswordFormState, FormData>(resetPassword, {});
  if (state.done) {
    return (
      <div className="space-y-5">
        <FormMessage state={state} />
        <Link href="/login" className={`${buttonCls} block text-center`}>
          Sign in
        </Link>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-5" noValidate>
      <FormMessage state={state} />
      <input type="hidden" name="token" value={token} />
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
        {pending ? "Saving…" : "Set new password"}
      </button>
    </form>
  );
}
