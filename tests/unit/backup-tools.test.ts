import { describe, expect, it } from "vitest";
import { countCopyRows, isInside, projectRef, redactor } from "../../scripts/lib/backup-tools.mjs";

describe("backup helpers", () => {
  it("reads the project from pooler, direct and API URLs", () => {
    expect(projectRef("postgresql://postgres.abcd1234:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres")).toBe("abcd1234");
    expect(projectRef("postgresql://postgres:pw@db.efgh5678.supabase.co:5432/postgres")).toBe("efgh5678");
    expect(projectRef("https://ijkl9012.supabase.co")).toBe("ijkl9012");
    expect(projectRef("postgresql://someone:pw@localhost:5432/postgres")).toBeNull();
    expect(projectRef("not a url")).toBeNull();
  });

  it("counts rows per table in a pg_dump data file, including empty tables", () => {
    const sql = [
      "SET statement_timeout = 0;",
      "COPY public.events (id, summary) FROM stdin;",
      "1\tSigned in",
      "2\tLine with an escaped\\nnewline",
      "\\.",
      "",
      'COPY public."version_builds" (id) FROM stdin;',
      "\\.",
      "COPY auth.users (id) FROM stdin;",
      "a",
      "\\.",
    ].join("\n");
    expect(countCopyRows(sql)).toEqual({ "public.events": 2, "public.version_builds": 0, "auth.users": 1 });
  });

  it("knows when a folder is inside the repository", () => {
    expect(isInside("/repo/tmp-backup", "/repo")).toBe(true);
    expect(isInside("/repo", "/repo")).toBe(true);
    expect(isInside("/repo-backups/x", "/repo")).toBe(false);
    expect(isInside("/home/me/proposal-backups/x", "/repo")).toBe(false);
  });

  it("hides the connection string, its user and password in messages", () => {
    const url = "postgresql://postgres.abcd1234:s3cret-pass@host.example:5432/postgres";
    const r = redactor(url, "service-key-value");
    const out = r(`failed for ${url}; user postgres.abcd1234 password s3cret-pass key service-key-value`);
    expect(out).not.toMatch(/s3cret-pass|postgres\.abcd1234|service-key-value/);
  });
});
