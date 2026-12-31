// Shared helpers for scripts/backup.mjs and scripts/restore.mjs.
// Nothing here prints a connection string, password or key.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

/** Returns a function that hides a connection string (and its user and password) inside a message. */
export function redactor(...urls) {
  const secrets = [];
  for (const url of urls.filter(Boolean)) {
    secrets.push(url);
    try {
      const u = new URL(url);
      for (const part of [u.password, decodeURIComponent(u.password), u.username]) if (part && part.length >= 3) secrets.push(part);
    } catch {
      const m = url.match(/^[a-z]+:\/\/(.*)@[^@]*$/i);
      if (m && m[1]) for (const piece of m[1].split(/[:@]/)) if (piece.length >= 3) secrets.push(piece);
    }
  }
  secrets.sort((a, b) => b.length - a.length);
  return (text) => {
    let out = String(text ?? "");
    for (const s of secrets) out = out.split(s).join("[redacted]");
    return out;
  };
}

/** Runs a command; exits with a redacted message on failure. Returns stdout. */
export function run(cmd, args, redact, { input, env } = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", input, env: env ?? process.env, maxBuffer: 512 * 1024 * 1024 });
  if (res.error) fail(`Could not run ${cmd}: ${redact(res.error.message)}`);
  if (res.status !== 0) fail(`${cmd} failed:\n${redact((res.stderr || res.stdout || "").trim())}`);
  return res.stdout;
}

export function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

/** psql with safe defaults: stop on error, no ~/.psqlrc, unaligned tuples only. */
export function psql(url, redact, args, opts) {
  return run("psql", [url, "-v", "ON_ERROR_STOP=1", "-X", "-q", "-At", ...args], redact, opts);
}

/** Supabase project ref from a database URL (pooler user "postgres.<ref>" or host "db.<ref>.supabase.co") or an API URL. */
export function projectRef(url) {
  try {
    const u = new URL(url);
    const user = decodeURIComponent(u.username);
    if (user.startsWith("postgres.")) return user.slice("postgres.".length);
    let m = u.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/);
    if (m) return m[1];
    m = u.hostname.match(/^([a-z0-9]+)\.supabase\.co$/);
    if (m) return m[1];
  } catch {
    // fall through
  }
  return null;
}

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** True when `child` is `parent` or inside it. */
export function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Row counts per table from a pg_dump data file (COPY blocks: one row per line). */
export function countCopyRows(sql) {
  const counts = {};
  let table = null;
  for (const line of sql.split("\n")) {
    if (table) {
      if (line === "\\.") table = null;
      else counts[table] += 1;
      continue;
    }
    const m = line.match(/^COPY ([^ ]+) /);
    if (m) {
      table = m[1].replace(/"/g, "");
      counts[table] = 0;
    }
  }
  return counts;
}

/** SQL returning "schema.table|rows" for every table in public plus the auth tables that are backed up. */
export const COUNT_SQL = `
select n.nspname || '.' || c.relname,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and (n.nspname = 'public' or (n.nspname = 'auth' and c.relname in ('users', 'identities')))
order by 1`;

export function parseCounts(text) {
  const out = {};
  for (const line of text.trim().split("\n").filter(Boolean)) {
    const [t, n] = line.split("|");
    out[t] = Number(n);
  }
  return out;
}

export const AUTH_TABLES = ["auth.users", "auth.identities"];
/** Not restored as data: the migration runner fills it. */
export const SKIP_DATA = ["public.schema_migrations"];
