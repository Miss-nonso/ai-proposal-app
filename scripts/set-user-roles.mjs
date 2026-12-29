#!/usr/bin/env node
// Bootstrap helper: set a user's roles and name directly in the database.
// Needed once to create the first admin (after that, use the Admin page).
//
// Usage:
//   npm run user:roles -- <email> <roles> ["Full Name"] ["Job title"]
//   e.g. npm run user:roles -- owner@example.com admin,manager "Ada Obi" "Managing Director"
//
// Create the account first in Supabase → Authentication → Users → Add user.

import { spawnSync } from "node:child_process";

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error("SUPABASE_DB_URL is not set in .env.");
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

const [email, rolesArg, fullName, jobTitle] = process.argv.slice(2);
const allowed = new Set(["salesperson", "manager", "admin"]);
const roles = (rolesArg ?? "").split(",").map((r) => r.trim()).filter(Boolean);

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || roles.length === 0 || roles.some((r) => !allowed.has(r))) {
  console.error('Usage: npm run user:roles -- <email> <salesperson|manager|admin[,…]> ["Full Name"] ["Job title"]');
  process.exit(1);
}

// Values are passed as psql variables and quoted by psql (:'var'), not interpolated.
const sql = `
update public.profiles
   set roles = string_to_array(:'roles', ',')::public.app_role[],
       full_name = coalesce(nullif(:'full_name', ''), full_name),
       job_title = coalesce(nullif(:'job_title', ''), job_title),
       is_active = true,
       updated_at = now()
 where email = lower(:'email')
returning email, roles, full_name;
`;

const res = spawnSync(
  "psql",
  [
    url, "-X", "-v", "ON_ERROR_STOP=1",
    "-v", `email=${email}`,
    "-v", `roles=${roles.join(",")}`,
    "-v", `full_name=${fullName ?? ""}`,
    "-v", `job_title=${jobTitle ?? ""}`,
  ],
  { input: sql, encoding: "utf8" },
);

if (res.status !== 0) {
  console.error(redact(res.stderr ?? ""));
  process.exit(res.status ?? 1);
}
if (/\(0 rows\)/.test(res.stdout)) {
  console.error(`No profile found for ${email}. Create the user in Supabase → Authentication → Users first.`);
  process.exit(1);
}
console.log(res.stdout.trim());
