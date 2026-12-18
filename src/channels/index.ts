import type { Config } from "../config.js";
import type { Lead, OutboxItem } from "../store/types.js";

/** Delivers a message that has been approved (or that auto mode allows). */
export interface Sender {
  send(item: OutboxItem): Promise<void>;
}

/** Keeps the lead in the CRM in step with the sheet. */
export interface Crm {
  upsertContact(lead: Lead): Promise<void>;
}

/** WhatsApp Cloud API: POST /{phone-number-id}/messages with a text body. */
export class WhatsAppSender implements Sender {
  constructor(
    private token: string,
    private phoneNumberId: string,
  ) {}

  async send(item: OutboxItem) {
    const res = await fetch(`https://graph.facebook.com/v21.0/${this.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: item.to.replace(/[^\d]/g, ""),
        type: "text",
        text: { body: item.text },
      }),
    });
    if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${await res.text()}`);
  }
}

/** Prints the message instead of sending it. Used for channels with no sender set up. */
export class ConsoleSender implements Sender {
  async send(item: OutboxItem) {
    console.log(`\n[send via ${item.channel} to ${item.to}]\n${item.text}\n`);
  }
}

/** Routes each message to the sender for its channel. */
export class ChannelRouter implements Sender {
  constructor(
    private byChannel: Partial<Record<OutboxItem["channel"], Sender>>,
    private fallback: Sender = new ConsoleSender(),
  ) {}

  send(item: OutboxItem) {
    return (this.byChannel[item.channel] ?? this.fallback).send(item);
  }
}

/** GoHighLevel API v2: upsert a contact by phone or email, tagged with the lead status. */
export class GoHighLevelCrm implements Crm {
  constructor(
    private apiKey: string,
    private locationId: string,
  ) {}

  async upsertContact(lead: Lead) {
    const isEmail = lead.contact.includes("@");
    const res = await fetch("https://services.leadconnectorhq.com/contacts/upsert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Version: "2021-07-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        locationId: this.locationId,
        name: lead.name || undefined,
        ...(isEmail ? { email: lead.contact } : { phone: lead.contact }),
        source: `rental-lead-agent (${lead.channel})`,
        tags: ["rental-lead", `status:${lead.status}`, lead.listing_id && `listing:${lead.listing_id}`].filter(Boolean),
      }),
    });
    if (!res.ok) throw new Error(`GoHighLevel API ${res.status}: ${await res.text()}`);
  }
}

export class NoCrm implements Crm {
  async upsertContact() {}
}

export function createSender(config: Config): Sender {
  const byChannel: Partial<Record<OutboxItem["channel"], Sender>> = {};
  if (config.WHATSAPP_TOKEN && config.WHATSAPP_PHONE_NUMBER_ID) {
    byChannel.whatsapp = new WhatsAppSender(config.WHATSAPP_TOKEN, config.WHATSAPP_PHONE_NUMBER_ID);
  }
  return new ChannelRouter(byChannel);
}

export function createCrm(config: Config): Crm {
  return config.GHL_API_KEY && config.GHL_LOCATION_ID
    ? new GoHighLevelCrm(config.GHL_API_KEY, config.GHL_LOCATION_ID)
    : new NoCrm();
}
