# Account and Environment Setup (Stage 0)

Setup: **one environment**, a **public GitHub repo**, and **free tiers** (Vercel Hobby, Supabase free, an SMTP mailbox). Claude cannot create accounts or handle secrets, so these steps are yours.

Never paste keys into chat. Put them in `.env.local` (local) and in Vercel's environment settings. The repository is public: never commit keys, client data, real proposals, terms or price lists.

## 1. GitHub — public repository

The current `origin` points to the course repository (`quadri40/aat-c3-week-3-proposal-app`), which you can't deploy from as your own. Create a **public repository under your account** (empty, with no README) and point the project at it:

```bash
git remote rename origin course
```

```bash
git remote add origin https://github.com/<your-account>/<repo>.git
```

## 2. Supabase — one project (free)

1. At supabase.com, create a project named `proposals`, in a region close to the users.
2. From *Project Settings → API*, note the Project URL, the `anon` key and the `service_role` key.
3. *Authentication → Providers → Email*: turn **off** "Allow new users to sign up". You will create the accounts yourself under *Authentication → Users → Add user* (email + password, "Auto confirm"). I'll give you the exact role setup step in Stage 1.
4. Free-tier notes: the project pauses after 7 days without activity (the app's daily keep-alive prevents this), and backups can't be downloaded (the app's weekly export covers this).

## 3. Anthropic (Claude API)

1. At console.anthropic.com, create an API key named `proposals`.
2. *Limits*: set a **monthly spend limit** (proposed $25 — see DECISIONS #22).
3. Check the remaining programme budget and note it here: ________
4. Add the key to Vercel as `ANTHROPIC_API_KEY` (Production, **not** prefixed `NEXT_PUBLIC_`), then redeploy. `/api/health` reports `"ai": "configured"` once it is picked up.

## 4. Vercel (Hobby, free)

1. Import the GitHub repository.
2. Add the environment variables from `.env.example` to the **Production** environment.
3. Hobby is for non-commercial use. Move to Pro before the business relies on the app day to day.

## 5. Email (SMTP)

Proposals are sent over SMTP from one business mailbox (decided 2026-12-30). With Gmail:

1. Use (or create) the Gmail account that proposals should come from.
2. Turn on 2-Step Verification, then create an **app password** (Google Account → Security → App passwords).
3. Put these in `.env.local` and in Vercel (Production): `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`,
   `SMTP_USER=<the address>`, `SMTP_PASSWORD=<the app password>`, `EMAIL_FROM=<the same address>`.
   Never paste them into chat or commit them.
4. The test-mode allow-list is set in the app (Admin → Settings), not here.

SMTP only confirms that the mail server accepted the message. Bounces arrive in that mailbox and are recorded in the app by hand.

## 5a. Scheduled jobs (reminders, expiry, stuck sends, alert emails)

The checks run inside the database every 5 minutes (`pg_cron`, enabled by migration 0014). When alert emails
are waiting, the database calls the app's `/api/cron/alerts` endpoint with a shared secret. A daily Vercel Cron
(`vercel.json`, 06:00 UTC) calls `/api/cron/daily` as a fallback.

1. Create a random secret of at least 32 characters (for example `openssl rand -hex 32`). Put it in `.env.local`
   and in Vercel (Production) as `CRON_SECRET`, then redeploy. Vercel Cron sends it automatically.
2. Store the same secret and the app's address in Supabase Vault (SQL editor), never in the repository:
   `select vault.create_secret('<the secret>', 'cron_secret');` and
   `select vault.create_secret('https://<your-app>.vercel.app', 'app_base_url');`
3. Check: Admin → Settings → Approval reminders shows the timings; alerts show "Email: sent" once delivered.

Without these the checks still run every 5 minutes and alerts still appear in the app; only the emails wait.

## 6. Sentry (error monitoring, free tier) — deferred

Not needed yet (owner decision, 2026-12-29). When it's added: create a Next.js project at sentry.io and copy its DSN into `SENTRY_DSN`.

## 7. People

List the first users and their roles (admin / manager / salesperson). Approval needs at least two people: a salesperson and a manager who isn't the same person (unless self-approval is turned on).

| Name | Email | Role |
|------|-------|------|
| | | admin |
| | | manager |
| | | salesperson |
| Reviewer | | manager + salesperson |

## 8. Local development

```bash
cp .env.example .env.local
```

Fill in the values, then:

```bash
npm install
```

```bash
npm run dev
```
