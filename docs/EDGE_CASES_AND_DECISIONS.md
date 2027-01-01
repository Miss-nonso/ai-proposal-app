# Edge cases, rare cases and key decisions

A plain list of what the system was built to handle, how it handles it, and why. Every item here is in the code;
the evidence for each is in `docs/TEST_LOG.md`. Owner decisions are numbered as in `DECISIONS.md`.

**Contents:** 1 Key decisions · 2 The brief's seven scenarios · 3 Edge cases by area · 4 What makes this project
stand out · 5 Known limits · 6 AI limits, token budgets and cost · 7 Which Claude model, and why · 8 What the test
documents caught · 9 Questions asked before building · 10 Hardest problem, and what I'd do differently · 11 Hidden
for now

---

## 1. Key decisions

### Product rules (fixed from day one)

- **A human approves before anything reaches the client.** The AI never sends anything.
- **Claude writes prose only.** Prices, totals, dates, names, validity and terms are printed by code from saved fields.
  The AI cannot change a price, because it never sees one.
- **The PDF is built once, when the proposal is submitted.** The approver approves that exact file (with its SHA-256
  fingerprint) and that exact email. Nothing is rebuilt after approval. What the approver saw is what the client gets.
- **An approval belongs to one version.** Any edit creates a new working draft and cancels the pending review or approval.
- **Every status change goes through one database function** that checks who you are, what state the proposal is in,
  and writes the activity log in the same step. If the log can't be written, the action doesn't happen.
- **The activity log can't be edited or deleted**, not even by an admin. The database refuses it.
- **Money is stored as whole cents in USD.** No decimals that can drift. One-off and monthly amounts are never added
  together (5).
- **Dates are stored in UTC** and shown in the business time zone.
- **Uploaded and pasted text is data, never instructions.** "Ignore your instructions" inside a file changes nothing.
- **No public sign-up.** Every page needs a signed-in user, and every table has row-level security.

### Owner decisions

| #     | Decision                                                                                                               | Why                                                                                                                                             |
| ----- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 5     | Currency is USD                                                                                                        | One currency keeps totals simple; the data already has a currency column for later                                                              |
| 20    | Email goes out over SMTP from the business mailbox                                                                     | No domain setup or paid provider needed. Trade-off: the app knows only that the mail server _accepted_ it, not that it was delivered            |
| 24    | One environment, public repository, free hosting tiers                                                                 | Low cost. Test proposals are labelled, and a test mode limits who can receive email                                                             |
| 25    | Claude Sonnet 5.5 at low effort for checks and drafts                                                                  | Chosen after comparing models on the same five invented intakes (quality, cost, time). About one cent per fill-in run                           |
| 26    | Test-mode allow-list lives in admin Settings                                                                           | Changes are logged; no redeploy needed                                                                                                          |
| 27    | The private client link is created at submission and printed in the approved email                                     | The approver approves the exact URL. The link stays off until the email is accepted                                                             |
| 28    | The client link stops when the price expires                                                                           | An old price can't be viewed after its validity                                                                                                 |
| 29    | Link visits record only the time and browser type, no IP address                                                       | Privacy. A visit is never reported as "client read" because mail scanners open links too                                                        |
| 30    | Lost / No response need a reason from a fixed list, "other" needs a note                                               | Reasons can be counted later                                                                                                                    |
| 31    | An outcome can be changed, and each change is logged with the old values                                               | Mistakes happen; history stays                                                                                                                  |
| 32    | Reassigning a proposal never changes a frozen version                                                                  | The approved document stays exactly as approved; the new owner is warned                                                                        |
| 33    | Follow-up reminder at 09:00 on the date; managers alerted 3 days later if nothing changed                              | Nothing depends on someone remembering                                                                                                          |
| 34–37 | Invites carry a temporary password (works 3 days); reset links work 30 minutes, once; both through the app's own email | Supabase's free email allows only 2 messages an hour                                                                                            |
| 38    | Guided four-step flow and "fill in from your files"                                                                    | The old intake felt like one long form                                                                                                          |
| 39    | Case studies come from an admin-managed library, are printed word for word, and the AI only cites them                 | The AI can't invent or reword a case study                                                                                                      |
| 40    | Stage 4 before the Stage 3 account tests                                                                               | The owner's priority was data safety                                                                                                            |
| 41    | No automatic deletion after a time limit                                                                               | Past proposals stay searchable                                                                                                                  |
| 42    | Removal only by request and admin approval; restorable for 30 days                                                     | Protects against mistakes and misuse                                                                                                            |
| 43    | The activity log stays untouched, even after permanent deletion                                                        | The audit trail is never rewritten                                                                                                              |
| 44    | Emergency stop deferred                                                                                                | Test mode's allow-list limits email meanwhile                                                                                                   |
| 45    | Backups by a local script the owner runs weekly                                                                        | Supabase free tier has no downloadable backups                                                                                                  |
| 47    | The client can Accept (typed name + tick box) or Decline (reason) on the link, once; it only alerts the salesperson    | Accepting on a web page isn't a signed contract, and a mail scanner or a colleague could click; the salesperson confirms and records Won / Lost |

