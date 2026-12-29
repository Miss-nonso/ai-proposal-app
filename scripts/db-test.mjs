#!/usr/bin/env node
// Runs tests/db/*.test.sql against the database. Each file rolls itself back.
// Usage: npm run db:test

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error("SUPABASE_DB_URL is not set in .env.");
  process.exit(1);
}
const hide = (t) => t.replace(/postgres(ql)?:\/\/\S+/g, "[connection string]");

const dir = path.join(process.cwd(), "tests", "db");
let failed = false;
for (const f of readdirSync(dir).filter((f) => f.endsWith(".test.sql")).sort()) {
  console.log(`\n# ${f}`);
  const res = spawnSync("psql", [url, "-X", "-q", "-f", path.join(dir, f)], { encoding: "utf8" });
  const notices = hide(res.stderr ?? "")
    .split("\n")
    .map((l) => l.replace(/^psql:[^:]+:\d+: /, "").replace(/^NOTICE:\s+/, ""))
    .filter((l) => l.trim());
  for (const l of notices) console.log(l.startsWith("PASS") ? `  ✓ ${l.slice(6)}` : `  ${l}`);
  const out = (res.stdout ?? "").trim();
  if (out) console.log(`  ${out}`);
  if (res.status !== 0 || notices.some((l) => l.includes("FAIL") || l.startsWith("ERROR"))) failed = true;
}
process.exit(failed ? 1 : 0);
