import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/auth/next-path";

describe("safeNextPath (where to go after sign-in)", () => {
  it("keeps paths on this site", () => {
    expect(safeNextPath("/proposals/abc?tab=history")).toBe("/proposals/abc?tab=history");
    expect(safeNextPath("/admin")).toBe("/admin");
  });

  it("refuses anything that could leave the site", () => {
    for (const bad of ["//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "https://evil.example", "evil.example", "", undefined]) {
      expect(safeNextPath(bad)).toBe("/");
    }
  });

  it("doesn't loop back to sign-in or sign-out", () => {
    expect(safeNextPath("/login?next=/x")).toBe("/");
    expect(safeNextPath("/auth/signout")).toBe("/");
  });
});