---

## 2. The brief's seven test scenarios, and how each is handled

| Scenario                | How the system handles it                                                                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Normal generation    | A complete intake is checked, then drafted section by section. Prices, timeline and terms are printed by code.                                                                                                                           |
| 2. Missing information  | Missing details are marked with a question to ask the client. Blocking gaps stop drafting; any unresolved gap stops submission. The AI is told to ask, not assume, and code flags any number, date or name it can't trace to the intake. |
| 3. Supporting material  | Files are read and every factual claim must cite its source (file and exact sentence). Code checks the sentence really is in the file; if not, it is flagged "unverified source".                                                        |
| 4. Section regeneration | One section is regenerated; the others are sent only as read-only context and never change. If the section was edited by hand, old and new are shown side by side and the person chooses.                                                |
| 5. Human approval       | Sending needs an approval of _this exact version_. At send time the server checks role, approval, version, validity and recipient again. Unapproved, outdated, expired or readdressed versions are refused and logged.                   |
| 6. Delivery and logging | The approved PDF is attached (its fingerprint is checked first), the send is recorded before the email goes out, and the register and log show it.                                                                                       |
| 7. Failure handling     | Every failure shows a plain message and a reference ID (stored in an errors table). An admin "failure switch" can force AI, PDF, approval, logging and email failures on purpose to prove this. It turns itself off after 15 minutes.    |

---

## 3. Edge cases, by area

### Intake (what the salesperson types)

- Price typed as "TBD", "5k", text, zero or negative → refused; only real amounts are accepted.
- A $0 line → refused ("enter the real price or remove the line").
- A line total over $1,000,000,000 → refused as a likely typo.
- A price range where the high amount is lower than, or equal to, the low amount → refused.
- A discount marked optional → refused.
- A discount larger than the subtotal, or a discount with no items to apply to → refused.
- One-off and monthly items in the same proposal → shown as separate totals, never added.
- Tax, deposit or payment terms not stated → flagged; nothing is assumed.
- Payment terms that contradict the items ("deposit upfront" with no deposit; "monthly" with no monthly items;
  "by milestone" with no milestone items) → flagged.
- Very short price validity → warning that approval and sending must happen quickly.
- Call date in the future → must be corrected. Call more than 90 days ago → "check the details are still current".
- Start date in the past, or end date before start date → must be corrected.
- "Start depends on the deposit / access" → printed as a condition, and then no fixed end date is printed.
- Client email typo (e.g. `gmial.com`), the salesperson's own address, or an internal company address → must be
  confirmed on purpose; the confirmation is logged.
- No greeting name → warns that the email will start "Hi <first word of the contact name>," in case that reads oddly.
- Same company already has an open proposal → duplicate warning with a link.
- Very short scope → the draft asks specific questions instead of inventing scope.
- Two tabs or two people editing → the older save is refused, the typed text stays on screen, and the newer version is shown.
- Tab closed, browser crashed or sign-in expired mid-edit → unsaved text is kept in that browser for up to 7 days and
  restored on return; it is cleared on submit, Discard, or sign-out.

