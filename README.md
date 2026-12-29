# AI Proposal Application

Turns discovery-call notes into a checked, client-ready proposal with Claude. A manager approves the exact PDF and email before anything reaches the client, and every step is logged.

## Documents

- `PRD.md` — the project brief
- `assets/` — reference intake fields, proposal template and client email template
- `docs/EXECUTION_PLAN.md` — staged build plan and Definitions of Done
- `DECISIONS.md` — business rules, with proposed defaults awaiting owner sign-off
- `docs/SETUP.md` — accounts, environments and secrets setup
- `CLAUDE.md` — working rules for development

## Development

```bash
cp .env.example .env.local   # fill in values; never commit
npm install
npm run dev
```

Checks: `npm run lint` · `npm run typecheck` · `npm run build`
