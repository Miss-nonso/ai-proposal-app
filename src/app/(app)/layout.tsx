import { Suspense } from "react";
import { AppHeader } from "./app-header";
import { FailureBanner } from "./failure-banner";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <Suspense fallback={<div className="h-14 border-b border-zinc-200 bg-white" aria-hidden />}>
        <AppHeader />
      </Suspense>
      <Suspense fallback={null}>
        <FailureBanner />
      </Suspense>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
