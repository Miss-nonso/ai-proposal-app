# Execution Plan — AI Proposal Application

Status: draft for approval · Created 2026-12-29 · Currency: **USD** · This is a production product for real users, not a demo.

## How this plan is organised

- **Stages 1 and 2 are the product.** Together they deliver everything the PRD requires, all seven PRD tests, and every sensitive edge case (money, approval, permissions, delivery, failure). When Stage 2 is done, the business can use it for real proposals and the project can be submitted.
- **Each stage is finished before the next starts.** No stage leaves a feature half-built. Each one ends with a working, deployed product, automated tests, and recorded evidence.
- **Stages 3–5 add value on top** (client links, sales follow-through, insight, operations and handover). None of them is needed to send a correct, approved proposal safely.
- Inside a stage, work is split into **checkpoints**. Each checkpoint is deployed so the live app never breaks, but the stage only counts as done when its full Definition of Done passes on the deployed app.

Evidence vocabulary used in every report: **written** → **tested locally** → **verified on the deployed app**. Only the last one counts as done.

---

## Stage 0 — Before code (owner + you, with my help)

These are not coding tasks, but Stage 1 cannot finish without them.

| # | Item | Who | Needed by |
|---|------|-----|-----------|
| 0.1 | Accounts: GitHub (public repo), Vercel Hobby (free), Supabase free, Anthropic API with a monthly spend limit, an SMTP mailbox for sending (decided 2026-12-30). Hosting limits and upgrade triggers are listed under "Hosting on free tiers" below | You | Stage 1 start |
| 0.2 | SMTP mailbox for sending (for example a Gmail account with 2-step verification and an app password). Host, port, user, password and from-address go into `.env.local` and Vercel only | You | Stage 2 start |
| 0.3 | Business decisions signed off (see `DECISIONS.md`, which I will draft with proposed defaults) — company name, signatory, approvers + backup, self-approval yes/no, price validity, payment terms, deposit, tax wording, revision rounds, discount limits, data rules, retention | Owner | Checkpoint 1.4 |
| 0.4 | Approved content: company profile, standard terms (reviewed by someone qualified), rate card, 1–2 cleared case studies, one past proposal they liked (client details removed), logo and brand colours | Owner | Checkpoint 1.4 |
| 0.5 | Baseline: hours per proposal today, rounds of correction, days from call to send | Owner | Stage 4 (measure now) |
| 0.6 | **One environment** (decided 2026-12-29): one Supabase project, one Vercel deployment. Test proposals use invented clients and are labelled "Test"; an admin **test-mode switch** limits email to an allow-list while testing | You + me | Stage 1 start |
| 0.7 | `CLAUDE.md` with the working rules; `.env*` confirmed git-ignored before the first commit | Me | Stage 1 start |

Secrets are entered by you into `.env.local` and Vercel. They are never pasted into chat, printed or committed. The Claude and Supabase service keys never get a `NEXT_PUBLIC_` prefix.

### Public repository rules

The repository is public, so anyone can read the code, prompts and docs.

- No secrets, client data, real proposals, owner-supplied terms, rate card, case studies or discount limits are ever committed. These live in the database (Settings) and are entered through the app.
- Seed and test data use invented clients only.
- `DECISIONS.md` stays a template with proposed defaults. The owner's actual commercial answers (discount limits, minimum prices) go into app Settings or a private document, not the repo.
- Security never relies on the code being hidden: all protection comes from server checks, row-level security and secrets in environment variables.

### Hosting on free tiers

| Limit | Effect | How the plan handles it | Upgrade trigger |
|-------|--------|-------------------------|-----------------|
| Vercel Hobby is for non-commercial use | Fine while piloting; not for ongoing business use | — | Before the business relies on it day to day → Vercel Pro (~$20/month) |
| Vercel Hobby cron runs at most once a day | Reminders, stuck-send checks and expiry can't run every few minutes from Vercel | Frequent jobs run inside the database with Supabase `pg_cron` (free), calling a protected app endpoint via `pg_net` only when an email or alert is needed. The daily Vercel cron also acts as the keep-alive | — |
| Vercel Hobby function duration limits | A long Claude call could be cut off | Generation is split (analysis, then drafting by section group) and streamed; each request is kept well inside the limit and tested on the deployed app in Checkpoint 1.3 | Repeated timeouts in testing |
| Supabase free pauses after 7 days of inactivity; backups not downloadable | A paused app on demo day; no restore path | Daily keep-alive ping; a weekly CSV/SQL export of key tables to the owner (Stage 4 brings this forward if needed) | Real client data in use → Supabase Pro (~$25/month) |
| Supabase built-in auth email: 2 messages/hour | Password reset / invites unreliable | Point Supabase Auth at the same SMTP mailbox (custom SMTP) in Stage 3 | — |
| SMTP mailbox sending limits (Gmail: about 500 recipients a day) | Enough for proposals and alerts | — | Volume grows, or deliverability problems → a business domain with an email provider |

---

## Architecture (fixed for all stages)

