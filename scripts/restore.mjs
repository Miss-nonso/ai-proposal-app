#!/usr/bin/env node
// Restores a backup made by scripts/backup.mjs into an EMPTY Supabase project (Checkpoint 4.1).
// Used for the restore drill, and in a disaster to rebuild into a new project.
//
// Usage: npm run restore -- <backup folder>
//
// The target comes from .env.restore (never the live project):
//   RESTORE_DB_URL=<target session-pooler connection string>
//   RESTORE_SUPABASE_URL=https://<target-ref>.supabase.co
//   RESTORE_SERVICE_ROLE_KEY=<target service-role key>
//
// Refuses: the live project (compared with SUPABASE_DB_URL / NEXT_PUBLIC_SUPABASE_URL in .env),
// a target that already has the app's tables or any login, and a backup whose own checks failed.
// Steps: apply the migrations from this repository, stop the target's scheduled job, load the
// logins and app data with triggers off (one transaction), upload the files, then compare
// everything with the backup's manifest.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { COUNT_SQL, SKIP_DATA, fail, parseCounts, projectRef, psql, redactor, sha256 } from "./lib/backup-tools.mjs";

const started = Date.now();
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const folder = process.argv[2] && path.resolve(process.argv[2]);
const target = process.env.RESTORE_DB_URL;
const targetApi = process.env.RESTORE_SUPABASE_URL;
const targetKey = process.env.RESTORE_SERVICE_ROLE_KEY;
const live = [process.env.SUPABASE_DB_URL, process.env.NEXT_PUBLIC_SUPABASE_URL].filter(Boolean);
const redact = redactor(target, targetKey, process.env.SUPABASE_DB_URL);
const step = (s) => console.log(`• ${s}`);

if (!folder || !existsSync(path.join(folder, "manifest.json"))) fail("Give the backup folder: npm run restore -- <folder> (it must contain manifest.json).");
if (!target || !targetApi || !targetKey) fail("Set RESTORE_DB_URL, RESTORE_SUPABASE_URL and RESTORE_SERVICE_ROLE_KEY in .env.restore.");

// Never the live project.
const targetRefs = [projectRef(target), projectRef(targetApi)];
if (targetRefs.some((r) => !r)) fail("Could not read the target project from RESTORE_DB_URL / RESTORE_SUPABASE_URL. Use the Supabase connection strings.");
if (targetRefs[0] !== targetRefs[1]) fail("RESTORE_DB_URL and RESTORE_SUPABASE_URL point at different projects.");
const liveRefs = live.map(projectRef).filter(Boolean);
if (!liveRefs.length) fail("Could not read the live project from .env, so the target can't be checked against it. Nothing was changed.");
if (liveRefs.includes(targetRefs[0])) fail("The target is the LIVE project. Restore only into a new, empty project. Nothing was changed.");

const manifest = JSON.parse(readFileSync(path.join(folder, "manifest.json"), "utf8"));
if (manifest.format !== 1) fail("Unknown backup format.");
if (manifest.checks?.problems?.length) fail("This backup reported problems when it was made. Use a complete backup.");
for (const line of readFileSync(path.join(folder, "SHA256SUMS"), "utf8").trim().split("\n")) {
  const [hash, file] = line.split(/\s+/);
  if (sha256(readFileSync(path.join(folder, file))) !== hash) fail(`${file} has changed since the backup was made.`);
}

// Target must be empty.
const state = psql(target, redact, ["-c", "select to_regclass('public.proposals') is not null, (select count(*) from auth.users)"]).trim();
const [hasTables, users] = state.split("|");
if (hasTables === "t") fail("The target already has the app's tables. Use a new, empty project.");
if (Number(users) > 0) fail("The target already has logins. Use a new, empty project.");