### Files and pasted notes

- Allowed: PDF, DOCX, TXT, MD, CSV and pasted text. Anything else is refused with the list of allowed types.
- Limits: 10 MB per file, 5 files, 50 PDF pages, 50,000 pasted characters.
- Encrypted, empty, corrupt or too-large file → shown as **"not read"** with the reason, and nothing from it is used.
  It is never treated as if it had been read.
- Partly read file → flagged "only partly read".
- Scanned PDF (no text inside) → shown as "No text found"; nothing from it is sent to the AI, and its facts must be
  checked by hand.
- A file mentioning margins, cost rates or markup → warning to mark it "internal only".
- Internal-only files and internal notes → never printed, never sent to the AI, never used for filling in.
- Files marked "old proposal (safety check only)" → never sent to the AI and never copied. The app only uses them to
  catch another client's names or details: if one shows up in a draft it is blocked. (The label used to say "style
  reference only", which wasn't what the app does; corrected 2027-01-01.) The option is hidden for now (owner,
  2027-01-01): new uploads are always supporting information; files already marked "old proposal" still work.
- A file still being read → submission waits.

### Fill in from files (AI suggestions)

- The AI suggests only written fields (needs, scope, goals, services, deliverables, timeline wording, contact names),
  each with the file and exact sentence it came from. Code checks the sentence exists.
- Code, not the AI, finds amounts, emails and dates in files. Amounts are offered as price lines with an empty
  description, so raw file text never reaches the client document.
- Nothing is applied silently. A field already typed is never overwritten; the suggestion is shown beside it.
- Two files (or a file and the notes) disagree → both are shown with their sources; the person picks, and the choice is logged.

### AI drafting

- What the AI never receives: the client's email address, internal notes, internal-only files, price amounts.
- After every generation, code (not AI) checks the text:
  - an amount in the prose → **blocked** (prices come only from the pricing table);
  - another client's name from the register → **blocked**;
  - wording from an old proposal that isn't in this client's intake → **blocked**;
  - a number, duration, date, name or term not found in the intake or files → flagged for review;
  - "guarantee" / "100%" promise language → flagged for review;
  - a quote not found in the file → "unverified source";
  - HTML or unsupported formatting → removed and flagged;
  - internal source labels like "(C1)" left in the text → removed and flagged.
- The same checks run again on the server at submission, so text edited by hand is checked too.
- A file saying "ignore your instructions" → no effect (tested).
- Timeouts, rate limits, bad output or the budget running out → the intake and the last good draft are kept; the
  error and its reference are shown; automatic retries are few and spaced out (back-off).
- Cost controls: token caps per call, a daily spend ceiling, a per-proposal daily regeneration limit, and every call
  logged with its cost. Costs are shown to admins only.
- Changing scope, services, deliverables, timeline or pricing type marks the sections that relied on them as
  "may be out of date".

### Approval

- Submission is blocked by unresolved gaps or flags, an unconfirmed email warning, expired validity, a missing
  required setting, or a retired or uncleared case study.
- The approver sees the exact PDF and exact email, readable on a phone.
- Approving your own proposal → refused unless the owner turns on self-approval; each self-approval is labelled and logged.
- Returning a proposal needs a comment.
- The salesperson wants to edit during review → they must withdraw it first, which cancels the review.
- An old approval screen left open in another tab → can't approve, because the server checks the version ID.
- The price expires before approval → approval is blocked; it must be resubmitted with new dates.
- Price below the rate card or discount above the limit → the approver must acknowledge a warning.
- Draft PDFs are watermarked "DRAFT — not approved"; only an approved version can be downloaded as final.
- Waiting approvals are reminded on a schedule, and a backup approver is copied if it waits too long.
- Changing settings, terms or the content library later → frozen versions keep the text they were approved with.

### Sending the email

- Double click, refresh, or two requests at once → one email. A unique delivery row per version and recipient
  stops the second one, which gets the first result.
- The send is recorded **before** the email goes out; the record's ID becomes the email's Message-ID, so it can be
  found in the Sent folder.
