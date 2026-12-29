import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-24">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-zinc-900">Not found</h1>
        <p className="mt-2 text-sm text-zinc-600">
          This page doesn&apos;t exist, or you don&apos;t have access to it.
        </p>
        <Link href="/" className="mt-4 inline-block text-sm font-medium text-zinc-900 underline">
          Back to proposals
        </Link>
      </div>
    </main>
  );
}
