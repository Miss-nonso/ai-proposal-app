import { describe, expect, it } from "vitest";
import { addDays, followUpDue, followUpProblem, outcomeProblem, outcomeText, reasonsFor } from "@/lib/proposals/outcome";

describe("outcomes", () => {
  it("needs a reason from the right list for Lost and No response", () => {
    expect(outcomeProblem({ outcome: "won", reason: "", note: "" })).toBeNull();
    expect(outcomeProblem({ outcome: "lost", reason: "", note: "" })).toBe("Choose why it was lost.");
    expect(outcomeProblem({ outcome: "lost", reason: "went_quiet", note: "" })).toBe("Choose why it was lost.");
    expect(outcomeProblem({ outcome: "no_response", reason: "price", note: "" })).toBe("Choose why there was no response.");
    expect(outcomeProblem({ outcome: "lost", reason: "price", note: "" })).toBeNull();
    expect(outcomeProblem({ outcome: "maybe", reason: "", note: "" })).toBe("Choose Won, Lost or No response.");
  });

  it("needs a note for 'other' and caps the note", () => {
    expect(outcomeProblem({ outcome: "lost", reason: "other", note: " " })).toBe("Say what the other reason was in the note.");
    expect(outcomeProblem({ outcome: "lost", reason: "other", note: "Went in-house" })).toBeNull();
    expect(outcomeProblem({ outcome: "won", reason: "", note: "x".repeat(1001) })).toMatch(/too long/);
  });

  it("labels outcomes for the register and log", () => {
    expect(outcomeText("lost", "other_supplier")).toBe("Lost (chose another supplier)");
    expect(outcomeText("won", null)).toBe("Won");
    expect(outcomeText(null, null)).toBe("");
    expect(reasonsFor("won")).toEqual([]);
  });
});

describe("follow-up dates", () => {
  const today = "2026-12-31";
  it("accepts today to a year ahead (crossing the year end)", () => {
    expect(addDays(today, 1)).toBe("2027-01-01");
    expect(followUpProblem(today, today)).toBeNull();
    expect(followUpProblem("2027-12-31", today)).toBeNull();
    expect(followUpProblem("2028-01-01", today)).toMatch(/year ahead/);
    expect(followUpProblem("2026-12-30", today)).toMatch(/year ahead/);
    expect(followUpProblem("31/12/2026", today)).toBe("Enter a date.");
  });

  it("is due on or after the date, only while sent and not won or lost", () => {
    const r = { status: "accepted_by_provider", outcome: null, followUpOn: today };
    expect(followUpDue(r, today)).toBe(true);
    expect(followUpDue({ ...r, followUpOn: "2027-01-01" }, today)).toBe(false);
    expect(followUpDue({ ...r, outcome: "won" }, today)).toBe(false);
    expect(followUpDue({ ...r, outcome: "no_response" }, today)).toBe(true);
    expect(followUpDue({ ...r, status: "draft" }, today)).toBe(false);
  });
});
