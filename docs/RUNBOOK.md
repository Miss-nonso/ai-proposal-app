# Runbook — backups, restore, rollback and sending by hand

For the owner and whoever looks after the app. Nothing here needs code changes. Commands run from the repository folder
on the owner's computer, with `.env` filled in (see `docs/SETUP.md`). Never paste keys, passwords or connection strings
into chat, tickets or the repository.

## 1. Weekly backup (every Monday, about 5 minutes)

Supabase's free plan keeps no backups you can download, so this is the only copy.

```bash
npm run backup
```

- Saves to `~/proposal-backups/<date-time in UTC>/`: the app data and logins (`public-data.sql`, `auth-data.sql`), the
  schema for reference, every stored file (`files/`: PDFs, uploads, logo), and `manifest.json` with row counts, file
  hashes and the app commit.
- It checks itself: row counts against the live database, file sizes, and every frozen PDF's SHA-256 against its version.
  It ends with **✓** or lists the problems and says the backup is not complete.
- The folder holds client data and password hashes. Keep it on this computer and one encrypted drive. Never put it in
  the repository, email, chat or a shared cloud folder. Keep the last 8 weekly folders; delete older ones.
- If the computer is off for a week, run it the next day. A missed week loses nothing in the app; it only widens what a
  disaster could lose.

## 2. Restore (drill every 3 months, or after a disaster)

The restore only goes into a **new, empty** Supabase project. It refuses the live project.

1. In Supabase, create a new project (free plan allows two). Note its password.
2. Create `.env.restore` in the repository folder (it is ignored by git):
   ```
   RESTORE_DB_URL=<new project: Connect → Session pooler connection string>
   RESTORE_SUPABASE_URL=https://<new-project-ref>.supabase.co
   RESTORE_SERVICE_ROLE_KEY=<new project: Settings → API → service_role key>
   ```
3. Run, with the backup folder you want:
   ```bash
   npm run restore -- ~/proposal-backups/<folder>
   ```
   It applies the migrations, stops the copy's scheduled job, loads the logins and data, uploads the files and compares
   every row count and file hash with the backup. It ends with **✓** or lists the problems.
4. **Drill:** note the time it took in `docs/TEST_LOG.md`, then delete the project (Settings → General → Delete project)
   and delete `.env.restore`. After the **first** passing drill, switch on permanent deletion of removed proposals:
   Vercel → Settings → Environment Variables → `PURGE_REMOVED_PROPOSALS` = `on`, then redeploy. Until then, removed
   proposals stay hidden after their 30 days instead of being deleted.
5. **Disaster (the live project is lost):** keep the restored project and make it live:
   - Vercel → Settings → Environment Variables: set `SUPABASE_DB_URL`, `NEXT_PUBLIC_SUPABASE_URL`,
     `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SERVICE_ROLE_KEY` to the new project's values, then redeploy.
   - In the new project's SQL editor, add the two Vault secrets (`docs/SETUP.md` step 5a) and turn the scheduled job
     back on: `select cron.schedule('proposal-scheduled-checks', '*/5 * * * *', 'select public.cron_tick()');`
   - Auth → URL configuration: set the site URL to the app's address. Check public sign-up is off.
   - Everyone signs in again (sessions are not restored). Anything done after the backup was taken is lost; check the
     mailbox's Sent folder for proposals sent since then.

## 3. Rolling back a bad deployment

- Vercel → the project → Deployments → the last good deployment → **Instant Rollback**. This changes the code only.
- Database migrations only go forward. Each one is written so the previous code still works with it, so a code
  rollback is safe. Never undo a migration by hand on the live database; write a new migration instead.
- After a rollback, open the app, sign in, open one proposal and the Admin page, then note it in the test log.

## 4. Sending a proposal by hand when the app is down

Use this only for an **approved** proposal that must go out now.

1. Get the approved PDF:
   - if only Vercel is down: Supabase → Storage → `proposal-versions` → the proposal's folder → the version's PDF;
   - if Supabase is down too: the latest backup, `files/proposal-versions/…`. Its SHA-256 must match the version
     (listed in `manifest.json` under `files`).
2. Send it from the business mailbox to the confirmed client address, with the approved wording (the version page shows
   it; if you can't see it, keep the email short and neutral and don't restate prices or dates).
3. Write down the time, recipient and version, and tell an admin. The app can't record a manual send yet: once it is
   back, add a note to the proposal and don't send it again from the app.

## 5. Who to contact

| Problem | Where |
|---------|-------|
| App down or errors | Vercel dashboard → Deployments / Logs; the Admin page lists recent errors with their reference |
| Database or logins | Supabase dashboard → the project; status.supabase.com |
| Email not arriving | The mailbox provider's status page; the Admin page shows delivery failures |
