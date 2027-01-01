import { describe, expect, it } from "vitest";
import { ANSWERED_MESSAGES, DECLINE_REASONS, declineReasonLabel, parseClientAnswer } from "@/lib/links/response";
import { LOST_REASONS } from "@/lib/proposals/outcome";

describe("client answer on the proposal link", () => {
  it("accepts with a name and the tick box", () => {
    expect(parseClientAnswer({ decision: "accepted", name: "  Ada Client ", confirm: "yes" })).toEqual({
      decision: "accepted",
      name: "Ada Client",
      confirm: "yes",
    });
  });

  it("refuses an acceptance without the tick box or with a too-short name", () => {
    expect(parseClientAnswer({ decision: "accepted", name: "Ada Client" })).toBeNull();
    expect(parseClientAnswer({ decision: "accepted", name: " A ", confirm: "yes" })).toBeNull();
    expect(parseClientAnswer({ decision: "accepted", name: "x".repeat(121), confirm: "yes" })).toBeNull();
  });

  it("declines with a reason; the note is optional except for Other", () => {
    expect(parseClientAnswer({ decision: "declined", reason: "price" })).toEqual({ decision: "declined", reason: "price", note: "" });
    expect(parseClientAnswer({ decision: "declined", reason: "other", note: "  " })).toBeNull();
    expect(parseClientAnswer({ decision: "declined", reason: "other", note: "Went in-house" })).not.toBeNull();
  });

  it("refuses unknown decisions and reasons", () => {
    expect(parseClientAnswer({ decision: "maybe" })).toBeNull();
    expect(parseClientAnswer({ decision: "declined", reason: "went_quiet" })).toBeNull();
    expect(parseClientAnswer({})).toBeNull();
  });

  it("uses the same reason values as a Lost outcome", () => {
    expect(DECLINE_REASONS.map((r) => r.value)).toEqual(LOST_REASONS.map((r) => r.value));
    expect(declineReasonLabel("other")).toBe("Other");
    expect(declineReasonLabel("nope")).toBe("");
  });

  it("has a message for every result the route can send back", () => {
    for (const k of ["recorded", "already", "invalid", "busy", "closed", "error"]) expect(ANSWERED_MESSAGES[k]).toBeDefined();
  });
});
