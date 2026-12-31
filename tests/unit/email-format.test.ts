import { describe, expect, it } from "vitest";
import { addressHeader, classifySmtpError, fromHeader, messageDomain, smtpErrorDetail } from "@/lib/email/format";

describe("email headers", () => {
  it("names the salesperson and company, but always sends from the mailbox", () => {
    expect(fromHeader("Ada Obi", "Invented Studio", "sales@invented.example")).toBe('"Ada Obi at Invented Studio" <sales@invented.example>');
    expect(fromHeader("Ada Obi", "", "sales@invented.example")).toBe('"Ada Obi" <sales@invented.example>');
    expect(fromHeader("", "", "sales@invented.example")).toBe("sales@invented.example");
  });
  it("can't be used to inject headers", () => {
    const h = fromHeader('Ada"\r\nBcc: x@evil.example', "Co<>", "sales@invented.example");
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toBe('"Ada Bcc: x@evil.example at Co" <sales@invented.example>');
    expect(addressHeader("Tunde\nBello", "t@client.example")).toBe('"Tunde Bello" <t@client.example>');
  });
  it("takes the Message-ID domain from the sending address", () => {
    expect(messageDomain("Sales@Invented.Example")).toBe("invented.example");
    expect(() => messageDomain("no-domain")).toThrow();
  });
});

describe("SMTP error sorting", () => {
  it("treats failures before hand-over as not sent (safe to retry)", () => {
    expect(classifySmtpError({ code: "EAUTH", command: "AUTH PLAIN", responseCode: 535 })).toBe("failed");
    expect(classifySmtpError({ code: "ECONNECTION", command: "CONN", stage: "connect" })).toBe("failed");
    expect(classifySmtpError({ code: "ETIMEDOUT", command: "CONN", stage: "connect" })).toBe("failed");
    expect(classifySmtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 })).toBe("failed");
    expect(classifySmtpError({ code: "EDNS" })).toBe("failed");
  });
  it("treats an explicit rejection after the content as not sent", () => {
    expect(classifySmtpError({ code: "EMESSAGE", command: "DT", responseCode: 552 })).toBe("failed");
  });
  it("treats a broken connection during or after hand-over as unknown", () => {
    expect(classifySmtpError({ code: "ETIMEDOUT", command: "DT" })).toBe("not_confirmed");
    // nodemailer tags socket timeouts and dropped connections "CONN" at any stage, including
    // while waiting for the final reply after the PDF was sent (security review, Stage 2).
    expect(classifySmtpError({ code: "ETIMEDOUT", command: "CONN", stage: "message" })).toBe("not_confirmed");
    expect(classifySmtpError({ code: "ECONNECTION", command: "CONN", stage: "message" })).toBe("not_confirmed");
    expect(classifySmtpError({ code: "ECONNECTION", command: "CONN" })).toBe("not_confirmed");
    expect(classifySmtpError({ code: "ESOCKET" })).toBe("not_confirmed");
    expect(classifySmtpError({})).toBe("not_confirmed");
  });
  it("describes errors briefly", () => {
    expect(smtpErrorDetail({ code: "EAUTH", command: "AUTH PLAIN", responseCode: 535, response: "535 5.7.8 Username and Password not accepted" })).toBe(
      "EAUTH · AUTH PLAIN · 535 · 535 5.7.8 Username and Password not accepted",
    );
  });
});
