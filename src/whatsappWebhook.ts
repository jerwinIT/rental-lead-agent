import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingLead } from "./agent.js";

/**
 * Helpers for the incoming WhatsApp Cloud API webhook (US-23).
 * Meta sends a GET once to check the verify token, then a signed POST for every
 * event: new messages, but also delivery and read receipts for messages we sent.
 */

/** Meta's one-time handshake: echo `hub.challenge` if the token matches. */
export function verifyHandshake(
  query: Record<string, unknown>,
  verifyToken: string | undefined,
): string | undefined {
  if (!verifyToken) return undefined;
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];
  if (mode !== "subscribe" || typeof token !== "string" || typeof challenge !== "string") return undefined;
  return safeEqual(token, verifyToken) ? challenge : undefined;
}

/** Checks `X-Hub-Signature-256: sha256=<hex HMAC of the raw body, keyed with the app secret>`. */
export function validSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header?.startsWith("sha256=")) return false;
  const expected = "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return safeEqual(header, expected);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface WhatsAppTextMessage {
  /** WhatsApp's message id (wamid...), used to skip Meta's retries. */
  id: string;
  lead: IncomingLead;
}

interface WebhookPayload {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: {
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: { id?: string; from?: string; type?: string; text?: { body?: string } }[];
      };
    }[];
  }[];
}

/**
 * Pulls the text messages out of a webhook body. Everything else (status receipts,
 * images, voice notes, reactions) is skipped: the agent only reads text for now.
 */
export function textMessages(body: unknown): WhatsAppTextMessage[] {
  const payload = (body ?? {}) as WebhookPayload;
  if (payload.object !== "whatsapp_business_account") return [];
  const found: WhatsAppTextMessage[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const contacts = change.value?.contacts ?? [];
      for (const m of change.value?.messages ?? []) {
        const text = m.text?.body?.trim();
        if (m.type !== "text" || !m.id || !m.from || !text) continue;
        const name = contacts.find((c) => c.wa_id === m.from)?.profile?.name;
        found.push({
          id: m.id,
          lead: {
            contact: `+${m.from}`, // WhatsApp sends the number in international form without the +
            channel: "whatsapp",
            message: text.slice(0, 4000), // the lead schema's limit; WhatsApp allows 4096
            ...(name ? { name } : {}),
          },
        });
      }
    }
  }
  return found;
}

/**
 * Remembers recently seen message ids, so a message Meta delivers twice is handled once.
 * Kept in memory: it covers Meta's retries while the server runs, not across restarts.
 */
export class SeenIds {
  private ids = new Set<string>();
  constructor(private max = 5000) {}

  /** Returns true the first time an id is seen, false after that. */
  add(id: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    if (this.ids.size > this.max) {
      // Sets keep insertion order, so the first entry is the oldest.
      this.ids.delete(this.ids.values().next().value!);
    }
    return true;
  }
}
