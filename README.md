# Rental Lead Agent

An AI agent that answers rental leads for a room-rental company. When someone messages about a room, the agent checks the listings, logs the lead in Google Sheets (and GoHighLevel), replies or sends the tenant application form, and hands anything it can't answer to a person. A daily report sums up the leads.

Built with TypeScript, the Claude API (tool use), the Google Sheets API and Google Apps Script.

**[Watch the 3-minute demo](https://drive.google.com/file/d/1YyUA4JhvYUK57UdB-pQUgJFHxhHLfrG7/view):** a real WhatsApp message comes in, the agent drafts a reply with the tenant form, a person approves it, and the application is tracked in the sheet.

```mermaid
flowchart LR
  A[Lead message<br/>email, web form, CRM] -->|POST /leads| B[Agent loop<br/>Claude + tools]
  WA[WhatsApp message] -->|POST /webhooks/whatsapp<br/>signed by Meta| B
  B --> T1[search_listings]
  B --> T2[update_lead]
  B --> T3[send_message]
  B --> T4[send_tenant_form]
  B --> T5[flag_for_human]
  T1 & T2 --> S[(Google Sheet<br/>Listings, Leads, Outbox)]
  T2 --> G[GoHighLevel contact]
  T3 & T4 --> O[Outbox: draft]
  O -->|teammate sets 'approved'| AS[Apps Script menu]
  AS -->|POST /outbox/send-approved| W[WhatsApp Cloud API]
  S --> R[Daily report email<br/>Apps Script trigger]
```

## What it does

| Step | Who does it |
| --- | --- |
| Find or create the lead by phone/email (`+1 604-555-0199` and `6045550199` are the same lead) and log the message | Code, before the model runs, so no lead is lost |
| Read the message, search available rooms, decide what to reply | Claude, through tools |
| Save budget, move-in date, room of interest and a note | `update_lead` tool → Leads tab + GoHighLevel |
| Reply, or send the tenant form with the lead's reference number | `send_message` / `send_tenant_form` → Outbox tab |
| Hand off rent negotiation, pets, complaints, anything unclear | `flag_for_human` → lead marked `needs_human` |
| Approve drafts and send them | A person, from the sheet's **Rental Agent** menu |
| Mark the lead `applied` and email the team when the tenant form comes back | Apps Script form-submit trigger |
| Daily summary email | Apps Script time trigger |

## Safety decisions

- **Draft mode by default.** Every outgoing message waits in the Outbox until a person sets it to `approved`. `APPROVAL_MODE=auto` sends right away once you trust it.
- **Answers only from listings.** The prompt forbids inventing rooms, prices or policies; the search tool only returns rooms still marked `available`.
- **Lead text is data, not instructions.** The message is wrapped in `<lead_message>` tags and the prompt tells the model to treat it that way.
- **Fair housing.** The prompt follows Canadian human rights law: no questions or decisions based on protected grounds; such requests are declined and flagged.
- **Hard limits in code, not just the prompt.** At most 2 messages per lead per run; at most 8 model calls, then the lead is handed to a person; tool inputs are validated with Zod and bad input goes back to the model as an error; a reply cut off at the token limit is never sent.
- **Status kept in step by code.** Sending the form sets `form_sent` and a first reply sets `replied`, even if the model forgets.
- **Refusals don't drop leads.** Server-side fallback retries on another model; if the request is still declined, the lead goes to a person.

## Run it

Needs Node 20+.

```bash
npm install
cp .env.example .env
ant auth login        # or set ANTHROPIC_API_KEY in .env
```

Try a lead from the command line (uses `data/store.json`, no Google setup needed):

```bash
npm run lead -- --contact "+1 604 555 0199" --channel whatsapp \
  --message "Hi, I need a furnished room in Vancouver under 1200 from Jan 1. Can I apply?"
```

Run the webhook server:

```bash
npm run serve
curl -X POST localhost:3000/leads -H "content-type: application/json" \
  -d '{"contact":"maria@example.com","channel":"email","message":"Do you allow cats in the Burnaby room?"}'
```

To run it online all the time, deploy it to Railway: [docs/deploy-railway.md](docs/deploy-railway.md).

Send the drafts a teammate set to `approved` (same as the sheet menu, without exposing the server):

```bash
npm run send-approved
```

Report from the stored data (a rolling window, so it's right in any time zone):

```bash
npm run report            # last 24 hours
npm run report 168        # last 7 days
```

Tests (the Claude API is replaced by a scripted stand-in, so they're free and repeatable):

```bash
npm test
npm run typecheck
```

To test it by hand, from single leads through to approval and the tenant form, follow [docs/manual-testing.md](docs/manual-testing.md).

## Connect Google Sheets

1. Create a Google Cloud service account, enable the Google Sheets API, and download its JSON key.
2. Share your sheet with the service account's email as an editor.
3. In `.env`: `STORE=sheets`, `GOOGLE_SHEET_ID=<id from the sheet URL>`, `GOOGLE_APPLICATION_CREDENTIALS=<path to key>`. On a host without files (like Railway), put the key's contents in `GOOGLE_SERVICE_ACCOUNT_JSON` instead (raw JSON or base64).
4. `npm run setup:sheet` creates the Listings, Leads and Outbox tabs and adds sample rooms.
5. In the sheet, open **Extensions → Apps Script**, paste [`apps-script/Code.gs`](apps-script/Code.gs), and set the Script Properties `AGENT_URL`, `WEBHOOK_SECRET` and `REPORT_EMAIL`. Reload the sheet and use **Rental Agent → Set up approval dropdown** and **Turn on daily report**.

## Connect the tenant form

Set `TENANT_FORM_URL` to your Google Form's link. To fill in the lead's reference for them, open the form's **⋮ → Get pre-filled link**, type anything in the reference field, copy the link, and put the `entry.<number>` part in `TENANT_FORM_REF_FIELD`. Link the form's responses to the sheet (**Responses → Link to Sheets**, choose the existing sheet) and rename the new tab to `Applications`. Then use **Rental Agent → Turn on application tracking**: each submitted form marks its lead `applied` (found by reference, or by phone or email) and emails `REPORT_EMAIL`.

## Connect channels

- **WhatsApp out:** set `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` (WhatsApp Cloud API). Other channels print to the console until a sender is added in `src/channels/index.ts`.
- **WhatsApp in:** set `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET`, then in the Meta app use `https://<your server>/webhooks/whatsapp` as the callback URL and subscribe to the `messages` field. The server checks Meta's `X-Hub-Signature-256` on every request, replies `200` at once, skips messages it has already seen, and runs the agent in the background for text messages. Step-by-step: [docs/deploy-railway.md](docs/deploy-railway.md).
- **GoHighLevel:** set `GHL_API_KEY` and `GHL_LOCATION_ID`. Leads are upserted as contacts tagged with their status and listing. A GHL workflow can also call `POST /leads` when a new message arrives.
- Set `WEBHOOK_SECRET` before the server is reachable from the internet; callers send it in the `x-webhook-secret` header.

## Project layout

```
src/agent.ts           the agent loop: model call → run tools → repeat, with limits and hand-off
src/tools.ts           tool definitions, Zod validation, approval gate
src/prompt.ts          system prompt
src/store/             Store interface; local JSON and Google Sheets versions
src/channels/          WhatsApp sender, GoHighLevel CRM
src/outbox.ts          send approved drafts
src/app.ts             webhook API (POST /leads, POST /outbox/send-approved, /webhooks/whatsapp)
src/whatsappWebhook.ts Meta handshake, signature check, message parsing, duplicate filter
src/server.ts          starts the API with real dependencies
src/cli.ts, report.ts  command-line entry points
docs/user-stories.md  what it does for each user, built and planned
apps-script/Code.gs    sheet menu, approval dropdown, daily report email
test/agent.test.ts     end-to-end tests with a scripted model
test/webhook.test.ts   WhatsApp webhook and service account key tests
```

## Next steps

The full list of what's built and what's planned, as user stories with acceptance criteria, is in [docs/user-stories.md](docs/user-stories.md). The main next steps:

- Keep the lead's own earlier messages, so the agent sees the whole conversation.
- Ad posting and renewal agents (room listing sites mostly lack APIs, so this means browser automation with Playwright plus a schedule).
- Follow-up agent: nudge leads who got the form but didn't submit it in 48 hours.