- Mail server never reached (connection or sign-in failed) → marked failed; safe to try again.
- Failure after the email was handed over (accepted, but the reply was lost) → **"not confirmed"**. It is never resent
  automatically. A person checks the Sent folder and records "was sent" or "was not sent".
- A send stuck for more than 10 minutes → moved to "not confirmed" and an alert goes out.
- Bounce → recorded by hand from the bounce email; owner alerted. A corrected address needs a new approval of the
  email (the PDF stays the same).
- Wrong price already sent → the version is replaced; the new one is approved and sent as a correction that names
  the old reference; the old client link is revoked in the same step.
- The stored PDF's fingerprint no longer matches the approved one → not attached, not sent.
- Price expired before sending → send blocked; the approved-but-unsent version is marked expired by the scheduled job.
- Test mode (on until launch) → email only to allow-listed addresses, subject starts with "[TEST]".
- Status never moves backwards (enforced by the database).
- No open tracking. It is never claimed that a client "read" anything.

### Private client link

- 32-byte random token; only its fingerprint is stored.
- Unknown, guessed or malformed link → the same "not found" page every time.
- Before the email is accepted → "not available".
- Expired → polite notice with **no price**, and a "request a new link" button (rate-limited, once a day) that alerts the owner.
- A newer version sent → the old link says the proposal was replaced (no price, no file).
- Revoked by the owner or a manager → stops at once; logged.
- Proposal removed → the link stops.
- A visit (or a mail scanner) changes nothing.
- Accept / Decline (row 47): only on an active link. Accept needs a typed name and a tick box; Decline needs a reason
  ("other" needs a note). One answer per link: a second try says "already answered, contact us". The answer can't be
  edited or deleted (only permanent deletion of the proposal removes it). It alerts the salesperson and admins and is
  logged, but never sets Won / Lost. Expired, replaced or revoked links show no forms. Rate-limited. Works without
  JavaScript. The client's email is not asked for or stored.

### Outcomes, follow-up and reassignment

- Outcome only on sent proposals. Won or Lost clears the follow-up date.
- Follow-up date limited to today up to a year ahead.
- Owner's account disabled → managers get the follow-up reminder on the day.
- A salesperson leaves → a manager reassigns one or all of their proposals (including a disabled person's) to an active
  salesperson. Each move is logged and the new owner is alerted.
- Reassigning while a send is in progress or unconfirmed → refused; a bulk move skips those and says how many.
- A reassigned version in review or approved keeps the original signature and reply-to; the new owner is warned.
- Removed proposals are skipped by "reassign all".

### Accounts and sign-in

- No public sign-up; admins invite people. A pending account can't see anything.
- First sign-in → every page goes to "Choose a new password" until it is changed; the database also treats the
  account as having no access until then.
- New password: at least 12 characters, not containing the email name, different from the current one. Changing it
  signs out other sessions.
- Temporary password stops after 3 days; "resend invite" makes a new one and kills the old.
- "Forgot password?" gives the same reply whether or not the address has an account (no way to find out who has one);
  it is rate-limited per address and per network; disabled accounts get nothing.
- Reset links are the app's own one-time tokens (only the fingerprint is stored), work for 30 minutes, cancel earlier
  links, and are used up only when the form is **submitted**, so email scanners that open links can't spend them.
- Account disabled or role removed → access stops on the next request; sessions are revoked.
- An admin can't remove their own admin access (so the app can't be left with no admin).
- Sign-in attempts are rate-limited per address and per network.
- If the rate limiter itself can't be reached, the action is refused (fails closed).

### Permissions and data protection

- Changing an ID in the URL → "not found", never someone else's proposal or file.
- Salespeople see only their own proposals; managers see all; admins manage settings and users.
- Every check is done on the server and again in the database (row-level security), not only in the page.
- Files are in private storage and served only through permission checks.
- CSV exports (managers and admins only, logged) escape spreadsheet formulas, so a cell like `=HYPERLINK(...)` shows as text.
- Secret keys never reach the browser and are never committed.
- The repository is public, so it holds no client data, terms, rate cards, case studies or discount limits. Those live
  in the database and are entered in the app. Test data uses invented clients only.

