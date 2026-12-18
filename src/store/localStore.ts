import { promises as fs } from "node:fs";
import path from "node:path";
import { normalizeContact, type Lead, type Listing, type OutboxItem, type Store } from "./types.js";

interface Data {
  listings: Listing[];
  leads: Lead[];
  outbox: OutboxItem[];
}

/**
 * A JSON file standing in for the Google Sheet, so the agent runs with no
 * Google setup. Listings are seeded from data/listings.json on first use.
 */
export class LocalStore implements Store {
  constructor(
    private file: string,
    private seedFile = "data/listings.json",
  ) {}

  private async read(): Promise<Data> {
    try {
      return JSON.parse(await fs.readFile(this.file, "utf8")) as Data;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      const listings = JSON.parse(await fs.readFile(this.seedFile, "utf8")) as Listing[];
      return { listings, leads: [], outbox: [] };
    }
  }

  private async write(data: Data): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(data, null, 2));
  }

  async listListings() {
    return (await this.read()).listings;
  }

  async findLeadByContact(contact: string) {
    const key = normalizeContact(contact);
    return (await this.read()).leads.find((l) => normalizeContact(l.contact) === key);
  }

  async getLead(id: string) {
    return (await this.read()).leads.find((l) => l.id === id);
  }

  async upsertLead(lead: Lead) {
    const data = await this.read();
    const i = data.leads.findIndex((l) => l.id === lead.id);
    if (i >= 0) data.leads[i] = lead;
    else data.leads.push(lead);
    await this.write(data);
    return lead;
  }

  async listLeads() {
    return (await this.read()).leads;
  }

  async addOutbox(item: OutboxItem) {
    const data = await this.read();
    data.outbox.push(item);
    await this.write(data);
  }

  async listOutbox() {
    return (await this.read()).outbox;
  }

  async updateOutbox(item: OutboxItem) {
    const data = await this.read();
    const i = data.outbox.findIndex((o) => o.id === item.id);
    if (i < 0) throw new Error(`No outbox item ${item.id}`);
    data.outbox[i] = item;
    await this.write(data);
  }
}
