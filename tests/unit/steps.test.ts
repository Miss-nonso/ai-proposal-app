import { describe, expect, it } from "vitest";
import { defaultStep, isStepKey, nextAction, trackStage, type StepContext } from "@/lib/proposals/steps";

const base: StepContext = { status: "draft", hasDraft: false, hasAttachments: false, hasCompany: false, isOwner: true };
const ctx = (p: Partial<StepContext>): StepContext => ({ ...base, ...p });

describe("defaultStep", () => {
  it("opens an empty new proposal on Files", () => {
    expect(defaultStep(ctx({}))).toBe("files");
  });
  it("opens Details once there is something to work with", () => {
    expect(defaultStep(ctx({ hasCompany: true }))).toBe("details");
    expect(defaultStep(ctx({ hasAttachments: true }))).toBe("details");
    expect(defaultStep(ctx({ status: "needs_information", hasCompany: true }))).toBe("details");
  });
  it("opens Draft when a draft exists", () => {
    expect(defaultStep(ctx({ hasCompany: true, hasDraft: true }))).toBe("draft");
  });
  it("opens Review for anything in approval, changes asked or a delivery problem", () => {
    for (const status of ["awaiting_approval", "approved", "sending", "expired", "changes_requested", "bounced", "delivery_not_confirmed"]) {
      expect(defaultStep(ctx({ status, hasDraft: true }))).toBe("review");
    }
  });
  it("opens Outcome once sent, Activity when closed", () => {
    expect(defaultStep(ctx({ status: "delivered" }))).toBe("outcome");
    expect(defaultStep(ctx({ status: "accepted_by_provider" }))).toBe("outcome");
    expect(defaultStep(ctx({ status: "archived" }))).toBe("activity");
    expect(defaultStep(ctx({ status: "superseded" }))).toBe("activity");
  });
});

describe("trackStage", () => {
  it("maps statuses to the four stages", () => {
    expect(trackStage("needs_information")).toBe(0);
    expect(trackStage("changes_requested")).toBe(0);
    expect(trackStage("awaiting_approval")).toBe(1);
    expect(trackStage("approved")).toBe(2);
    expect(trackStage("expired")).toBe(2);
    expect(trackStage("bounced")).toBe(3);
    expect(trackStage("archived")).toBe(-1);
  });
});

describe("nextAction", () => {
  it("gives every open status a step to go to", () => {
    for (const status of ["needs_information", "draft", "changes_requested", "awaiting_approval", "approved", "sending", "expired", "bounced", "delivery_not_confirmed", "delivered"]) {
      const a = nextAction(ctx({ status }));
      expect(a, status).not.toBeNull();
      expect(isStepKey(a!.step)).toBe(true);
    }
  });
  it("has nothing to do for closed proposals", () => {
    expect(nextAction(ctx({ status: "archived" }))).toBeNull();
    expect(nextAction(ctx({ status: "superseded" }))).toBeNull();
  });
  it("doesn't tell a viewer to act as the owner", () => {
    expect(nextAction(ctx({ status: "awaiting_approval", isOwner: false }))!.text).not.toMatch(/withdraw/i);
    expect(nextAction(ctx({ status: "draft", hasDraft: true, isOwner: false }))!.text).not.toMatch(/submit it/i);
  });
});

describe("button labels match what the viewer can do", () => {
  it("only the owner is offered submit or add files", () => {
    expect(nextAction(ctx({ hasCompany: true, hasDraft: true }))!.label).toBe("Review and submit");
    expect(nextAction(ctx({ hasCompany: true, hasDraft: true, isOwner: false }))!.label).toBe("Open review");
    expect(nextAction(ctx({}))!.label).toBe("Add files");
    expect(nextAction(ctx({ isOwner: false }))!.label).toBe("Open files");
  });
  it("owner or manager may record the outcome; others just open it", () => {
    expect(nextAction(ctx({ status: "delivered" }))!.label).toBe("Record outcome");
    expect(nextAction(ctx({ status: "delivered", isOwner: false, isManager: true }))!.label).toBe("Record outcome");
    expect(nextAction(ctx({ status: "delivered", isOwner: false }))!.label).toBe("Open outcome");
  });
  it("a manager looking at a version in review is told they can decide", () => {
    expect(nextAction(ctx({ status: "awaiting_approval", isOwner: false, isManager: true }))!.text).toMatch(/approve it or ask for changes/);
  });
});

describe("isStepKey", () => {
  it("accepts only known steps", () => {
    expect(isStepKey("review")).toBe(true);
    expect(isStepKey("admin")).toBe(false);
    expect(isStepKey(["review"])).toBe(false);
    expect(isStepKey(undefined)).toBe(false);
  });
});