| Part | Choice | Notes |
|------|--------|-------|
| App | Next.js (App Router) + TypeScript + Zod | One codebase; every input validated on the server |
| Data / auth / files | Supabase Postgres, Auth, private Storage | Row-level security on every table; uploads go straight to private storage |
| Business rules | **Postgres functions** for every status change | Each function checks role + current state + version, changes state and writes the event log **in one transaction**. If the log write fails, nothing happens. |
| AI | Claude API from the server only, structured JSON output | Model chosen in Checkpoint 1.3 by comparing `claude-opus-5-5` and `claude-sonnet-5-5` on the same five intakes; stored as a setting |
| PDF | `@react-pdf/renderer`, embedded font (Inter / Noto Sans) supporting accented names | Stored in private storage with its SHA-256 hash |
| Email | SMTP (`nodemailer`, server only) from the business mailbox; decided 2026-12-30 instead of Resend | Delivery row written first; its ID is the email's Message-ID. SMTP has no idempotency key and no delivery events, so an unconfirmed send is never retried automatically |
| Scheduled jobs | Supabase `pg_cron` (+ `pg_net` to call a protected endpoint) for frequent jobs; one daily Vercel Cron (Hobby) for the daily summary and keep-alive | Reminders, expiry, stuck sends, alerts |
| Errors | An `errors` table with reference IDs shown to users, plus the Vercel log (Sentry deferred) | |
| Tests | Vitest (rules, money, checks) + Playwright (end-to-end against the deployed URL, saving screenshots and the evidence CSV) | |

**Money:** whole cents (integer) plus a currency column (always `USD` for now), formatted `$12,500.00`. No floating point anywhere.
**Dates:** stored in UTC, shown and printed in the business timezone (a setting, default `Africa/Lagos`).
**Claude writes prose only.** Prices, dates, names, totals, validity, payment schedule and terms are rendered by code from saved fields and approved text.

### Status model

Internal states (enforced by the database):

`needs_information → draft → awaiting_approval → approved → sending → accepted_by_provider → delivered`

Side states: `changes_requested`, `withdrawn` (salesperson pulled it back from review), `bounced`, `delivery_not_confirmed`, `expired`, `superseded`.

Users see six plain labels: **Draft · In review · Changes requested · Approved · Sent · Needs attention**, with the exact state and history one click away.

Outcome (Stage 3): Won / Lost / No response + follow-up date — kept separate from delivery status.

### Data stored

Users and roles · proposals · intake (working draft with revision number) · **immutable versions** (frozen sections, line items, terms snapshot, settings snapshot, PDF path + hash, recipient, subject, body) · attachments (with "internal only" flag and extraction status) · AI runs (model, tokens, cost, outcome) · approvals (tied to a version ID) · deliveries (unique per version + recipient) · webhook events · append-only event log · errors · settings.

---

## STAGE 1 — Core proposal engine, secured end to end

**Goal:** a salesperson turns call notes and supporting files into a checked, well-designed proposal. A different person approves the exact frozen PDF, and the approved PDF can be downloaded. Every step is permission-checked, logged, and recoverable when it fails.

**PRD tests covered live at the end of this stage:** 1, 2, 3, 4 in full. 5 for approval (approval is required before the final download). 6 for "exported + logged". 7 for document creation, approval and logging failures. Email is Stage 2.

### Checkpoint 1.1 — Secure foundation

- Next.js + Supabase + Vercel, one environment, deployed on day one.
- **Minimal login (decided 2026-12-29): email + password, no public sign-up.** You create the few accounts in the Supabase dashboard, and roles are set in a `profiles` table. Every page and action needs a signed-in user. Deferred to Stage 3: invite emails, an in-app user-management screen, password-reset emails, forced password change on first login.
- Roles: **salesperson** (own proposals), **manager** (approves, sees all), **admin** (settings, users, costs, failure switch). Backup approver = a second manager.
- Row-level security on every table. Server checks on every action. Changing an ID in a URL returns "not found", never someone else's proposal or file.
- **Account disabled or role removed → access stops at once.** Role is checked on every request, not cached in the session; disabled users' sessions are revoked.
- Rate limits on login, generation and uploads.
- Error framework: every failure gets a reference ID shown to the user and stored with details in `errors`, and written to the Vercel log. (Sentry deferred on 2026-12-29 — see Deferred.)
- Database unavailable → "Nothing was saved" message, and no action pretends to succeed.
- PDF smoke test: `$` amounts, accented names (e.g. "Adébáyọ̀ Ọlátúnjí"), long company names.

### Checkpoint 1.2 — Intake that refuses bad input

