import { describe, expect, it } from "vitest";
import { alertEmail, allowedInTestMode } from "@/lib/alerts/content";

describe("alert emails", () => {
  const a = {
    kind: "delivery.bounced",
    title: "PRO-2026-0001 v2 bounced for x@client.example\r\nBcc: evil@example.com",
    body: "Bounce recorded: 550 5.1.1",
    proposal_id: "11111111-1111-4111-8111-111111111111",
    reference: "PRO-2026-0001",
  };
  it("links to the proposal, keeps headers on one line, and marks test mode", () => {
    const m = alertEmail(a, { baseUrl: "https://app.example/", testMode: true, recipientName: "Ada Obi" });
    expect(m.subject.startsWith("[TEST] [Alert] PRO-2026-0001 v2 bounced")).toBe(true);
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text.startsWith("Hi Ada,")).toBe(true);
    expect(m.text).toContain("https://app.example/proposals/11111111-1111-4111-8111-111111111111");
    expect(m.text).toContain("https://app.example/alerts");
  });
  it("links to the alerts page when there is no proposal, and has no test prefix when test mode is off", () => {
    const m = alertEmail({ ...a, proposal_id: null }, { baseUrl: "https://app.example", testMode: false, recipientName: "" });
    expect(m.subject.startsWith("[Alert] ")).toBe(true);
    expect(m.text).toContain("Open it in the app: https://app.example/alerts");
    expect(m.text.startsWith("Hi there,")).toBe(true);
  });
  it("uses only the origin of the base URL", () => {
    const m = alertEmail(a, { baseUrl: "https://app.example/login", testMode: false, recipientName: "" });
    expect(m.text).toContain("Open it in the app: https://app.example/proposals/11111111-1111-4111-8111-111111111111");
    expect(m.text).toContain("All your alerts: https://app.example/alerts");
    expect(m.text).not.toContain("/login");
  });
  it("only lets allow-listed addresses through while test mode is on", () => {
    expect(allowedInTestMode({ enabled: true, allowlist: ["a@b.example"] }, " A@B.example ")).toBe(true);
    expect(allowedInTestMode({ enabled: true, allowlist: ["a@b.example"] }, "c@b.example")).toBe(false);
    expect(allowedInTestMode({ enabled: true }, "a@b.example")).toBe(false);
    expect(allowedInTestMode({ enabled: false, allowlist: [] }, "c@b.example")).toBe(true);
  });
});