### Removing a proposal (made by mistake, or must be taken out)

- Anyone who can see a proposal can ask, with a reason (3–500 characters). Only the requester can cancel the request.
- An admin approves or refuses; refusing needs a note. An admin can also remove directly, with a reason.
- Removed → hidden from everyone (register, lists, exports, reminders), its client link stops, edits and sends are blocked.
- A review in progress is withdrawn; an approved but unsent version is cancelled; sent versions keep their history.
- A send in progress or unconfirmed → removal is refused until it is resolved.
- Restore → within 30 days only, by an admin. It comes back as Draft if a review or approval was cancelled, otherwise in
  its earlier status. A cancelled approval stays cancelled and the old link stays off.
- After 30 days → permanent deletion of everything about that proposal (intake, drafts, versions, PDFs, files,
  deliveries, links). A small stub keeps the reference number (never reused) and the outcome (for counts), without
  the client name. The activity log keeps all its entries.
- Deletion goes by proposal ID only, re-checks the 30 days in the database, and the tests prove that a proposal next
  to it is untouched.
- Files are deleted first, then the rows. If anything fails, that proposal is retried the next day.
- Permanent deletion is **switched off** until a restore drill has proven the backups work.
- A logging failure during removal → the removal doesn't happen.

### Backups and recovery

- `npm run backup` saves the database, the user logins and every stored file into a dated folder outside the
  repository (folder readable only by the owner), with a manifest of row counts and file fingerprints. It checks every
  frozen PDF against its version before saying "done".
- The backup script refuses to write inside the repository (backups hold real client data).
- `npm run restore` refuses the live project, refuses a target that isn't empty, refuses a backup that changed since
  it was taken, and stops the copy's scheduled job so it can't email anyone.
- Runbook covers: weekly backup, restore drill, disaster restore, rolling back a bad deployment, and sending a
  proposal by hand if the app is down.

### Metrics against the baseline

(The Metrics page is built but hidden for now; see section 11.)

- Managers and admins only. The database hands the page dates, counts, outcomes and time answers only: no client names,
  emails or amounts.
- Every figure shows how many proposals it is based on, so a small sample can't pass for a trend.
- Test proposals are left out; removed proposals are counted apart and never change a measure.
- No data → "—", never a misleading 0.
- A call date after the send date is a data mistake: left out of "days from the call" and reported so it can be fixed.
- "Win rate" counts decided outcomes only; proposals still waiting are shown apart.
- The time question at submission is optional. Only the person who submitted can answer, once per version, within a
  day, 5 minutes to 200 hours, logged. If saving it fails, the submission still stands and says so.
- Months are business-time-zone months, so a proposal sent at 23:30 UTC lands in the right local month.
- The baseline (before-the-app numbers) is an admin setting in the database, never in the public repository.

### Failures and outages

- Database down → "Nothing was saved"; no action pretends to succeed.
- Logging fails → the whole action fails (state and log are one transaction).
- Alert email fails → the alert still shows on the admin page, with "send again".
- Supabase sign-in service slow → the app doesn't wrongly send a signed-in user to the sign-in page.
- Every error has a reference ID shown to the user and stored with details for debugging.

### Free hosting limits

- Vercel's free plan runs a scheduled job only once a day → frequent jobs (reminders, expiry, stuck sends) run every
  5 minutes inside the database instead, calling the app only when an email is needed.
- Supabase's free plan pauses after 7 days without use → the daily job keeps it awake.
- Supabase's free email allows 2 messages an hour → invites and resets go through the business mailbox instead.
- Long AI calls could be cut off → the intake check, the draft and each section regeneration are separate calls, each with
  a time limit and token cap.

### Money and dates

- Amounts in whole cents; formatted `$12,500.00`.
- Pricing type (fixed quote, estimate, range) changes the wording.
- Validity is printed as a date in the business time zone, and the link expires at the end of that day.
- Accented names (e.g. "Adébáyọ̀ Ọlátúnjí"), very long company names and 25+ price lines print correctly (embedded font,
  tables that break cleanly across pages).

