import "server-only";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";
import { purgeEnabled } from "./removal";

type Due = { id: string; reference: string; files: { bucket: string; path: string }[] };
export type PurgeSummary = { enabled: boolean; due: number; deleted: string[]; failed: { reference: string; reference_id: string }[] };

const BATCH = 100;

/**
 * Daily: permanently deletes proposals removed more than 30 days ago. Files go first (Storage API), then the rows
 * (purge_removed_proposal re-checks everything in the database). A failure leaves that proposal for the next day:
 * removing a file that is already gone is not an error, so a half-done run finishes next time.
 */
export async function purgeRemovedProposals(): Promise<PurgeSummary> {
  if (!purgeEnabled()) return { enabled: false, due: 0, deleted: [], failed: [] };
  const service = createServiceClient();
  const { data, error } = await service.rpc("purge_due_proposals");
  if (error) throw error;
  const due = (data ?? []) as Due[];
  const deleted: string[] = [];
  const failed: PurgeSummary["failed"] = [];

  for (const p of due) {
    try {
      const byBucket = new Map<string, string[]>();
      for (const f of p.files) byBucket.set(f.bucket, [...(byBucket.get(f.bucket) ?? []), f.path]);
      for (const [bucket, paths] of byBucket) {
        for (let i = 0; i < paths.length; i += BATCH) {
          const { error: rmErr } = await service.storage.from(bucket).remove(paths.slice(i, i + BATCH));
          if (rmErr) throw rmErr;
        }
      }
      const { error: purgeErr } = await service.rpc("purge_removed_proposal", { p_proposal_id: p.id });
      if (purgeErr) throw purgeErr;
      deleted.push(p.reference);
    } catch (err) {
      const rep = await reportError(err, { area: "cron.purge", details: { proposalId: p.id } });
      failed.push({ reference: p.reference, reference_id: rep.reference });
    }
  }
  return { enabled: true, due: due.length, deleted, failed };
}
