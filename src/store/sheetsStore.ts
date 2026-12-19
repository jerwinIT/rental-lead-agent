import { readFileSync } from "node:fs";
import { google, type sheets_v4 } from "googleapis";
import {
  LEAD_COLUMNS,
  LISTING_COLUMNS,
  OUTBOX_COLUMNS,
  normalizeContact,
  type Lead,
  type Listing,
  type OutboxItem,
  type Store,
} from "./types.js";

export const TABS = { listings: "Listings", leads: "Leads", outbox: "Outbox" } as const;

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

/** Where the service account key comes from. `json` (the key's contents) wins over `keyFile`. */
export interface SheetsCredentials {
  keyFile?: string;
  json?: string;
}

/**
 * Reads a service account key from its JSON text, or from that text base64-encoded
 * (handy for hosts whose env var editors mangle quotes or newlines).
 * Errors never include the key itself.
 */
export function parseServiceAccountKey(raw: string, source = "GOOGLE_SERVICE_ACCOUNT_JSON"): ServiceAccountKey {
  const trimmed = raw.trim();
  const text = trimmed.startsWith("{") ? trimmed : Buffer.from(trimmed, "base64").toString("utf8");
  let key: Partial<ServiceAccountKey>;
  try {
    key = JSON.parse(text);
  } catch {
    throw new Error(`${source} is not valid JSON (paste the whole key file, or its base64)`);
  }
  if (typeof key.client_email !== "string" || typeof key.private_key !== "string") {
    throw new Error(`${source} needs client_email and private_key; is it a service account key?`);
  }
  return { client_email: key.client_email, private_key: key.private_key };
}

/**
 * Google Sheets as the database: one tab each for Listings, Leads and Outbox,
 * with a header row. The team can read, edit and filter it like any sheet.
 * Auth is a Google service account that has edit access to the sheet.
 */
export class SheetsStore implements Store {
  private sheets: sheets_v4.Sheets;

  constructor(
    private spreadsheetId: string,
    credentials: SheetsCredentials = {},
  ) {
    // A service account key (from an env var or a file) signs in as that account (JWT client).
    // Without one, fall back to Application Default Credentials.
    const scopes = ["https://www.googleapis.com/auth/spreadsheets"];
    const key = credentials.json
      ? parseServiceAccountKey(credentials.json)
      : credentials.keyFile
        ? parseServiceAccountKey(readFileSync(credentials.keyFile, "utf8"), credentials.keyFile)
        : undefined;
    let auth: InstanceType<typeof google.auth.JWT> | InstanceType<typeof google.auth.GoogleAuth>;
    if (key) {
      auth = new google.auth.JWT({ email: key.client_email, key: key.private_key, scopes });
    } else {
      auth = new google.auth.GoogleAuth({ scopes });
    }
    this.sheets = google.sheets({ version: "v4", auth });
  }

  private async rows(tab: string): Promise<Record<string, string>[]> {
    const res = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${tab}!A1:Z`,
    });
    const [header = [], ...body] = (res.data.values ?? []) as string[][];
    return body.map((row) => Object.fromEntries(header.map((h, i) => [h, row[i] ?? ""])));
  }

  private async append(tab: string, values: unknown[]) {
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${tab}!A1`,
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [values.map(String)] },
    });
  }

  async listListings(): Promise<Listing[]> {
    return (await this.rows(TABS.listings)).map((r) => ({
      id: r.id,
      title: r.title,
      city: r.city,
      area: r.area,
      rent: Number(r.rent),
      available_from: r.available_from,
      furnished: r.furnished.toUpperCase() === "TRUE",
      utilities_included: r.utilities_included.toUpperCase() === "TRUE",
      description: r.description,
      status: r.status === "rented" ? "rented" : "available",
    }));
  }

  async listLeads(): Promise<Lead[]> {
    return (await this.rows(TABS.leads)) as unknown as Lead[];
  }

  async findLeadByContact(contact: string) {
    const key = normalizeContact(contact);
    return (await this.listLeads()).find((l) => normalizeContact(l.contact) === key);
  }

  async getLead(id: string) {
    return (await this.listLeads()).find((l) => l.id === id);
  }

  async upsertLead(lead: Lead) {
    const leads = await this.listLeads();
    const index = leads.findIndex((l) => l.id === lead.id);
    const values = LEAD_COLUMNS.map((c) => lead[c]);
    if (index < 0) {
      await this.append(TABS.leads, values);
    } else {
      const row = index + 2; // +1 for the header, +1 because sheets count from 1
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${TABS.leads}!A${row}`,
        valueInputOption: "RAW",
        requestBody: { values: [values.map(String)] },
      });
    }
    return lead;
  }

  async addOutbox(item: OutboxItem) {
    await this.append(TABS.outbox, OUTBOX_COLUMNS.map((c) => item[c]));
  }

  async listOutbox() {
    return (await this.rows(TABS.outbox)) as unknown as OutboxItem[];
  }

  async updateOutbox(item: OutboxItem) {
    const index = (await this.listOutbox()).findIndex((o) => o.id === item.id);
    if (index < 0) throw new Error(`No outbox item ${item.id}`);
    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `${TABS.outbox}!A${index + 2}`,
      valueInputOption: "RAW",
      requestBody: { values: [OUTBOX_COLUMNS.map((c) => String(item[c]))] },
    });
  }

  /** Creates any missing tabs and writes the header rows. Used by `npm run setup:sheet`. */
  async ensureTabs(seedListings: Listing[]) {
    const meta = await this.sheets.spreadsheets.get({ spreadsheetId: this.spreadsheetId });
    const existing = new Set(meta.data.sheets?.map((s) => s.properties?.title));
    const missing = Object.values(TABS).filter((t) => !existing.has(t));
    if (missing.length) {
      await this.sheets.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests: missing.map((title) => ({ addSheet: { properties: { title } } })) },
      });
    }
    const headers: [string, string[]][] = [
      [TABS.listings, LISTING_COLUMNS],
      [TABS.leads, LEAD_COLUMNS],
      [TABS.outbox, OUTBOX_COLUMNS],
    ];
    for (const [tab, cols] of headers) {
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${tab}!A1`,
        valueInputOption: "RAW",
        requestBody: { values: [cols] },
      });
    }
    if (missing.includes(TABS.listings)) {
      for (const l of seedListings) await this.append(TABS.listings, LISTING_COLUMNS.map((c) => l[c]));
    }
    return missing;
  }
}
