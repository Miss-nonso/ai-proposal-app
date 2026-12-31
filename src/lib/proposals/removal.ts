/** Days a removed proposal can be restored before it is deleted permanently (DECISIONS 42). */
export const REMOVAL_DAYS = 30;

export type RemovalRequest = {
  requestedAt: string;
  requestedById: string;
  requestedByName: string;
  reason: string;
};

/** Statuses in which removal is refused (a send is in progress or unconfirmed). */
export const REMOVAL_BLOCKED_STATUSES = ["sending", "delivery_not_confirmed"];

/** Permanent deletion runs only when the owner has switched it on (after the restore drill). */
export function purgeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PURGE_REMOVED_PROPOSALS === "on";
}