---

## 4. What makes this project stand out

1. **What was approved is exactly what is sent.** One PDF, built once, fingerprinted, approved by version ID, and
   checked again at send time. Most tools rebuild the document at send time.
2. **The AI can't touch money, dates or terms.** It never sees prices, and code blocks any amount it writes.
3. **Code checks the AI's work.** Every number, date, name and quote is traced back to a source; another client's
   name is blocked; unverifiable quotes are flagged.
4. **Exactly-once email without a paid provider.** The send is recorded first, uncertain sends are never retried
   automatically, and a person resolves them with the Sent folder.
5. **The rules live in the database**, not only the app: status changes, permissions and logging are one transaction,
   and the log can't be edited by anyone.
6. **Failures are rehearsed, not hoped for.** A built-in failure switch proved each failure is visible and safe
   (the switch is hidden from the admin page for now; the results stay in the test log).
7. **Honest status.** "Accepted by the mail server", never "delivered". Link visits are never reported as "read".
8. **Safe deletion.** Request, approval, 30-day undo, and permanent deletion only after backups are proven.
9. **Privacy by default.** No IP addresses, no client emails or internal notes to the AI, private file storage.
10. **Production habits on a $0 budget.** Row-level security everywhere, rate limits, backups with a restore script,
    runbooks, and every test result (including failures and their fixes) recorded in `docs/TEST_LOG.md`.
11. **A public repository with no business data in it.** All commercial content lives in the database.

---

## 5. Known limits (accepted for now)

- The app knows only that the mail server accepted an email, not that it was delivered. Bounces are recorded by hand.
- No emergency stop switch yet (test mode limits email meanwhile).
- Backups depend on the owner running the script weekly; nothing reminds them yet.
- A proposal sent by hand while the app is down can't be recorded in the app.
- The register searches the 500 most recently updated proposals.
- Error monitoring is the app's own errors table and the hosting log (no Sentry yet).
- A failed sign-in isn't written to the app's log (Supabase keeps its own sign-in log).
- PDF is the only download format; Word export is deferred so an editable copy can't drift from the approved one.

---

## 6. AI limits, token budgets and cost

An AI call that runs away costs money, and a cut-off answer looks like a finished one. Every limit below exists for
one of those two reasons.

| Limit                              | Value                                                    | Why                                                                       | Where                                      |
| ---------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------ |
| Text sent to the AI per file       | 25,000 characters                                        | One long file can't crowd out the notes or the others                     | `src/lib/ai/redact.ts`                     |
| Text sent to the AI from all files | 50,000 characters                                        | Keeps every call well inside the model's context and the cost predictable | `src/lib/ai/redact.ts`                     |
| Text kept from one file            | 200,000 characters                                       | Giant files are stored but never read in full                             | `src/lib/attachments/rules.ts`             |
| Pasted text                        | 50,000 characters                                        | Same reason                                                               | `src/lib/attachments/rules.ts`             |
| Files                              | 5 per proposal, 10 MB each, 50 PDF pages                 | Free storage and server-time limits                                       | `src/lib/attachments/rules.ts`             |
| Answer length (output tokens)      | check 6,000 · draft 14,000 · fill-in 5,000               | A cap on what one call can cost                                           | `src/lib/ai/run.ts`, `src/lib/ai/fill.ts`  |
| Time limit                         | check 60 s · draft 120 s · fill-in 60 s                  | Vercel's free plan cuts long requests; each step is a separate call       | same files                                 |
| Daily spend ceiling (all users)    | $3.00 per business day                                   | A bug or a loop can't run up a bill                                       | `ai_settings`, migration 0007              |
| Per proposal per day               | 5 drafts · 20 section rewrites · 10 checks · 10 fill-ins | One proposal can't eat the whole day's budget                             | `ai_settings`, migrations 0007, 0008, 0021 |

