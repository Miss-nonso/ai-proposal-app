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