Fields (beyond the brief's 11): company name (the proposal is addressed to the company), contact name, **greeting name**, client email, call date, **issue date** (set at submission), salesperson (owner), client needs, scope, goals, recommended services (**what we do**), deliverables (**what they receive**), timeline, pricing as line items, **internal notes (never printed, never sent to Claude)**, supporting material (files + pasted text).

Pricing structure:

- Line items: service, quantity, unit, unit price in cents, billing type (**one-off / monthly / per milestone**), optional flag.
- Pricing type: **fixed quote / estimate / range (min–max)** — the document's wording follows this type.
- Discount, tax treatment (per the decision), deposit %, payment schedule from approved options, validity days (default from settings).
- Totals are calculated by code, **separately per billing type**. Monthly and one-off amounts are never added together.

Timeline structure: duration and phases, or a start date. "Start depends on deposit / client access" is a condition that gets printed, and then no fixed end date is printed.

Edge cases handled in this checkpoint:

| Case | Behaviour |
|------|-----------|
| Price "TBD", zero, negative, text, "5k" | Rejected with a specific message; only numeric cents are accepted, and ranges are explicit min–max |
| Deposit, tax or discount not stated | Flagged as a gap; nothing invented |
| Past start date / call date in the future | Correction required |
| Client email typo (e.g. `gmial.com`) or equals the salesperson's / an internal domain | Warning + explicit confirmation, recorded in the log |
| Same company already has an open proposal | Duplicate warning with a link to it |
| Unsupported file type | Accepted types are listed (PDF, DOCX, TXT, MD, CSV, pasted text) and the rest are refused |
| Encrypted, empty, corrupt or oversized file (limits: 10 MB, 5 files, 50 pages) | Shown as **"not read"** with the reason; never treated as if it had been read |
| Scanned PDF | Claude reads it visually; any quote from it is marked "verify manually" because code cannot match the text |
| Upload contains margins / cost rates | Salesperson ticks "internal only" at upload, and code warns on words like *margin, cost rate, markup*. Internal-only files are never sent to Claude |
| Tab closes or login expires mid-edit | Autosave to the server every few seconds plus a local backup; the draft is restored on return |
| Two tabs or two people edit | Revision number check: the stale save is rejected, the typed text is kept on screen, and the user sees the newer version to merge |

### Checkpoint 1.3 — AI drafting with guardrails

**Step A, Intake analysis** (cheap, before drafting). Claude returns structured JSON with:

- blocking gaps
- questions to ask the client
- vague items ("automate everything" → specific questions, with no confident scope)
- **scope vs budget/timeline mismatch** (a warning that needs a recorded decision: proceed / adjust)
- **notes vs attachment conflicts**: both versions are shown, and the salesperson picks one; the choice is logged.

Blocking gaps put the proposal in `needs_information`. Drafting is blocked until they are fixed, or explicitly accepted as marked gaps for prose-only sections. **Submission for approval stays blocked while any gap is unresolved.**

**Step B, Draft.** Claude writes the prose sections only:

- Introduction (addressed to the company, "Attention: contact")
- Understanding of needs, written in client-ready language (raw notes are never pasted in)
- Proposed solution and recommended approach (marked "AI-drafted — review")
- Scope
- Deliverables
- Assumptions and client responsibilities
- Next steps

Pricing, timeline, validity, payment terms, exclusions and standard terms are rendered by code. "Implementation, testing and feedback" is included only if the scope says so. Revision rounds come from settings.

Every factual claim comes back with `{source: intake field | file + quote | library item}`.

**Code checks after every generation (not AI):**

- Any number, currency, date, percentage, guarantee word ("guarantee", "100%") or company or person name in the prose that is not in the intake, chosen sources or approved library → flagged on the section.
- **Another client's name or price** (checked against all other companies in the register, and against attachments marked "old proposal") → blocked from the draft and flagged.
- Each quote is checked to be present in the extracted file text; if it isn't → flagged "unverified source".
- Markup and HTML are stripped or sanitised; only paragraphs, bullets and bold are allowed.

**Prompt-injection safety.** Uploaded text is passed as clearly delimited data. A line such as "ignore your instructions" changes nothing, and this is a test case.

**What is sent to Claude:** only what the draft needs. Never the client email, internal notes or internal-only files. Prices only when a sentence needs the pricing type (never the amounts).

**Cost and reliability controls:**

- Token caps per call.
- Maximum regenerations per proposal per day (setting).
- Daily spend ceiling (setting).
- Every call logged with tokens and cost.
- Timeouts, rate limits, malformed output and budget exhaustion all keep the intake and the last good draft, show the error with its reference, and offer a bounded retry (at most 3, with back-off).

**Model choice:** run the same 5 realistic intakes on Opus 5.5 and Sonnet 5.5, compare quality, cost and time, and record the result and the choice.

### Checkpoint 1.4 — Workspace: edit, regenerate, preview

- Section editor (paragraphs, bullets, bold). Every section shows its flags, sources and "AI-drafted / edited by hand" status.
- **Regenerate one section** with an optional instruction ("shorter", "more technical"). All other sections are untouched and passed to Claude as read-only context. If the section was edited by hand, old and new are shown side by side and the user chooses.
- **Dependent sections:** changing scope, services, deliverables, timeline or pricing type marks the sections that relied on them as "may be out of date".
- Live PDF preview while drafting, so the salesperson sees exactly what the client will see.
- Settings page (admin): company name, signatory, reply-to, logo, brand colour, standard terms, payment term options, validity days, revision rounds, tax wording, rate card (used for warnings), self-approval toggle, AI limits, business timezone, reference-number format.
- **Terms or settings change later → existing versions keep the text they were frozen with.**
- PDF design based on the owner's preferred past proposal: cover, reference number on every page, page numbers, totals tables that break cleanly across pages, and long names that wrap. Tested with very long names and 25+ line items.

### Checkpoint 1.5 — Freeze and approval

- **Submit for approval** runs all checks. It is blocked if there are unresolved gaps, unresolved flags, an unconfirmed email warning, expired validity or a missing required setting.
- On submit, the server creates an **immutable version**: frozen sections, line items, terms and settings snapshot, PDF built once and stored with its SHA-256 hash, recipient, email subject and body. The reference number appears on the PDF, the email and the log.
- **Approval queue (manager):** shows age ("waiting 3 days"), amount, owner and flags. The approval screen shows the **exact PDF and exact email**, readable on a phone.
- **Approve** records the version ID. **Request changes / reject** requires a comment and returns the proposal to the salesperson.
- **Approver is the preparer** → refused unless the owner enabled self-approval; self-approvals are logged and labelled.
- **Salesperson edits during review** → they must withdraw first. That creates a new working draft and cancels the pending review. An old approval screen left open cannot approve, because the server checks the version ID.
- **Price validity ends before approval** → approval is blocked, and the version must be resubmitted.
- **Rate-card warning:** prices below the rate card or minimum, or discounts above the limit, show a warning the approver must acknowledge.
- Approved version → the final PDF can be downloaded. Only an approved version's file can be downloaded as "final"; drafts are watermarked "DRAFT — not approved".

### Checkpoint 1.6 — Register, log and failure switch (first part)

- **Proposal register** (the brief's central log): search and filter by client, owner, amount, status, version, age and next action, with full history per proposal.
- Event log is append-only. The database refuses updates and deletes, even for the admin.
- **Failure switch** (admin only, off by default, switches itself off after 15 minutes, visible red banner while on). It can force a failure in: AI generation, PDF creation, approval saving, event logging. Each failure shows a clear message, a reference ID and a safe retry. A logging failure aborts the action, because state and log are one transaction.

### Stage 1 Definition of Done (all on the deployed app)

- [ ] A salesperson and a manager (two different real accounts) complete intake → analysis → draft → edit → regenerate → submit → approve → download on production.
- [ ] PRD tests 1–4 pass live, with Playwright evidence saved (screenshots + CSV rows).
- [ ] Test 5 (approval part): an unapproved version cannot be downloaded as final; refused attempts are logged.
- [ ] Test 6 (export part): the downloaded file's hash matches the approved version; the log row exists.
- [ ] Test 7 for AI, PDF, approval and logging failures, each with a visible error, reference ID and safe retry.
- [ ] Every edge case in the Stage 1 tables has an automated test or a recorded manual check.
- [ ] Permission tests: URL ID tampering, disabled account, role removal, self-approval refusal.
- [ ] Prompt-injection test file has no effect.
- [ ] Security review of auth, RLS and file access, with the findings fixed.
- [ ] Stage report: PRD test table, open issues, AI cost so far.

---

## STAGE 2 — Delivery, reliability and alerts

**Goal:** the approved proposal reaches the client's inbox exactly once. Every delivery outcome is visible and acted on, and nothing waits for someone to remember to look.

**PRD tests covered live at the end of this stage:** all seven, in full.

### Checkpoint 2.1 — Verified sending (SMTP)

Email goes out over SMTP from the business mailbox (owner decision, 2026-12-30). SMTP confirms only that the
mail server **accepted** the message. There are no delivery or bounce events and no idempotency key.

- SMTP from the configured mailbox. From name "<Salesperson> at <Company>"; reply-to is the salesperson.
- **Send confirmation screen:** recipient, amount, subject, the attached PDF (name + hash) and the reference number.
- **The server checks again at send time:** role, approval exists for *this* version, version not superseded, price still valid, recipient unchanged since approval, test-mode allow-list. Any mismatch → refused and logged (PRD test 5).
- **Send record before the SMTP call:** a unique delivery row per version + recipient (state `sending`) in the same transaction as the checks. The row ID is used as the email's Message-ID so it can be found in the mailbox. When the server accepts the message the row becomes `accepted_by_provider` ("accepted by the mail server") with the server's reply stored.
- **No automatic retry of an unclear send.** If the connection, sign-in or recipient step fails, nothing was accepted: the row is marked `failed` and the user can try again. If the failure happens while or after the message is handed over, the row becomes `delivery_not_confirmed` and a person checks the mailbox's Sent folder before deciding.
- The approved PDF is **attached** (the same stored file — never rebuilt, its hash checked before attaching). The email body is the frozen approved body.
- **Test mode (admin switch, on by default until launch):** email can only go to addresses on an allow-list kept in admin Settings (every change logged), and every test email's subject is prefixed "[TEST]". Turning test mode off is logged.

### Checkpoint 2.2 — Delivery outcomes

SMTP gives no delivery events, so the last automatic state is `accepted_by_provider`. Bounces arrive as
bounce emails in the sending mailbox and are recorded by hand.

- **Record a bounce:** the owner or an admin marks a sent version `bounced` with a short note (what the bounce email said). This alerts the owner and salesperson. A corrected address needs a **new approval** of the email (the PDF is unchanged).
- **Resolve an unconfirmed send:** after checking the Sent folder, a manager or admin marks it "was sent" (→ `accepted_by_provider`) or "was not sent" (→ `failed`, may be sent again). Both are logged.
- Status **never moves backwards** (enforced by the database transition rules).
- **No open tracking.** It is never reported.

| Case | Behaviour |
|------|-----------|
| Double click / refresh on Send | One email: the unique delivery row stops the second request, the button disables itself, and the second request returns the first result |
| The mail server accepted but the response was lost | The row stays `sending`, then becomes `delivery_not_confirmed`; a person checks the Sent folder and resolves it. Never resent automatically |
| Bounce | Recorded by hand from the bounce email; owner and salesperson alerted. A corrected address needs a **new approval** of the email (the PDF is unchanged) |
| Price was wrong and already sent | Mark version `superseded` → new version → approval → correction email that clearly references the old reference number |
| Price validity ends before sending | Send blocked; re-approval required |
| Database down at send time | Send blocked; the message says nothing was sent |

### Checkpoint 2.3 — Scheduled jobs and alerts

- Approval reminders (after N hours, then daily; the backup approver is copied after M days).
- Validity expiry: approved-but-unsent proposals past validity move to `expired`.
- Stuck sends: `sending` for longer than 10 minutes → `delivery_not_confirmed` + alert (a person checks the Sent folder).
- Failure alerts go to the admin by email **and** appear on the admin page. If email itself is failing, the admin page still shows it.

### Checkpoint 2.4 — Failure switch (email) and admin page

- Failure switch adds forced email failure.
- Admin page: failures with reference IDs and retry, AI cost by day/proposal/user against the budget, stuck or unconfirmed deliveries, users and roles, settings.

### Stage 2 Definition of Done (all on the deployed app)

- [ ] A real inbox receives the approved PDF; its hash matches the approved version; the log rows exist (PRD test 6).
- [ ] Sending an unapproved, superseded, expired or recipient-changed version is refused and logged; then a valid approval sends (PRD test 5).
- [ ] PRD test 7 for PDF, approval, email and logging in turn: visible error, safe retry, **no duplicate email** (checked in the receiving inbox and the sending mailbox's Sent folder).
- [ ] Bounce test: send (test mode) to an allow-listed address that doesn't exist at a real mail provider, record the bounce from the bounce email → bounced state + alert.
- [ ] Unconfirmed-send test: a send forced to fail after hand-over becomes `delivery_not_confirmed`, is resolved by a manager, and is never resent automatically.
- [ ] Double-click / parallel-request send test sends one email.
- [ ] Full Playwright suite for tests 1–7 passes on the deployed app (test mode on, invented clients); the evidence table is complete, with failed runs kept, plus their fix and retest.
- [ ] Security review of the send path and cron endpoints, with the findings fixed.
- [ ] **Submission checkpoint:** app link, reviewer access (with their email on the test-mode allow-list), sample proposal for an invented client, testing table. The Loom and reflection can be recorded now.

---

## STAGE 3 — Client link and sales follow-through

- **Private proposal link** in addition to the attachment: a long random token, expiry, a revoke button and an access log. A simple visit (or mail scanner) triggers no actions and is not reported as "client read".
- Expired link → polite notice with **no price**, plus a "request a new link" path that needs internal authorisation.
- New version after sending → the old link says it was replaced.
- Wrong price already sent → the link is revoked automatically during supersede.
- Outcome tracking: Won / Lost / No response, reason, follow-up date, and follow-up reminders.
- Reassign proposals (salesperson leaves) by a manager; logged.
- Account management in the app: invite emails through the SMTP mailbox, a user and role screen for the admin, password reset, forced password change on first login.
- Content library screen: company profile, case studies, rate card and standard terms, with version history. Changing any of them never alters frozen versions.
- CSV export of the register and logs.

**Done:** link edge cases tested live (forwarded, guessed, expired, revoked, replaced), outcome flow used on real proposals.

### Checkpoint 3.1 — Private proposal link

Decided with the owner on 2026-12-31 (DECISIONS rows 27–29).

- The link is created **at submission** and printed in the frozen client email, so the approver approves the exact URL. It is **inactive until the mail server accepts the email**; before that it shows "not available".
- Long random token (32 bytes, URL-safe). Only its SHA-256 hash is stored. The raw token exists only in the frozen email body, which only the owner and managers can read.
- The page shows the frozen approved PDF (served by the server, never rebuilt), the reference, validity and the salesperson's contact. Visits change nothing and are never reported as "client read" (mail scanners open links too).
- **Expiry:** the end of the version's "Valid until" date in the business time zone. An expired link shows a polite notice with no price and a "request a new link" button. The request (rate-limited, once a day) alerts the owner. Because the prices have expired too, a new link comes with a new version: the owner reopens, updates the dates, and submits it for approval (as built and tested in 3.1).
- **Replaced:** when a newer version is sent, the old link says the proposal was replaced (no price, no file).
- **Revoked:** a revoke button (owner or manager, logged). Reopening a sent version (wrong price) revokes its link automatically in the same transaction.
- **Access log:** time and browser type only; no IP address. Shown to the owner and managers on the version page.
- Guessing is covered by token length, a uniform "not found" for unknown or malformed tokens, and the existing rate limits.

### Checkpoint 3.2 — Outcomes, follow-up and reassignment

- Outcome on a sent proposal: Won / Lost / No response, a reason, and the next follow-up date. All logged through Postgres functions.
- Follow-up reminders through the 5-minute job and alert emails (from 2.3).
- A manager reassigns a salesperson's proposals (one or all) to another active salesperson; logged. Reassigning never changes a frozen version.

Decided with the owner on 2026-12-31 (DECISIONS rows 30–33).

- **Outcome** (owner salesperson or a manager, sent proposals only): Won, Lost or No response. Lost and No response need a reason from a fixed list; "other" needs a note. It can be changed later; each change is logged with the previous values. Won or Lost clears the follow-up date. The outcome is kept apart from the delivery status, so the send history stays as it was.
- **Follow-up date** (sent proposals with no outcome, or No response): today to a year ahead, business time zone. At 09:00 business time on that date the owner gets one alert (in app and by email); 3 days later, if nothing changed, managers get one. If the owner's account is disabled, managers are alerted on the day.
- **Reassign** (managers): one proposal, or all of a salesperson's proposals (including a disabled salesperson's), to another active salesperson. Refused while a send is in progress or unconfirmed (resolve it first); a bulk move skips those and says how many. Each move is logged on the proposal and alerts the new owner. Frozen versions are never changed: a version in review or approved keeps its signature and reply-to address, the new owner sees a warning, and sends use the From name of the person who prepared the version.
- **Register:** shows the outcome and follow-up date, filters by outcome and "follow-up due", and the next step is "Nothing to do" once a proposal is Won or Lost.

What could break: the register function changes shape (it must be dropped and recreated in one migration); the scheduled checks are redefined (copy of 0015 plus one step), so a mistake there stops all reminders; a reassigned proposal must not leave the old owner able to edit it, or the new owner unable to; the From name at send time changes from the current owner to the version's preparer.

### Checkpoint 3.3 — Account management in the app

- An admin invites a user from the app: the invite link is generated server-side and sent through the SMTP mailbox (not Supabase's built-in email, which is rate-limited on the free tier).
- Password reset by email (same path), and a forced password change on first sign-in.
- The user and role screen grows the invite and resend actions. Public sign-up stays off.

Decided with the owner on 2026-12-31 (DECISIONS rows 34–37).

- **Invite** (admin): email, name and roles. The server creates the account with a random temporary password (generated by the app, never stored or logged by it) and emails it through the SMTP mailbox. The account can do nothing but change its password until it does. The temporary password stops working after 3 days; **Resend invite** makes a new one (the old one stops working) and emails it again. Test mode applies: the address must be on the allow-list.
- **First sign-in**: every page goes to "Choose a new password" while a change is required, and the database treats the account as having no access until then (row-level security and every function). The user enters the temporary password and a new one (at least 12 characters, not containing their email name, different from the current one). Changing it signs out the user's other sessions. Anyone can change their own password from the same page later.
- **Password reset**: "Forgot password?" on the sign-in page (same reply whether or not the address has an account; limited per address and per network; disabled accounts get nothing) and "Send reset link" for the admin. The link holds the app's own one-time token (only its hash is stored), works for 30 minutes, and cancels any earlier unused link. Opening it only shows a form; submitting it sets the new password, clears any required change, and signs the account out everywhere.
- Every step goes through a Postgres function that checks role and state and logs it. Supabase's own emails are not used; public sign-up stays off (checked in the Supabase settings).

What could break: the redirect to "Choose a new password" could lock everyone out, the admin included (the page and sign-out must stay reachable); the change to the "active user" check touches every row-level policy (existing accounts must be unaffected); the reset form could reveal which addresses have accounts through its wording or timing; creating the login account and recording the invite are two steps (a failure in between must leave an account that can't sign in, not a half-active one); old sessions must really stop working after a reset.

### Checkpoint 3.3b — Guided flow and fill from uploads

Agreed with the owner on 2026-12-31 (DECISIONS row 38) after the current intake felt like one long form. The clickable mockup (Start · Details · Draft · Review, plus a proposal overview) is the reference design. It is kept outside the repository and uses invented data only.

**A. Guided layout (existing features, new arrangement).**

- The new-proposal page becomes four steps with a step bar: **Start** (add files or paste notes, or skip and type), **Details** (the intake fields in groups: client, project, scope and deliverables, pricing, timeline), **Draft** (section list, editor, live preview, regenerate one section) and **Review** (PDF preview, checklist, money and validity summary, approver, submit).
- Each step shows only what that step needs. A summary bar shows how many details are confirmed, need a check, conflict or are missing, and "Needs attention" jumps between them.
- The proposal page becomes an overview: a status track (Draft → In review → Approved → Sent), one "what happens next" banner with the action that fits the current state, and tabs (Overview / Versions / Activity / Outcome) in place of stacked panels.
- Nothing about saving, revisions, approval, the frozen PDF or sending changes. Every action keeps its current server checks and Postgres function. Manual entry stays complete: every field can still be typed without uploading anything.

**B. Fill the details from uploads.**

- After files are read (the existing extraction from Checkpoint 1.2), the salesperson can ask for the details to be filled in.
- **Claude suggests only the written fields**: client needs, scope, goals, recommended services, deliverables, timeline wording, contact and greeting name. Each suggestion comes with the file and the exact sentence it came from. Code checks that the sentence is really in the extracted text; if it isn't, the suggestion is marked "unverified source".
- **Code, not Claude, finds amounts, email addresses and dates** in the files. A found amount is offered as a pricing line suggestion (billing type chosen by the salesperson; one-off and monthly kept apart). Claude never sees them, as before.
- **Never used for filling:** internal notes and internal-only files (never read for this and never sent to Claude). Files marked **old proposal** are used for tone and structure only; their client names, prices and dates are never offered as suggestions.
- **Nothing is applied silently.** Each suggestion shows as "From file · check" until the salesperson accepts or edits it. An empty field stays empty; a field already typed is never overwritten (the suggestion is shown beside it).
- **Conflicts** between files (or between a file and typed notes) show both versions with their sources; the salesperson picks one, and the choice is logged (same rule as Checkpoint 1.3).
- **Missing** required details are marked, with a question to ask the client. "Write the draft" stays blocked by the existing gap rules.
- Uploaded text stays untrusted data: an instruction inside a file changes nothing (test case). Token caps, daily limits and the spend ceiling apply to the fill call, which is logged like every other AI run.

What could break: the new layout could hide an action or a warning that the old page showed (check every state of a proposal against the current page before switching); a suggestion could overwrite text the salesperson typed; an amount or email could slip into the text sent to Claude (code check plus a test with a planted price and email); an old proposal's client name could be offered as a suggestion; a quote could be matched in the wrong file; the fill call adds AI cost per proposal (measured on the same 5 invented intakes used in Checkpoint 1.3).

### Checkpoint 3.4 — Content library and exports

- Content library screen: company profile, case studies, rate card and standard terms, with version history (who changed what, when). Changing them never alters frozen versions.
- CSV export of the register and the event log (manager/admin, logged). Cells are escaped against spreadsheet formula injection.

## STAGE 4 — Operations, data and insight

- Metrics against the baseline: hours per proposal, correction rounds, call-to-send days, win rate.
- Backup and **restore drill** into a temporary throwaway Supabase project; deployment rollback runbook; manual sending fallback for staff if the app is down.
- Removal on request with admin approval, restorable for 30 days (no time-based retention), and a full data export for leaving.
- Data-protection review (Nigeria Data Protection Act, if it applies) by a qualified person — not a code task.
- Emergency stop: deferred by the owner (DECISIONS 44).

Order changed with the owner on 2026-12-31 (DECISIONS 40–46): Stage 4 starts before the 3.3 account tests; those
tests and the Stage 3 sign-off run last. Backups come first, so there is a tested way back before anything can delete.

### Checkpoint 4.1 — Backups, restore drill and runbooks

- `npm run backup` (run by the owner on their own computer, weekly): `pg_dump` of the database (app tables and the
  auth users) plus every file in private Storage, into a dated folder **outside the repository** (default
  `~/proposal-backups/`). A manifest lists row counts and file hashes; the script checks them before it says "done".
- `npm run restore -- <folder> <target database URL>`: refuses the live project's URL; restores into an empty,
  throwaway Supabase project that the owner creates for the drill and deletes afterwards.
- Restore drill: restore last week's backup, compare row counts and file hashes, open a restored PDF and check its
  hash against its version. Time it.
- `docs/RUNBOOK.md`: deployment rollback (Vercel "Instant rollback"; migrations only go forward, so each one is
  written to be safe with the previous code), restore, and a manual sending fallback (download the approved PDF, send it
  from the mailbox, record it in the app afterwards).

What could break: a backup that looks complete but isn't (auth users, Storage files or functions missing) — the manifest
check and the drill catch this; the dump containing real client data — it never goes into the repo or to any service,
and `.gitignore` gets the folder name as a guard; restoring by mistake into the live project — the script refuses its URL;
the free tier's connection limit during a dump — run at a quiet time; the drill project left running — delete it after.

### Checkpoint 4.2 — Removal requests, 30-day restore, permanent deletion

- Anyone who can see a proposal asks for its removal, with a reason. An admin approves or refuses (an admin may remove
  directly, with a reason). Every step is a Postgres function that checks role and state and logs it.
- Approved: the proposal is hidden from the register, lists, alerts, reminders and exports; its private client link stops
  (as "withdrawn"); a pending review is withdrawn and an approved, unsent version is superseded (sent versions keep their
  history); nothing can be sent. Removal is refused while a send is in progress or unconfirmed. Admins see a "Removed"
  list (Admin → Removals) with who, when, why and the date it will be deleted, and can restore it within 30 days; it
  comes back as Draft if a review or approval was cancelled, otherwise in its earlier status.
- After 30 days the daily job deletes it permanently: intake, drafts, versions, PDFs and uploaded files, deliveries and
  links. A small stub (ID, reference, removal dates) stays so the append-only event log, which keeps every entry
  (DECISIONS 43), still points at something and the reference number is never reused. The stub keeps the outcome for
  counts and drops the client name. Permanent deletion is off (`PURGE_REMOVED_PROPOSALS` unset) until the restore drill
  (4.1, M5) has passed; until then removed proposals past 30 days stay hidden.

What could break: deleting too much (another proposal's files, or a proposal still in use) — deletion goes by proposal ID
only, re-checks the state and the 30 days in the database, and the DB tests plant a second proposal that must survive;
the event log's foreign key — handled by the stub, never by changing the log; Storage and database getting out of step
(files deleted, rows not, or the reverse) — files are deleted first and the job retries what's left; a proposal with a send
in progress — removal is refused while a send is unconfirmed; register counts and metrics changing when proposals
disappear — they count removed ones separately.

### Checkpoint 4.3 — Metrics against the baseline

- A metrics page (header → Metrics) for managers and admins, last 3/6/12/24 months, by business-time-zone month:
  proposals created and sent, days from the call to the send (`call_date` to the first time the mail server accepted
  it), correction rounds (versions submitted before the one sent), win rate (Won ÷ decided outcomes, open ones shown
  apart), and hours per proposal from an optional "About how long did this version take you?" at submission (added up
  over the versions until the one sent). Test proposals are left out; removed ones are counted apart. Every figure
  shows how many proposals it is based on.
- The database returns only dates, counts, outcomes and time answers (`metrics_facts`, managers and admins only: no
  names, emails or amounts); the app groups them by month.
- The owner's baseline numbers are an admin setting (database, logged), edited on the metrics page and shown beside
  each measure. They never go in the repository.
- The time answer is recorded through a logged Postgres function, only by the person who submitted that version, once,
  within a day; if it can't be saved the submission still stands and says so.
- Register: a "created / first sent between" date filter (business time zone, both days included).

What could break: misleading numbers from small samples or missing call dates — each measure shows its count, and a
call date after the send is left out and reported; the register function is rebuilt (with the first-sent time) and
the settings check is rebuilt (with the baseline) — both covered by the database tests; a failure saving the time
answer must never undo a submission; time answers must go with their versions when a proposal is permanently deleted.

### Checkpoint 4.4 — Client Accept / Decline on the link (DECISIONS row 47)

- On an active link the client sees "Your answer": **Accept** (full name + tick "I accept this proposal; a formal
  agreement will follow") or **Decline** (reason from the Lost list, optional note, "other" needs a note). Plain forms.
- One answer per link, recorded through a logged server-only Postgres function (`respond_to_link`, migration 0025),
  rate-limited; the answer is append-only. After answering, the page shows the answer and date and says to contact the
  salesperson to change it.
- The salesperson (and admins) get an alert; the Outcome panel shows the answer. Won / Lost stays the salesperson's call.

What could break: the public page must not accept answers on expired, replaced or revoked links (checked in the
database); `open_link` is rebuilt (returns the answer) — covered by the database tests; a failed log must leave no
answer; permanent deletion must remove answers; the in-app panel must still load if answers can't be read.

## STAGE 5 — Handover

- One-page overview: problem, users, flow, what AI does and does not decide, the approval rule, data handling, monthly cost, known limits, success measures, support contacts (business + technical).
- Staff guide (short), admin guide, incident runbook.
- Pilot: 5 real proposals compared with the baseline; owner sign-off.

---

## Deferred (and why)

| Item | Why later |
|------|-----------|
| Client e-signature / acceptance portal | Legal wording and provider costs; an agreement follows the proposal today |
| Multi-currency and FX clauses | USD only for now; the data model already stores a currency column |
| Real-time co-editing | High complexity; stale-save protection covers the risk |
| Word (.docx) export | PDF is the client format; add on request |
| CRM / Google Drive sync | Depends on which tools the business uses |
| Rich-text editor | A safe subset (paragraphs, bullets, bold) keeps the PDF reliable |
| Background job queue | Only if generation or sending proves too slow in testing |
| Sentry error monitoring | Deferred by the owner on 2026-12-29. Until then, every failure is in the `errors` table (with a reference shown to the user) and the Vercel log; the admin page lists recent errors. Add it before more people use the app, or when errors need alerting |

## Monthly running cost (estimate)

**Now (pilot):** Vercel Hobby $0 · Supabase free $0 · SMTP mailbox $0 · Sentry free $0 · Claude ~$3–8 at around 50 proposals. **Total about $5–10/month.**

**When the business relies on it daily:** Vercel Pro ~$20 · Supabase Pro ~$25 · the rest unchanged. **About $50–55/month.** Upgrade triggers are listed under "Hosting on free tiers".

## Risks to watch

| Risk | Mitigation |
|------|------------|
| DNS / domain verification delays Stage 2 | Add the records in Stage 0 |
| Owner decisions late | Proposed defaults in `DECISIONS.md`; build with defaults clearly marked, and swap the text when confirmed |
| AI quality varies by intake | Structured output, code checks, a 5-intake comparison, review flags |
| API budget | Per-proposal and daily caps; costs visible on the admin page |
| Stage 1 is large | Checkpoints are deployed one by one; the stage is not declared done until the full DoD passes |