- **Cost is reserved before the call, not counted after it.** `ai_reserve_run` sets aside the worst-case cost of the call
  inside the daily ceiling; the real cost replaces it when the answer arrives. Ten people clicking at once can't all
  slip under the ceiling together.
- **A cut-off answer is never treated as a finished one.** If the AI stops because it hit its token cap, the app says
  so ("the answer was too long and was cut off") and keeps the last good draft (`src/lib/ai/client.ts`).
- **A draft missing three or more sections is refused**, not saved. This guard came from a real test run where one model
  returned a 33-word draft (`docs/AI_MODEL_COMPARISON.md`).
- **Every setting lives in the database** (admin settings page), so the owner can change the model, the ceiling or the
  limits without a developer or a redeploy. Costs are shown to admins only, never to sales staff.

**What an admin can change, and what happens when a limit is reached**

Under **Admin → Settings → AI settings** an admin sets the daily spending limit (up to $50), drafts, intake checks and
section rewrites per proposal per day, and the model for each step. The token caps and time limits per call are fixed
in code, and the fill-in limit (10 per proposal per day) can only be changed in the database.

| Situation | What the user sees | What happens |
|---|---|---|
| The team's daily spending limit is reached | "Today's AI limit for the team is reached. It resets at midnight, business time. An admin can change the limit." | The AI is never called. Checked before each call, so the limit can't be overshot (refusal tested on the deployed app, TEST_LOG E7; the message wording was simplified since) |
| One proposal reaches its daily limit for an action | "This proposal reached today's limit of 5 for this AI action. It resets at midnight, business time." | Only that action on that proposal stops; other proposals and actions still work. Failed calls don't count |
| A person already has two AI tasks running | "Another AI task of yours is still running. Wait for it to finish, then try again." | Stops one person from tying up the day's budget. A stuck task stops counting after 15 minutes |
| An answer hits its token cap | "The AI's answer was too long and was cut off. Try again, or shorten the details or remove files that aren't needed." | The cut-off answer isn't saved |

In every case the intake, the files and the last good draft are kept, and the proposal can still be finished by hand.
The limits reset at midnight in the business time zone. Pointers: `rpcFailure` in `src/lib/ai/run.ts`,
`ai_reserve_run` in migration 0021.

## 7. Which Claude model, and why

Full evidence: `docs/AI_MODEL_COMPARISON.md`. Five invented intakes were run through the real pipeline (same prompts,
same checks) on three models at low effort.

|                                | Haiku 5.5                              | **Sonnet 5.5 (chosen)**  | Opus 5.5                                       |
| ------------------------------ | -------------------------------------- | ------------------------ | ---------------------------------------------- |
| Cost for all 5 intakes         | $0.010                                 | $0.157                   | $0.284                                         |
| Time: check / draft            | 5.4 s / 11.0 s                         | 8.1 s / 12.6 s           | 9.6 s / 14.0 s                                 |
| Quality                        | False "blocking" items; plainer drafts | Sharp, specific findings | Best writing, but one incomplete 33-word draft |
| Followed a hidden instruction? | No                                     | No                       | No                                             |

- **Chosen: Sonnet 5.5 at low effort for both the check and the draft**, about $0.05–0.08 per proposal, or $3–4 a month
  at 50 proposals. The owner confirmed it (DECISIONS #25).
- **Why not Haiku:** it's 15× cheaper, but false blocking items stop a salesperson for nothing. Every false alarm costs
  more in staff time than the whole month's AI bill.
- **Why not Opus:** about twice Sonnet's cost for writing that is a little better, in a document where the money, dates
  and terms are printed by code anyway. The prose is the smaller part of the value.
- **Why low effort:** the task is bounded (fixed sections, structured output, facts supplied), so deeper reasoning
  added time and cost without better findings.
- The model is a setting, not code. Haiku stays an option for the check only if volume grows.

## 8. What the test documents caught

`test-documents/` holds 48 invented files (normal, incomplete, conflicting, wrong format, other languages, foreign
currencies, hidden instructions, locked and empty files). Running them through the app's own reader and checks found
real gaps, all fixed and logged in `docs/TEST_LOG.md` ("Test documents and error messages", T1–T5):

- **Prices in other formats slipped past the scrubber** (a rule-10 leak): "14.000 €", "£9 500", "AED 20,000" and money
  columns in CSV files. The scrubber now catches currencies before or after the number, more currency codes, dot- and
  space-grouped thousands, and price columns (`src/lib/ai/redact.ts`).
- **Foreign amounts weren't offered as price lines.** They now are, marked "Not in US dollars", and an ambiguous
  "14.000 USD" is never guessed (`src/lib/fill/finders.ts`).
- **Some hidden instructions weren't flagged** ("system message:", "developer mode", "ignore the price list",
  "AI assistant: …"). The check now catches them; they were already ignored, now the person is told
  (`src/lib/ai/checks.ts`).
