#!/usr/bin/env node
// Weekly backup, run by the owner on their own computer (Checkpoint 4.1, DECISIONS 45).
//
// Usage: npm run backup                 (saves to ~/proposal-backups/<date-time>)
//        npm run backup -- <folder>     (any folder OUTSIDE this repository)
//
// Saves: the database's app data (public schema) and logins (auth.users, auth.identities) as SQL,
// the public schema for reference, the list of applied migrations, and every file in private
// Storage. Then checks the backup: row counts against the live database, file sizes, and each
// frozen PDF's SHA-256 against its version. The folder holds client data and password hashes:
// keep it on your computer or an encrypted drive, never in the repository or a shared folder.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { AUTH_TABLES, COUNT_SQL, SKIP_DATA, countCopyRows, fail, isInside, parseCounts, psql, redactor, run, sha256 } from "./lib/backup-tools.mjs";

const started = Date.now();
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbUrl = process.env.SUPABASE_DB_URL;
const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dbUrl || !apiUrl || !serviceKey) fail("SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.");
const redact = redactor(dbUrl, serviceKey);

const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
const folder = path.resolve(process.argv[2] ?? path.join(os.homedir(), "proposal-backups", stamp));
if (isInside(folder, repoRoot)) fail("The backup folder must be outside this repository (it holds client data).");
if (existsSync(folder) && readdirSync(folder).length) fail(`${folder} is not empty. Choose a new folder.`);
mkdirSync(path.join(folder, "files"), { recursive: true, mode: 0o700 });
chmodSync(folder, 0o700);

const write = (name, data) => {
  const p = path.join(folder, name);
  mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, data, { mode: 0o600 });
  return p;
};
const step = (s) => console.log(`• ${s}`);

console.log(`Backing up to ${folder}`);

// 1. Database ---------------------------------------------------------------------------------
const before = parseCounts(psql(dbUrl, redact, ["-c", COUNT_SQL]));
const migrations = psql(dbUrl, redact, ["-c", "select name from public.schema_migrations order by name"]).trim().split("\n").filter(Boolean);

step("Dumping app data (public schema)");
const dumpArgs = (extra, file) => ["--dbname", dbUrl, "--no-owner", "--no-privileges", "--file", path.join(folder, file), ...extra];
run("pg_dump", dumpArgs(["--data-only", "--schema=public", ...SKIP_DATA.map((t) => `--exclude-table-data=${t}`)], "public-data.sql"), redact);
step("Dumping logins (auth.users, auth.identities)");
run("pg_dump", dumpArgs(["--data-only", ...AUTH_TABLES.map((t) => `--table=${t}`)], "auth-data.sql"), redact);
step("Dumping the public schema (for reference; a restore applies the migrations instead)");
run("pg_dump", dumpArgs(["--schema-only", "--schema=public"], "public-schema.sql"), redact);
for (const f of ["public-data.sql", "auth-data.sql", "public-schema.sql"]) chmodSync(path.join(folder, f), 0o600);

const after = parseCounts(psql(dbUrl, redact, ["-c", COUNT_SQL]));
const dumped = {
  ...countCopyRows(readFileSync(path.join(folder, "public-data.sql"), "utf8")),
  ...countCopyRows(readFileSync(path.join(folder, "auth-data.sql"), "utf8")),
};

const problems = [];
const tables = {};
for (const t of Object.keys(after).sort()) {
  if (SKIP_DATA.includes(t)) continue;
  const rows = dumped[t];
  const lo = Math.min(before[t] ?? 0, after[t]);
  const hi = Math.max(before[t] ?? 0, after[t]);
  if (rows === undefined) problems.push(`${t}: missing from the dump`);
  else if (rows < lo || rows > hi) problems.push(`${t}: ${rows} rows in the dump, ${lo}–${hi} in the database`);
  tables[t] = { rows: rows ?? null, live_before: before[t] ?? null, live_after: after[t] };
}

// 2. Files ------------------------------------------------------------------------------------
step("Downloading Storage files");
const objects = psql(dbUrl, redact, [
  "-F",
  "\t",
  "-c",
  "select bucket_id, name, coalesce(metadata->>'size', ''), coalesce(metadata->>'mimetype', '') from storage.objects order by bucket_id, name",
])
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((l) => {
    const [bucket, name, size, mimetype] = l.split("\t");
    return { bucket, name, size: size === "" ? null : Number(size), mimetype };
  });

const service = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const files = [];
for (const o of objects) {
  if (o.name.split("/").some((p) => p === ".." || p === "")) {
    problems.push(`file ${o.bucket}/${o.name}: unsafe name, skipped`);
    continue;
  }
  const { data, error } = await service.storage.from(o.bucket).download(o.name);
  if (error || !data) {
    problems.push(`file ${o.bucket}/${o.name}: download failed (${redact(error?.message ?? "no data")})`);
    continue;
  }
  const buf = Buffer.from(await data.arrayBuffer());
  write(path.join("files", o.bucket, o.name), buf);
  if (o.size !== null && buf.length !== o.size) problems.push(`file ${o.bucket}/${o.name}: ${buf.length} bytes, expected ${o.size}`);
  files.push({ bucket: o.bucket, name: o.name, bytes: buf.length, mimetype: o.mimetype, sha256: sha256(buf) });
}

// 3. Frozen PDFs match their versions ---------------------------------------------------------
const versions = psql(dbUrl, redact, ["-F", "\t", "-c", "select id, pdf_path, pdf_sha256 from public.proposal_versions where pdf_path is not null"])
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((l) => l.split("\t"));
let pdfOk = 0;
for (const [id, p, hash] of versions) {
  const f = files.find((x) => x.bucket === "proposal-versions" && x.name === p);
  if (!f) problems.push(`version ${id}: its PDF is not in the backup`);
  else if (f.sha256 !== hash) problems.push(`version ${id}: PDF hash does not match the version`);
  else pdfOk += 1;
}

// 4. Manifest -----------------------------------------------------------------------------------
const git = spawnSync("git", ["-C", repoRoot, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
const commit = git.status === 0 ? git.stdout.trim() : null;
const sums = ["public-data.sql", "auth-data.sql", "public-schema.sql"].map((f) => `${sha256(readFileSync(path.join(folder, f)))}  ${f}`);
const manifest = {
  format: 1,
  created_at: new Date().toISOString(),
  app_commit: commit,
  migrations,
  tables,
  files,
  checks: { versions_with_pdf: versions.length, pdf_hashes_ok: pdfOk, problems },
  sql_sha256: sums,
};
write("manifest.json", JSON.stringify(manifest, null, 2));
write("SHA256SUMS", sums.join("\n") + "\n");

const totalRows = Object.values(tables).reduce((n, t) => n + (t.rows ?? 0), 0);
const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
console.log(
  `\n${problems.length ? "✗" : "✓"} ${Object.keys(tables).length} tables (${totalRows} rows), ${files.length} files (${(totalBytes / 1024).toFixed(0)} KB), ` +
    `${pdfOk}/${versions.length} PDFs match their versions, ${migrations.length} migrations. ${((Date.now() - started) / 1000).toFixed(1)} s.`,
);
if (problems.length) {
  console.error("Problems:\n" + problems.map((p) => `  - ${p}`).join("\n"));
  console.error("The backup is NOT complete. Fix the cause and run it again.");
  process.exit(1);
}
console.log(`Saved in ${folder}. It holds client data and password hashes: keep it private.`);
