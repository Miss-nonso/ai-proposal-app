/** Browser event the intake form sends so other panels know the saved revision. */
export const INTAKE_STATE_EVENT = "proposal-intake-state";

export type IntakeStateDetail = {
  proposalId: string;
  /** The last revision saved on the server. */
  revision: number;
  /** True while there are edits not yet saved. */
  dirty: boolean;
  /** Saving is stopped (conflict, signed out or no access). */
  problem: boolean;
};

/** Browser event with fingerprints of the intake parts draft sections depend on (live, as typed). */
export const INTAKE_BASIS_EVENT = "proposal-intake-basis";

export type IntakeBasisDetail = { proposalId: string; basis: Record<string, string> };

/** Browser event with the intake's live issue counts (shown on the Details step). */
export const INTAKE_ISSUES_EVENT = "proposal-intake-issues";

export type IntakeIssuesDetail = { proposalId: string; blocking: number; confirm: number; warning: number };

/** Browser event asking the step layout to show the step that holds an element, so it can be scrolled to. */
export const REVEAL_EVENT = "proposal-reveal";

export type RevealDetail = { elementId: string };

// The intake form mounts (and reports) before the step bar starts listening,
// so the latest counts are also kept here for the bar to read on mount.
const latestIssues = new Map<string, IntakeIssuesDetail>();

export function publishIntakeIssues(detail: IntakeIssuesDetail) {
  latestIssues.set(detail.proposalId, detail);
  window.dispatchEvent(new CustomEvent(INTAKE_ISSUES_EVENT, { detail }));
}

export function readIntakeIssues(proposalId: string): IntakeIssuesDetail | null {
  return latestIssues.get(proposalId) ?? null;
}