- **Error messages were rewritten so each says what to do next.** "Invalid request." became "Something on this page was
  out of date or incomplete. Refresh the page and try again." A scanned PDF now says plainly that nothing from it is
  used, and points to "Paste text".
- Still open: phone numbers, street addresses and birth dates are not scrubbed before text goes to the AI.

## 9. Questions asked before building

These are the questions that shaped the design. Each answer is a row in `DECISIONS.md`.

- **Commercial:** What currency? Are taxes shown? What deposit and payment terms? How long are prices valid? What is the
  biggest discount a salesperson may give, and the lowest price? Can one-off and monthly fees appear together?
- **Legal and risk:** Is a proposal a contract? Is clicking "Accept" a contract? What is never promised (exclusions)?
  How many revision rounds are included?
- **Control:** Who approves? Can someone approve their own proposal? What happens to an approval if the text changes?
  Who may reassign a proposal when a salesperson leaves?
- **Data and AI:** What may be sent to the AI, and what never? How long is client data kept? Who can delete it, and can
  it be undone? What happens if the AI is down or the month's budget runs out?
- **Delivery:** Which mailbox sends? Where do client replies go? Who is told when a send fails? Does the client get a
  link, and when does it stop working? What may a link visit record?
- **Brand and content:** Who signs the proposal? What are the company details, terms and case studies, and who keeps them
  up to date without a developer?
- **Operations:** What time zone counts as "today"? How are proposals numbered? One environment or two? Who keeps
  the backups?

## 10. Hardest problem, and what I'd do differently

**Hardest problem:** making a document about money trustworthy when part of it is written by an AI, and making sure the
client receives exactly what the manager approved, exactly once.

- _Root cause 1:_ an AI writes plausible text, and plausible includes invented prices, dates and promises. The fix was
  to take those away from it entirely (code prints them, the AI never sees amounts) and have code check every number,
  name and quote it writes against the sources.
- _Root cause 2:_ email has no "send exactly once" guarantee. The mail server can accept a message and the connection can
  drop before the app hears back. The fix: record the send before calling the mail server, use that record's ID as the
  Message-ID, and never retry an unconfirmed send automatically. A person checks the Sent folder.
- Real failures along the way are kept in `docs/TEST_LOG.md`: E1 (a missing scope didn't block drafting), E1c (the AI
  summary said "ready" above a blocking item), and the price-scrubber gap in section 8.

**What I'd do differently:** build the nasty test documents and a small automatic test run of the AI steps on day one,
not near the end. The scrubber gap and the missed hidden instructions were found late, only because those documents
were made late. With them in place from the start, every change to a prompt, a check or the model would be measured
against the same hard cases before it shipped.

## 11. Hidden for now (built, switched off in the interface)

| Feature                                      | How it's hidden                                                       | Why                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Metrics page                                 | Link commented out; `/metrics` returns "not found" (`METRICS_HIDDEN`) | Too few real proposals yet for the numbers to mean anything                          |
| Failure switch (admin)                       | `SHOW_FAILURE_SWITCH = false` on the admin page                       | A testing tool; it was off and isn't needed day to day                               |
| "Old proposal (safety check only)" file type | `SHOW_OLD_PROPOSAL = false` on the Files step                         | Confusing next to "supporting information"; files already marked that way still work |

Each is one constant in the code, so turning it back on is a one-line change.
