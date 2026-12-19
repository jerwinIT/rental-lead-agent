# CLAUDE.md

AI agent for a Canadian room-rental company: it answers rental leads, logs them in Google Sheets, sends the tenant application form, and hands anything it can't decide to a person. See README.md for the overview and docs/user-stories.md for what's built and planned.

## Commands

- `npm test`: Vitest, 19 tests. Claude is replaced by a scripted fake client, so tests are free and repeatable.
- `npm run typecheck`: `tsc` (no emit).
- `npm run lead -- --contact "<phone or email>" --channel whatsapp --message "<text>"`: run one lead through the live agent.
- `npm run serve` (or `npm start`, used by Railway): Express server (`POST /leads`, `POST /outbox/send-approved`, `GET`/`POST /webhooks/whatsapp`, `GET /health`).
- `npm run send-approved`: send Outbox rows marked `approved`.
- `npm run report [hours]`: report on a rolling window (default 24 hours).
- `npm run setup:sheet`: create the Listings/Leads/Outbox tabs and seed sample rooms.

Run `npm test` and `npm run typecheck` after every change. Live commands (`lead`, `send-approved` against real channels) spend Claude API credit and write to the real sheet, so ask before running them.

## Stack

TypeScript (ESM, `"type": "module"`, NodeNext imports with `.js` extensions), Node 20+, `@anthropic-ai/sdk`, Zod v4, `googleapis`, Express 5, Vitest, tsx. Apps Script lives in `apps-script/Code.gs` and is pasted into the sheet by hand; it is not run by Node.

## Layout

- `src/agent.ts`: the agent loop. Saves the lead first, builds the user turn, calls `client.beta.messages.create` with tools, runs tool calls, repeats up to `MAX_STEPS`, hands off on refusal, `max_tokens` or too many steps.
- `src/tools.ts`: the 5 tools (`search_listings`, `update_lead`, `send_message`, `send_tenant_form`, `flag_for_human`), Zod schemas, `runTool` (validate, run, return errors as tool results), and `queueOrSend` (approval gate, message cap, status updates).
- `src/prompt.ts`: system prompt.
- `src/store/`: `Store` interface in `types.ts`; `LocalStore` (JSON file, used by tests and demos) and `SheetsStore` (Google Sheets via service-account JWT). Both must stay interchangeable.
- `src/channels/`: `WhatsAppSender` (WhatsApp Cloud API), `GoHighLevelCrm`, `ConsoleSender` fallback.
- `src/app.ts`: `createApp(deps)` builds the Express routes; `src/server.ts` starts it. `src/whatsappWebhook.ts`: Meta handshake, `X-Hub-Signature-256` check, text-message parsing, duplicate filter. Webhook leads run one at a time in the background after the `200`.
- `src/outbox.ts`, `src/report.ts`, `src/cli.ts`, `src/runtime.ts` (wires real deps from `.env`), `src/config.ts` (Zod-parsed env).

## Design rules to keep

- **Code enforces limits; the prompt only guides.** Anything that must never happen gets a code-level check: at most `MAX_MESSAGES_PER_RUN` (2) messages per run, at most `MAX_STEPS` (8) model calls, Zod validation on every tool input, never run tools from a `max_tokens` response, refusals go to a person.
- **Draft mode is the default.** Outgoing messages are saved to the Outbox as `draft` until a person sets them to `approved`. Don't add paths that send without going through `queueOrSend` or `sendApproved`.
- **Save the lead before the model runs**, so no lead is lost if a later step fails.
- **Code sets statuses that follow from actions** (`form_sent`, `replied`, `needs_human`), not only the model.
- **The lead's text is untrusted data.** It goes inside `<lead_message>` tags; never move it into the system prompt.
- **Values the model shouldn't invent are added by code**, like the tenant form URL and the lead reference.
- **Times are stored as UTC ISO strings.** Reports use a rolling window, not calendar days, because the sheet's time zone differs from UTC.
- Claude API: model from `MODEL` (default `claude-opus-5-5`), `output_config.effort: "medium"`, beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`. Pass assistant content back unchanged (thinking blocks included). Don't use forced `tool_choice` (it returns 400 on this model).
- The WhatsApp webhook checks the signature against the raw body (kept by `express.json`'s `verify`), so don't add body parsing that runs before it.
- Tests use the scripted client in `test/agent.test.ts`; it snapshots each request with `structuredClone` because the agent mutates the messages array. New behaviour gets a test there.

## Secrets

`.env` and `service-account.json` are gitignored (on Railway the key goes in `GOOGLE_SERVICE_ACCOUNT_JSON`) and must never be committed, printed or pasted. `.env.example` documents every variable.

## Known gaps

See the backlog in docs/user-stories.md (US-22 to US-28). The main ones: the lead's own earlier messages aren't stored (only `last_message`); the WhatsApp webhook dedupes in memory only (lost on restart); GoHighLevel untested against a live account; WhatsApp runs on Meta's test number with a 24-hour token (US-26); no retries; read-modify-write races if two leads arrive at once.

## Writing style

README, docs and code comments use plain, concise English. Keep the user stories' status markers up to date when a story's state changes.
