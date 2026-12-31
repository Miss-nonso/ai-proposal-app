import type { Metadata } from "next";
import { ForgotForm } from "../password-forms";

export const metadata: Metadata = { title: "Reset password · Proposals" };

export default function ForgotPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-16">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900">Reset your password</h1>
        <p className="mt-1 text-sm text-zinc-600">Enter your work email. We’ll send a link that works once, for 30 minutes.</p>
        <div className="mt-6">
          <ForgotForm />
        </div>
      </div>
    </main>
  );
}
