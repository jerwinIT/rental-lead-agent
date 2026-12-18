import { timingSafeEqual } from "node:crypto";
import express from "express";
import { handleLead, IncomingLead } from "./agent.js";
import { sendApproved } from "./outbox.js";
import { createDeps } from "./runtime.js";

const deps = createDeps();
const app = express();
app.use(express.json({ limit: "100kb" }));

function authorized(header: string | undefined): boolean {
  const secret = deps.config.WEBHOOK_SECRET;
  if (!secret) return true; // local demo only; set WEBHOOK_SECRET before exposing the server
  const a = Buffer.from(header ?? "");
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, mode: deps.config.APPROVAL_MODE, store: deps.config.STORE });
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

app.listen(deps.config.PORT, () => {
  console.log(`Rental lead agent on http://localhost:${deps.config.PORT} (${deps.config.APPROVAL_MODE} mode, ${deps.config.STORE} store)`);
});
