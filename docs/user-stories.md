# User stories

What the rental lead agent does for each person who uses it, with acceptance criteria and what's built so far.

**Status:** ✅ Built and tested · ⚠️ Built, not tested against a live account · ⬜ Not built yet

## Prospective tenant (the lead)

### US-1: Get a fast, accurate answer ✅
As someone looking for a room, I want a quick reply that tells me which rooms fit my budget, city and move-in date, so that I don't wait days or chase the landlord.
- Given a message with a city, budget or date, the agent searches only rooms marked `available`.
- The reply quotes the exact rent, dates and details from the listing; it never invents rooms, prices or policies.
- If nothing fits, the reply says so honestly and mentions the closest options.
- The reply is short, plain text, and in my language if I didn't write in English.

### US-2: Apply easily ✅
As a lead who found a room I like, I want the application form sent to me with a reference number, so that I can apply right away.
- When I ask to apply or view a room that fits, I get the form link and my lead reference.
- The link always comes from the company's settings, never written by the AI.
- With `TENANT_FORM_REF_FIELD` set, the link fills in my reference on the form, so I don't have to type it.

### US-3: Be asked only what's needed ✅
As a lead who didn't give my details, I want to be asked a couple of simple questions, so that I get relevant options without filling in a long form.
- The agent asks at most two short questions (budget, move-in date, city).

### US-4: Be treated fairly ✅
As a lead, I want to be screened only on things that matter for renting, so that I'm not discriminated against.
- The agent never asks about or decides on protected grounds under Canadian human rights law.
- It never asks for payment details, SIN or ID numbers in chat.

### US-5: Get a person when I need one ✅
As a lead asking about pets, a lower rent or something unusual, I want a real person to answer, so that I get a real decision instead of a guess.
- Questions about negotiation, pets, complaints, legal or payment matters are flagged for a person.
- My reply tells me a teammate will follow up, and doesn't promise anything.

### US-6: Not get spammed ✅
As a lead, I want to receive at most a couple of messages at a time, so that the company doesn't flood me.
- One run sends at most 2 messages to a lead.

### US-7: Be remembered when I message again ⚠️ Partly built
As a lead who messages more than once, I want the agent to remember our conversation, so that I don't repeat myself.
- ✅ The same phone number or email, however it's written, maps to the same lead.
- ✅ The agent sees the messages the company already sent me.
- ⬜ My own earlier messages aren't kept (only the latest one is stored). See US-22.

## Leasing team member

### US-8: Every lead logged automatically ✅
As a leasing assistant, I want every enquiry saved to the Google Sheet with the lead's details, so that I never have to copy messages by hand.
- The lead is saved before the AI runs, so it isn't lost if something fails.
- Name, contact, channel, room, budget, move-in date, status and a short note are filled in when known.

### US-9: Approve before anything is sent ✅
As a team member, I want to review each reply before it goes out, so that no wrong or embarrassing message reaches a customer.
- In draft mode, every reply waits in the Outbox tab with status `draft`.
- I approve it from a dropdown; only `approved` messages get sent.
- Each message is sent once and then marked `sent`, or `failed` with the error.

### US-10: See which leads need me ✅
As a team member, I want flagged leads to stand out with a reason and summary, so that I can act quickly.
- Flagged leads get status `needs_human`, and the Outbox shows the reason and what the lead was told.
- Statuses are colour-coded in the sheet.

### US-11: Send approved replies with one click ✅
As a team member, I want a menu button in the sheet that sends approved replies, so that I don't need a terminal.
- ✅ **Rental Agent → Send approved messages** calls the agent server on Railway (US-26). `npm run send-approved` does the same thing locally.

### US-12: Replies go out on the lead's channel ⚠️ Email and SMS not built
As a team member, I want approved replies delivered on the channel the lead used, so that the conversation stays in one place.
- ✅ WhatsApp replies go out through the WhatsApp Cloud API. Tested live with Meta's test number on 2026-12-19.
- ⬜ Email and SMS senders aren't built; those messages print to the console.

### US-23: WhatsApp messages reach the agent automatically ✅
As a team member, I want WhatsApp messages to reach the agent automatically, so that no one has to forward them.
- `GET /webhooks/whatsapp` answers Meta's verify-token handshake; a wrong token gets `403`.
- `POST /webhooks/whatsapp` checks `X-Hub-Signature-256` against the app secret and rejects anything unsigned or wrongly signed with `401`.
- It replies `200` right away and runs the agent in the background, so Meta doesn't time out and resend.
- A message Meta delivers twice is handled once (message IDs are remembered while the server runs).
- Text messages become leads with the sender's number and WhatsApp profile name. Receipts, images, voice notes and other types are ignored for now.
- Leads from the webhook run one at a time, so two messages from the same person don't clash in the sheet.
- ✅ Tested live on 2026-12-19 with Meta's test number: a message from a phone became a lead with a draft reply, and the approved reply arrived on the phone.

