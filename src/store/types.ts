export type Channel = "whatsapp" | "email" | "sms" | "web";

export type LeadStatus =
  | "new"
  | "replied"
  | "form_sent"
  | "applied" // set by the sheet when the tenant form comes back, never by the model
  | "needs_human"
  | "not_a_fit";

export interface Listing {
  id: string;
  title: string;
  city: string;
  area: string;
  rent: number; // CAD per month
  available_from: string; // YYYY-MM-DD
  furnished: boolean;
  utilities_included: boolean;
  description: string;
  status: "available" | "rented";
}

export interface Lead {
  id: string;
  created_at: string;
  updated_at: string;
  name: string;
  contact: string; // phone number or email
  channel: Channel;
  listing_id: string;
  budget: string;
  move_in: string;
  status: LeadStatus;
  notes: string;
  last_message: string;
}

export interface OutboxItem {
  id: string;
  created_at: string;
  lead_id: string;
  channel: Channel;
  to: string;
  kind: "reply" | "tenant_form" | "handoff";
  text: string;
  status: "draft" | "approved" | "sent" | "failed" | "flagged";
  error: string;
}

export interface Store {
  listListings(): Promise<Listing[]>;
  findLeadByContact(contact: string): Promise<Lead | undefined>;
  getLead(id: string): Promise<Lead | undefined>;
  upsertLead(lead: Lead): Promise<Lead>;
  listLeads(): Promise<Lead[]>;
  addOutbox(item: OutboxItem): Promise<void>;
  listOutbox(): Promise<OutboxItem[]>;
  updateOutbox(item: OutboxItem): Promise<void>;
}

export const LEAD_COLUMNS: (keyof Lead)[] = [
  "id", "created_at", "updated_at", "name", "contact", "channel", "listing_id",
  "budget", "move_in", "status", "notes", "last_message",
];

export const OUTBOX_COLUMNS: (keyof OutboxItem)[] = [
  "id", "created_at", "lead_id", "channel", "to", "kind", "text", "status", "error",
];

export const LISTING_COLUMNS: (keyof Listing)[] = [
  "id", "title", "city", "area", "rent", "available_from", "furnished",
  "utilities_included", "description", "status",
];

/** Phone numbers and emails written different ways should match the same lead. */
export function normalizeContact(contact: string): string {
  const c = contact.trim().toLowerCase();
  if (c.includes("@")) return c;
  const digits = c.replace(/[^\d]/g, "");
  // Canadian numbers: treat 6045551234 and +1 604 555 1234 as the same.
  return digits.length === 10 ? `1${digits}` : digits;
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
