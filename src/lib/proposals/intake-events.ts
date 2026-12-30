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
