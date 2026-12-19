import { timingSafeEqual } from "node:crypto";
import express, { type Request } from "express";
import { handleLead as defaultHandleLead, IncomingLead, type AgentDeps } from "./agent.js";
import { sendApproved } from "./outbox.js";
import { SeenIds, textMessages, validSignature, verifyHandshake } from "./whatsappWebhook.js";

type RawRequest = Request & { rawBody?: Buffer };

export interface AppOptions {
  /** Replaced in tests so no model is called. */
  handleLead?: typeof defaultHandleLead;
}

/** The webhook API. `server.ts` starts it with real dependencies; tests start it with fakes. */
export function createApp(deps: AgentDeps, options: AppOptions = {}) {
  const handleLead = options.handleLead ?? defaultHandleLead;
  const config = deps.config;
  const app = express();
  // Keep the exact bytes too: WhatsApp's signature is over the raw body, not the parsed JSON.
  app.use(
    express.json({
      limit: "100kb",
      verify: (req, _res, buf) => {
        (req as RawRequest).rawBody = Buffer.from(buf);
      },
    }),
  );

  function authorized(header: string | undefined): boolean {
    const secret = config.WEBHOOK_SECRET;
    if (!secret) return true; // local demo only; set WEBHOOK_SECRET before exposing the server
    const a = Buffer.from(header ?? "");
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // Leads from the WhatsApp webhook run one at a time, after the reply to Meta.
  // One at a time also keeps two messages from the same person from racing on the sheet.
  let queue: Promise<void> = Promise.resolve();
  const seen = new SeenIds();

  app.get("/health", (_req, res) => {
    res.json({ ok: true, mode: config.APPROVAL_MODE, store: config.STORE });
  });

  // Point a website form, GoHighLevel workflow webhook or Zapier/n8n step here.
  // Body: { contact, channel, message, name?, listing_id? }
  app.post("/leads", async (req, res) => {
    if (!authorized(req.get("x-webhook-secret"))) {
      res.status(401).json({ error: "bad or missing x-webhook-secret" });
      return;
    }
    const parsed = IncomingLead.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid lead", issues: parsed.error.issues });
      return;
    }
    try {
      const result = await handleLead(parsed.data, deps);
      res.json({
        lead_id: result.lead.id,
        status: result.lead.status,
        messages: result.messages.map(({ kind, status, text }) => ({ kind, status, text })),
        summary: result.summary,
      });
    } catch (err) {
      console.error("lead failed", err);
      res.status(502).json({ error: "agent failed; the lead was saved and can be retried" });
    }
  });

  // Called by the Apps Script menu after a teammate sets Outbox rows to "approved".
  app.post("/outbox/send-approved", async (req, res) => {
    if (!authorized(req.get("x-webhook-secret"))) {
      res.status(401).json({ error: "bad or missing x-webhook-secret" });
      return;
    }
    const done = await sendApproved(deps.store, deps.sender);
    res.json({
      sent: done.filter((d) => d.status === "sent").length,
      failed: done.filter((d) => d.status === "failed").map(({ id, error }) => ({ id, error })),
    });
  });

  // Meta calls this once when you save the webhook URL in the app dashboard.
  app.get("/webhooks/whatsapp", (req, res) => {
    const challenge = verifyHandshake(req.query, config.WHATSAPP_VERIFY_TOKEN);
    if (challenge === undefined) {
      res.sendStatus(403);
      return;
    }
    res.type("text/plain").send(challenge);
  });

  // Meta posts every incoming message here. Reply 200 at once (Meta retries slow or
  // failed deliveries), then run the agent in the background.
  app.post("/webhooks/whatsapp", (req, res) => {
    const secret = config.WHATSAPP_APP_SECRET;
    if (!secret) {
      res.status(503).json({ error: "WHATSAPP_APP_SECRET is not set" });
      return;
    }
    if (!validSignature((req as RawRequest).rawBody, req.get("x-hub-signature-256"), secret)) {
      res.sendStatus(401);
      return;
    }
    res.sendStatus(200);

    for (const { id, lead } of textMessages(req.body)) {
      if (!seen.add(id)) {
        deps.log?.(`skipped duplicate WhatsApp message ${id}`);
        continue;
      }
      queue = queue.then(async () => {
        try {
          const result = await handleLead(lead, deps);
          deps.log?.(`WhatsApp ${id}: lead ${result.lead.id} is ${result.lead.status}`);
        } catch (err) {
          // The lead was saved before the model ran, so it can be picked up by hand.
          console.error(`WhatsApp ${id} failed`, err);
        }
      });
    }
  });

  /** Resolves once every queued WhatsApp lead has finished. For tests. */
  const idle = () => queue;
  return { app, idle };
}
