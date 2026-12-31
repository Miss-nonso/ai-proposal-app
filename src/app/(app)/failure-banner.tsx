import { io } from "next/cache";
import { createUserClient } from "@/lib/supabase/server";
import { FAILURE_TARGET_LABELS, failureSwitchState } from "@/lib/failure-switch";
import { HideAfter } from "./failure-banner-timer";

/** Red banner for every signed-in user while the admin failure switch is on. */
export async function FailureBanner() {
  // Request-time only: the switch's expiry is compared with the clock, which must
  // never be captured in a prerendered shell.
  await io();
  const supabase = await createUserClient();
  const { data, error } = await supabase.from("app_settings").select("key, value").in("key", ["failure_switch", "business_timezone"]);
  if (error || !data) return null; // never block the page over the banner
  const row = (k: string) => data.find((r) => r.key === k)?.value;
  const state = failureSwitchState(row("failure_switch"));
  if (!state.active) return null;
  const tz = typeof row("business_timezone") === "string" ? (row("business_timezone") as string) : "Africa/Lagos";
  const until = new Date(state.expiresAt!).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  return (
    <HideAfter until={state.expiresAt!}>
      <div role="alert" className="border-b border-red-800 bg-red-700 px-4 py-2 text-center text-sm font-medium text-white">
      Failure switch is on (testing): {state.targets.map((t) => FAILURE_TARGET_LABELS[t] ?? t).join(", ")} will fail on purpose until {until}.
      </div>
    </HideAfter>
  );
}
