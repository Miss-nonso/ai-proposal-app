# Business Decisions

Each row has a **proposed default** that the app will be built with until the owner confirms or changes it. Fill in "Agreed" and "By / date" during the owner meeting. Anything still marked *Proposed* is shown as a placeholder in Settings and flagged on the admin page.

> **This repository is public.** Keep this file as a template. Write the owner's real commercial answers (discount limits, minimum prices, rates, terms) into the app's Settings or a private document, never here.

| # | Question | Proposed default | Agreed | By / date |
|---|----------|------------------|--------|-----------|
| 1 | Which company is this for? Legal name, trading name, address, website | Set once in Settings; no default name is printed | *Proposed* | |
| 2 | Who signs the proposal? | The salesperson who owns it, with name and title, under the company name | *Proposed* | |
| 3 | Who approves, and who covers when they are away? | One named manager plus one backup manager | *Proposed* | |
| 4 | Can someone approve their own proposal? | No. Allowed only if the owner turns on the "self-approval" setting; each self-approval is labelled and logged | *Proposed* | |
| 5 | Currency | **USD** — confirmed 2026-12-29 | USD | User, 2026-12-29 |
| 6 | How long is a price valid? | 30 days from the issue date; "Valid until [date]" is printed | *Proposed* | |
| 7 | Are taxes included? (VAT, sales tax, withholding) | "Prices exclude applicable taxes" unless finance confirms otherwise | *Proposed* | |
| 8 | Payment terms and deposit | Options: 50% deposit / 50% on delivery; 100% upfront; monthly in advance; milestone-based. Invoices due in 14 days | *Proposed* | |
| 9 | Maximum discount / minimum price | Prices below the rate card or discounts over 15% show the approver a warning they must acknowledge | *Proposed* | |
| 10 | Is the proposal a contract? | No. "A formal agreement will follow acceptance of this proposal." | *Proposed* | |
| 11 | How many revision rounds are included? | Two rounds per deliverable; further changes go through a change request | *Proposed* | |
| 12 | Standard exclusions and client responsibilities | Approved standard text from the owner (to be supplied); timely access, feedback within 5 business days, one point of contact | *Proposed* | |
| 13 | What may be sent to Claude? | Only the content the draft needs. Never the client email, internal notes, internal-only files or price amounts | *Proposed* | |
| 14 | Data protection | Check obligations under the Nigeria Data Protection Act 2023 (if it applies) with a qualified person | *Proposed* | |
| 15 | How long are files and records kept? | 3 years for sent proposals; 12 months for unsent drafts; deletion on request | Kept with no time limit, so past proposals can be looked up with the register filters. Removal only by request and admin approval (row 42) | User, 2026-12-31 |
| 16 | Where do client replies go? | Reply-to is the salesperson's email | *Proposed* | |
| 17 | What if the salesperson leaves? | A manager can reassign their proposals (Stage 3); access is disabled at once | *Proposed* | |
| 18 | Business timezone | Africa/Lagos | *Proposed* | |
| 19 | Proposal reference format | `PRO-2026-0001` (year + running number) | *Proposed* | |
| 20 | Sending domain and from-address | SMTP from the business mailbox (no domain or Resend); display name "<Salesperson> at <Company>". No delivery or bounce events: the app records "accepted by the mail server", bounces are recorded by hand | SMTP only | User, 2026-12-30 |
| 21 | Who is told about failed or unconfirmed sends? | The admin and the proposal owner, by email and on the admin page | *Proposed* | |
| 22 | Monthly AI spend limit | $25/month in the Anthropic console; in-app daily ceiling $3; 5 regenerations per proposal per day | *Proposed* | |
| 23 | Business contact and technical contact for failures | To be named | *Proposed* | |
| 24 | Environments | One environment; an admin test-mode switch limits email to an allow-list until launch | One environment, public repo, free tiers | User, 2026-12-29 |
| 26 | Test-mode allow-list | Kept in admin Settings (database), each change logged | Admin Settings | User, 2026-12-30 |
| 25 | AI model for intake checks and drafts | Claude Sonnet 5.5, low effort, for both (see docs/AI_MODEL_COMPARISON.md). Cheaper fallback: Haiku 5.5 for intake checks | Sonnet 5.5, low effort, for both | User, 2026-12-30 |
| 27 | How does the private proposal link get into the approved email? | Created at submission and printed in the frozen email, so the approver approves the exact URL; inactive until the mail server accepts the email | Created at submission | User, 2026-12-31 |
| 28 | When does a private link stop working? | At the end of the "Valid until" date (business time zone); expired links show no price and offer "request a new link" | When the price expires | User, 2026-12-31 |
| 29 | What does the link access log record? | Time and browser type only; no IP address. Never reported as "client read" | Time and browser type only | User, 2026-12-31 |
| 30 | How is the reason for Lost or No response recorded? | A fixed list plus an optional note ("other" needs a note). Lost: price, timing, chose another supplier, no budget, scope changed, other. No response: went quiet, contact left, other | Fixed list + note | User, 2026-12-31 |
| 31 | Can an outcome be changed? | Yes, by the owner or a manager; each change is logged with the previous values | Yes, logged | User, 2026-12-31 |
| 32 | Reassigning a proposal whose version is in review or approved but unsent | The frozen version is untouched; the new owner is warned it is signed by the previous salesperson and replies go to them, and reopens to change it. Sends use the From name of whoever prepared the version | Keep it, warn | User, 2026-12-31 |
| 33 | Follow-up reminders | One alert (in app and by email) to the owner at 09:00 business time on the follow-up date; if there is still no outcome or new date 3 days later, one alert to managers. If the owner's account is disabled, managers are alerted on the day | 09:00 to the owner, managers after 3 days | User, 2026-12-31 |
| 34 | How does a new user get their first password? | The app makes a random temporary password and emails it with the invite (through the SMTP mailbox); the user must change it at first sign-in. Accepted risk: the temporary password sits in the user's mailbox and the Sent folder until it is changed or expires | Temporary password in the invite email | User, 2026-12-31 |
| 35 | How long do invites and reset links work? | A temporary password stops working 3 days after the invite (resending makes a new one). A password-reset link works for 30 minutes, once | Invite 3 days, reset 30 minutes | User, 2026-12-31 |
| 36 | Who can start a password reset? | The user ("Forgot password?" on the sign-in page: same reply whether or not the email has an account, rate-limited, nothing sent to disabled accounts) and the admin (from the users screen) | User and admin | User, 2026-12-31 |
| 37 | How do reset links work? | The app's own one-time token (only its hash is stored). Opening the link only shows a form; it is used up when the form is submitted, so mail scanners can't spend it. Supabase's own emails are not used | App's own token | User, 2026-12-31 |
| 38 | The intake feels like one long form; can uploads do the typing? | Add Checkpoint 3.3b before the content library: a four-step guided flow (Start, Details, Draft, Review) and a proposal overview with tabs, plus filling the details from uploaded files. Claude suggests written fields only, each with its source sentence; code finds amounts, emails and dates; internal-only files are never used; old proposals give tone and structure only; nothing is applied until the salesperson accepts it; manual entry stays complete | Guided flow + fill from uploads, as Checkpoint 3.3b | User, 2026-12-31 |
| 39 | How do case studies reach a proposal? | An admin keeps them in the content library (with history) and marks each "cleared for client use". The salesperson picks up to 3 cleared ones per proposal. Code prints each one's approved text word for word under "Relevant experience", frozen into the version at submission. Claude sees only the title and short summary (amounts and emails removed), may mention them by title, and must cite them (C1, C2…); it never sees the printed text. A retired or uncleared choice blocks submission until removed | Library + pick + AI may cite | User, 2026-12-31 |
| 40 | Stage 3 is not signed off until the 3.3 account tests (invite, first sign-in, resend, reset) pass on the deployed app. Start Stage 4 first? | The plan says finish a stage before the next. The 3.3 code is deployed; only its live tests are missing. They need a new test inbox and the owner's own sign-ins | Start Stage 4 now; run the 3.3 tests and the Stage 3 sign-off last | User, 2026-12-31 |
| 41 | Are proposals deleted automatically after a retention period? | Admin confirms each deletion that is due; nothing automatic | No time-based deletion: proposals are kept | User, 2026-12-31 |
| 42 | How is a proposal removed (a mistake, or it must be taken out)? | Owner or a manager asks with a reason; an admin approves | Anyone who can see the proposal asks, with a reason; an admin approves or refuses. Approved = hidden from every list and its client link stops; an admin can restore it for 30 days, after which it is permanently deleted | User, 2026-12-31 |
| 43 | What happens to the event log when a proposal is permanently deleted? | Redact that proposal's personal text in the log through one guarded function | Log untouched (stays fully append-only; its entries keep the client name and recipient email) | User, 2026-12-31 |
| 44 | Emergency stop (one admin switch that blocks sending) | Blocks client emails; staff emails keep working | Deferred; revisit later. Until then test mode's allow-list limits who can receive email | User, 2026-12-31 |
| 45 | How are backups and the full data export taken? | A local script the owner runs weekly (database + stored files, saved outside the repo) | Local script | User, 2026-12-31 |
| 46 | Can a proposal be downloaded as PDF or other formats? | The approved PDF is downloadable now ("Download final PDF", logged). Word export is deferred: an editable copy could drift from what was approved | *Proposed* | |
| 47 | Can the client accept or decline on the private link? | Accept (typed name + tick "I accept; a formal agreement will follow") or Decline (reason from the Lost list, "other" needs a note). One answer per link; to change it the client contacts the salesperson | Agreed. The answer only alerts the salesperson (and admins) and is shown on the proposal; it does **not** set Won / Lost — the salesperson records the outcome | User, 2027-01-01 |

## Content the owner needs to supply

- [ ] Company profile (one paragraph) and services overview
- [ ] Standard terms, reviewed by someone qualified
- [ ] Rate card (services, units, USD prices, minimums)
- [ ] One or two case studies cleared for client use
- [ ] One past proposal they liked, with client details removed (design reference)
- [ ] Logo (SVG or high-resolution PNG) and brand colours

## Baseline (measure before launch)

| Measure | Today |
|---------|-------|
| Hours to write one proposal | |
| Rounds of correction before sending | |
| Days from call to proposal sent | |
| Proposals per month | |
