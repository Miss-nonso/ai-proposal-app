#!/usr/bin/env node
// Applies supabase/migrations/*.sql in order, each in a single transaction,
// recording applied files in public.schema_migrations.
//
// Usage: npm run db:migrate            (apply pending)
//        npm run db:migrate -- --status (list applied / pending)
//
// Reads SUPABASE_DB_URL from the environment (.env via --env-file). The value
// is never printed.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error("SUPABASE_DB_URL is not set. Add it to .env (Supabase → Project Settings → Database → Connection string).");
  process.exit(1);
}

// Remove anything that could reveal the connection string (password, user, host)
// from messages before printing them.
function redact(text) {
  let out = text.split(url).join("[connection string]");
  try {
    const u = new URL(url);
    for (const part of [u.password, decodeURIComponent(u.password), u.username]) {
      if (part && part.length >= 3) out = out.split(part).join("[redacted]");
    }
  } catch {
    // Unparseable URL (e.g. an unencoded "@" in the password): hide everything
    // between "://" and the last "@", and any quoted host names.
    const m = url.match(/^[a-z]+:\/\/(.*)@[^@]*$/i);
    if (m && m[1]) for (const piece of m[1].split(/[:@]/)) if (piece.length >= 3) out = out.split(piece).join("[redacted]");
  }
  return out.replace(/"[^"]*@[^"]*"/g, '"[redacted]"');
}

function psql(args, { quiet = false } = {}) {
  const res = spawnSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-X", "-q", ...args], {
    encoding: "utf8",
  });
  if (res.error) {
    console.error(`Could not run psql: ${redact(res.error.message)}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(redact(res.stderr.trim()));
    process.exit(res.status ?? 1);
  }
  if (!quiet && res.stderr.trim()) console.error(redact(res.stderr.trim()));
  return res.stdout;
}

psql(
  [
    "-c",
    `create table if not exists public.schema_migrations (
       name text primary key,
       applied_at timestamptz not null default now()
     );
     alter table public.schema_migrations enable row level security;
     revoke all on public.schema_migrations from anon, authenticated;`,
  ],
  { quiet: true },
);

const applied = new Set(
  psql(["-t", "-A", "-c", "select name from public.schema_migrations order by name"])
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean),
);

const dir = path.join(process.cwd(), "supabase", "migrations");
const files = readdirSync(dir)
  .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
  .sort();

if (process.argv.includes("--status")) {
  for (const f of files) console.log(`${applied.has(f) ? "applied " : "PENDING "} ${f}`);
  process.exit(0);
}

const pending = files.filter((f) => !applied.has(f));
if (pending.length === 0) {
  console.log("Database is up to date.");
  process.exit(0);
}

for (const f of pending) {
  process.stdout.write(`Applying ${f} … `);
  psql([
    "--single-transaction",
    "-f",
    path.join(dir, f),
    "-c",
    `insert into public.schema_migrations (name) values ('${f}')`,
  ]);
  console.log("done");
}
console.log(`Applied ${pending.length} migration(s).`);