### US-13: Leads in our CRM ⚠️ Not tested live
As a team member who works in GoHighLevel, I want each lead created or updated there, so that our CRM matches the sheet.
- The contact is upserted by phone or email, tagged with its status and room.

### US-29: Know when a lead applies ⚠️ Not tested live
As a team member, I want to know when a lead sends in the tenant form, so that I can review the application right away.
- Form responses land in the sheet's Applications tab.
- When a form comes in, the lead is found by its reference, or by phone or email if the reference was changed, and marked `applied`. I get an email with the answers.
- A lead marked `needs_human` keeps that status, so its open question stays on my list; the email says so.
- If no lead matches, the email says to check it by hand.
- The agent never moves a lead out of `applied` and doesn't send the form to them again.
- ⬜ Not yet run with a real form submission in the live sheet.

## Owner / manager

### US-14: Daily summary email ✅
As the owner, I want an email every morning summarising the last 24 hours, so that I know how leasing is going without opening the sheet.
- The email covers new leads by status, drafts waiting, failed sends, and leads waiting for a person (with names and notes).
- It covers a rolling 24 hours, so it's right in any time zone.
- It arrives around 8 AM automatically, or on demand from the sheet menu.

### US-15: Choose how much to trust the AI ✅
As the owner, I want to switch between draft mode and automatic sending, so that I can start safe and speed up once I trust it.
- `APPROVAL_MODE=draft` (the default) or `auto` in settings.

### US-16: Keep listings in the sheet ✅
As the owner, I want to manage rooms in the Listings tab, so that the agent always uses current information.
- Marking a room `rented` stops the agent offering it.

### US-17: Keep AI costs under control ✅
As the owner, I want limits on how much the agent can do per lead, so that costs stay predictable.
- At most 8 Claude calls per lead, then it goes to a person.
- The model can be changed in settings (for example, to a cheaper one).

## Developer / maintainer

### US-18: Test without spending money ✅
As the developer, I want automated tests that don't call the real Claude API, so that I can change code safely for free.
- 19 tests use a scripted stand-in for Claude, a local JSON store and a local copy of the webhook server.

### US-19: Run without Google setup ✅
As a developer trying the project, I want it to work out of the box, so that I can demo it before connecting accounts.
- `STORE=local` uses a JSON file seeded with sample rooms.

### US-20: A secure webhook ✅
As the developer, I want only trusted systems to be able to send leads in, so that strangers can't trigger the agent.
- `POST /leads` and `POST /outbox/send-approved` require `x-webhook-secret` once `WEBHOOK_SECRET` is set.
- `POST /webhooks/whatsapp` only accepts requests signed by Meta with the app secret, and is off until `WHATSAPP_APP_SECRET` is set.
- Invalid lead data is rejected with `400`.

### US-21: Bad AI output handled safely ✅
As the developer, I want invalid or cut-off AI responses caught, so that they never cause wrong actions.
- Tool inputs are validated; errors go back to Claude so it can correct itself.
- A cut-off reply is never acted on, and a refusal goes to a person.

## Backlog

| ID | Story | Why it matters |
| --- | --- | --- |
| US-22 | As a lead, I want the agent to see my earlier messages, so that it understands the whole conversation. | Fixes the memory gap in US-7 |
| US-24 | As the owner, I want leads who got the form but didn't apply to get a reminder after 48 hours, so that fewer leads go cold. | A follow-up agent; the `applied` status (US-29) shows who hasn't applied |
| US-25 | As the owner, I want room ads posted, renewed and monitored automatically, so that listings stay visible. | Needs browser automation, since most listing sites have no API |
| US-26 | As the owner, I want the agent online all the time, so that the menu button works and leads are answered at night. | Deployed on Railway on 2026-12-19 (docs/deploy-railway.md). Left: a permanent WhatsApp token and the real business number |
| US-27 | As a team member, I want failed sends retried automatically, so that a temporary error doesn't lose a reply. | Reliability |
| US-28 | As the owner, I want it to handle many leads at once without data clashing, so that it scales. | Database and queue instead of Sheets |
