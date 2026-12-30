import type { Metadata } from "next";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { createUserClient } from "@/lib/supabase/server";
import { failureSwitchState } from "@/lib/failure-switch";
import { FailureSwitchForm } from "./failure-switch-form";
import { UserAccessForm } from "./user-access-form";

export const metadata: Metadata = { title: "Admin · Proposals" };

function formatWhen(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(iso));
}

async function AdminContent() {
  const admin = await requireRole("admin");
  const supabase = await createUserClient();

  const [usersRes, errorsRes, eventsRes, tzRes, switchRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, full_name, roles, is_active, created_at")
      .order("created_at", { ascending: true }),
    supabase
      .from("errors")
      .select("reference, occurred_at, area, message, request_path")
      .order("occurred_at", { ascending: false })
      .limit(20),
    supabase
      .from("events")
      .select("id, occurred_at, event_type, summary, actor_id")
      .order("occurred_at", { ascending: false })
      .limit(20),
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
    supabase.from("app_settings").select("value").eq("key", "failure_switch").maybeSingle(),
  ]);

  const loadError = usersRes.error ?? errorsRes.error ?? eventsRes.error ?? tzRes.error ?? switchRes.error;
  if (loadError) throw loadError;

  const timeZone = typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos";
  const users = usersRes.data ?? [];
  const nameById = new Map(users.map((u) => [u.id, u.full_name]));
  const failureSwitch = failureSwitchState(switchRes.data?.value);

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Admin</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Times shown in {timeZone}. New accounts are added in the Supabase dashboard
          (Authentication → Users), then given roles here.
        </p>
        <p className="mt-2 text-sm">
          <a href="/admin/settings" className="font-medium text-zinc-900 underline">
            Settings
          </a>{" "}
          — company details, logo, terms, payment wording, rate card, approval rule, time zone and AI limits.
        </p>
      </div>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Users and roles</h2>
        <div className="mt-3 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white">
          {users.map((u) => (
            <div key={u.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium text-zinc-900">
                  {u.full_name}
                  {!u.is_active ? (
                    <span className="ml-2 rounded bg-zinc-200 px-1.5 py-0.5 text-xs text-zinc-700">disabled</span>
                  ) : null}
                </p>
                <p className="text-sm text-zinc-600">{u.email}</p>
              </div>
              <UserAccessForm
                userId={u.id}
                roles={u.roles as string[]}
                isActive={u.is_active}
                isSelf={u.id === admin.id}
              />
            </div>
          ))}
        </div>
      </section>

      <section id="failure-switch">
        <h2 className="text-lg font-semibold text-zinc-900">Failure switch</h2>
        <p className="mt-1 text-sm text-zinc-600">
          For testing only. Makes the chosen steps fail on purpose so the error messages, reference IDs and retries can be checked. It switches itself off
          after at most 15 minutes, every user sees a red banner while it is on, and each change is logged.
        </p>
        <div className="mt-3 rounded-xl border border-zinc-200 bg-white p-4">
          <FailureSwitchForm
            key={`${failureSwitch.targets.join(",")}:${failureSwitch.expiresAt ?? "off"}`}
            active={failureSwitch.active}
            targets={failureSwitch.targets}
            until={failureSwitch.expiresAt ? formatWhen(failureSwitch.expiresAt, timeZone) : null}
          />
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Recent errors</h2>
        {errorsRes.data && errorsRes.data.length > 0 ? (
          <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-zinc-50 text-zinc-600">
                <tr>
                  <th className="px-4 py-2 font-medium">Reference</th>
                  <th className="px-4 py-2 font-medium">When</th>
                  <th className="px-4 py-2 font-medium">Area</th>
                  <th className="px-4 py-2 font-medium">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {errorsRes.data.map((e) => (
                  <tr key={e.reference}>
                    <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{e.reference}</td>
                    <td className="whitespace-nowrap px-4 py-2">{formatWhen(e.occurred_at, timeZone)}</td>
                    <td className="px-4 py-2">{e.area}</td>
                    <td className="px-4 py-2 text-zinc-700">{e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-zinc-600">No errors recorded.</p>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Recent activity</h2>
        <ul className="mt-3 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white text-sm">
          {(eventsRes.data ?? []).map((ev) => (
            <li key={ev.id} className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2">
              <span className="whitespace-nowrap text-zinc-500">{formatWhen(ev.occurred_at, timeZone)}</span>
              <span className="text-zinc-900">{ev.summary}</span>
              <span className="text-zinc-500">{ev.actor_id ? nameById.get(ev.actor_id) ?? "Unknown user" : "System"}</span>
            </li>
          ))}
          {(eventsRes.data ?? []).length === 0 ? (
            <li className="px-4 py-2 text-zinc-600">No activity yet.</li>
          ) : null}
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Checks</h2>
        <p className="mt-2 text-sm text-zinc-600">
          <a className="underline" href="/api/admin/pdf-check">
            Download the PDF font check
          </a>{" "}
          — confirms dollar amounts, accented names and long text render correctly on this deployment.
        </p>
      </section>
    </div>
  );
}

export default function AdminPage() {
  return (
    <Suspense fallback={<div className="h-40" aria-hidden />}>
      <AdminContent />
    </Suspense>
  );
}
