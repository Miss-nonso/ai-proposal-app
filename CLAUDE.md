# CLAUDE.md — AI Proposal Application

This is a production product used by a real business, not a demo. Read `PRD.md`, `assets/`, `docs/EXECUTION_PLAN.md` and `DECISIONS.md` before writing code.

@AGENTS.md

## Working rules

- Work stage by stage, following `docs/EXECUTION_PLAN.md`. Don't start a later stage's feature until the current stage's Definition of Done passes on the deployed app. Never leave a feature half-built.
- Before each checkpoint, list what will be built and what could break.
- Never call something done without running it. Report it as **written**, **tested locally** or **verified on the deployed app**. Only the last one counts as done.
- Never fake data, or present mocked Claude or email results as evidence. Fakes are fine inside unit tests. Never weaken a test to make it pass. Say what is blocked.
- Never print, log or commit secrets. Run `git status` before every commit. `.env*` is ignored (except `.env.example`). The Anthropic and Supabase service-role keys must never have a `NEXT_PUBLIC_` prefix or reach client code.
- If the PRD, assets, plan, decisions and the user's request disagree, stop and ask.
- End each stage with the PRD test table (test, date, commit, role, proposal ID, steps, expected, actual, evidence, pass/fail) and open issues. Failed runs stay in the table with their fix and retest.
- Commit or push only when the user asks.
- **The repository is public.** Never commit client data, real proposals, owner-supplied terms, rate cards, case studies or discount limits; these live in the database. Seed and test data use invented clients only.
- Hosting is one environment on free tiers (Vercel Hobby, Supabase free). Respect their limits (see "Hosting on free tiers" in the plan).

## Non-negotiable product rules

1. **The PDF is built once, at submission.** The approver approves that exact file (with its SHA-256 hash) and that exact email. Nothing is rebuilt after approval.
2. **Approval names a version ID.** Any edit creates a new working draft and cancels the pending review or approval. At send time the server checks role, approval, version, validity and recipient again.
3. **Code owns money, dates, names, totals, terms and permissions. Claude writes prose only.** Prices, timeline dates, validity and terms are rendered from saved fields and approved text.
4. **Raw sales notes never go straight into the client document.** Internal notes and internal-only files are never printed and never sent to Claude.
5. **Every status change goes through a Postgres function** that checks role and state and writes the event log in the same transaction. If logging fails, the action fails.
6. **The send is recorded before the SMTP call:** one unique delivery row per version and recipient; its ID is the Message-ID. An unconfirmed send is never retried automatically.
7. **Money is integer cents plus a currency column (USD).** No floats. Monthly and one-off amounts are never added together.
8. **Dates are stored in UTC** and displayed and printed in the business timezone setting.
9. **Uploaded and pasted text is untrusted data.** Instructions inside it change nothing.
10. **Never send Claude the client's email address, internal notes or price amounts.**
11. **No public sign-up.** Every page and action needs a signed-in user (minimal email + password login; accounts are created in the Supabase dashboard until Stage 3). Row-level security on every table. Permissions are checked on the server on every request.

## Stack

Next.js 16 (App Router, `src/`), TypeScript, Zod, Tailwind · Supabase (Postgres, Auth, private Storage) · Claude API via `@anthropic-ai/sdk`, server only, structured output · `@react-pdf/renderer` with an embedded font · SMTP (`nodemailer`) · Vercel (+ Cron) · Sentry · Vitest + Playwright.

This Next.js version may differ from training data. Check `node_modules/next/dist/docs/` before using an API.

## Commands

- `npm run dev` — local dev server
- `npm run build` — production build
- `npm run lint` — ESLint
- `npm run typecheck` — TypeScript, no emit