// Migrations in the backup must exist in this checkout.
const local = new Set(
  spawnSync("ls", [path.join(repoRoot, "supabase/migrations")], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((f) => f.endsWith(".sql")),
);
const missing = manifest.migrations.filter((m) => !local.has(m));
if (missing.length) fail(`This checkout lacks migrations the backup was made with: ${missing.join(", ")}. Check out commit ${manifest.app_commit}.`);
const extra = [...local].filter((m) => !manifest.migrations.includes(m));
if (extra.length) console.log(`  Note: newer migrations will also be applied: ${extra.join(", ")}`);

console.log(`Restoring ${folder}\n  into project ${targetRefs[0]} (live: ${liveRefs[0]})`);

// 1. Schema: the repository's migrations.
step("Applying migrations");
const mig = spawnSync("node", [path.join(repoRoot, "scripts/db-migrate.mjs")], {
  encoding: "utf8",
  env: { ...process.env, SUPABASE_DB_URL: target },
});
if (mig.status !== 0) fail(`Migrations failed:\n${redact(mig.stderr || mig.stdout)}`);

// 2. The restored copy must not run scheduled jobs (it has no app URL or secret anyway).
step("Stopping the target's scheduled job");
psql(target, redact, ["-c", "select cron.unschedule(jobid) from cron.job"]);

// 3. Data, in one transaction with triggers and foreign-key checks off.
step("Loading logins and app data");
const tables = psql(target, redact, [
  "-c",
  "select string_agg(format('%I.%I', schemaname, tablename), ', ') from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'",
]).trim();
psql(target, redact, ["--single-transaction", "-f", "-"], {
  input: [
    "set session_replication_role = replica;",
    `truncate ${tables};`,
    `\\i '${path.join(folder, "auth-data.sql").replace(/'/g, "''")}'`,
    `\\i '${path.join(folder, "public-data.sql").replace(/'/g, "''")}'`,
  ].join("\n"),
});

// 4. Files.
step(`Uploading ${manifest.files.length} files`);
const svc = createClient(targetApi, targetKey, { auth: { persistSession: false, autoRefreshToken: false } });
for (const f of manifest.files) {
  const buf = readFileSync(path.join(folder, "files", f.bucket, f.name));
  const { error } = await svc.storage.from(f.bucket).upload(f.name, buf, { upsert: true, contentType: f.mimetype || undefined });
  if (error) fail(`Upload of ${f.bucket}/${f.name} failed: ${redact(error.message)}`);
}

// 5. Compare with the manifest.
step("Checking the restored copy");
const problems = [];
const counts = parseCounts(psql(target, redact, ["-c", COUNT_SQL]));
for (const [t, v] of Object.entries(manifest.tables)) {
  if (SKIP_DATA.includes(t)) continue;
  if (counts[t] !== v.rows) problems.push(`${t}: ${counts[t]} rows, backup has ${v.rows}`);
}
for (const f of manifest.files) {
  const { data, error } = await svc.storage.from(f.bucket).download(f.name);
  if (error || !data) problems.push(`file ${f.bucket}/${f.name}: can't be read back`);
  else if (sha256(Buffer.from(await data.arrayBuffer())) !== f.sha256) problems.push(`file ${f.bucket}/${f.name}: hash differs`);
}
const versions = psql(target, redact, ["-F", "\t", "-c", "select id, pdf_path, pdf_sha256 from public.proposal_versions where pdf_path is not null"])
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((l) => l.split("\t"));
let pdfOk = 0;
for (const [id, p, hash] of versions) {
  const f = manifest.files.find((x) => x.bucket === "proposal-versions" && x.name === p);
  if (f && f.sha256 === hash) pdfOk += 1;
  else problems.push(`version ${id}: restored PDF does not match the version's hash`);
}

const secs = ((Date.now() - started) / 1000).toFixed(1);
if (problems.length) {
  console.error(`\n✗ Restore finished with problems (${secs} s):\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.log(
  `\n✓ Restored ${Object.keys(manifest.tables).length} tables and ${manifest.files.length} files; every count and file hash matches the backup; ` +
    `${pdfOk}/${versions.length} PDFs match their versions. ${secs} s.`,
);
console.log("This copy has no scheduled jobs and no app connected to it. Delete the project after the drill.");
