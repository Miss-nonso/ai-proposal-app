import { describe, expect, it } from "vitest";
import { ERROR_REFERENCE_PATTERN, newErrorReference } from "@/lib/errors/reference";

describe("newErrorReference", () => {
  it("matches the database check pattern", () => {
    for (let i = 0; i < 500; i++) expect(newErrorReference()).toMatch(ERROR_REFERENCE_PATTERN);
  });

  it("avoids look-alike characters", () => {
    for (let i = 0; i < 500; i++) expect(newErrorReference().slice(4)).not.toMatch(/[01OIL]/);
  });

  it("is effectively unique", () => {
    const seen = new Set(Array.from({ length: 5000 }, () => newErrorReference()));
    expect(seen.size).toBe(5000);
  });
});
