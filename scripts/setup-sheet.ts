import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config.js";
import { SheetsStore } from "../src/store/sheetsStore.js";
import type { Listing } from "../src/store/types.js";

// Creates the Listings, Leads and Outbox tabs with header rows,
// and fills Listings with the sample rooms if the tab is new.
const config = loadConfig();
if (!config.GOOGLE_SHEET_ID) throw new Error("Set GOOGLE_SHEET_ID in .env first");

const store = new SheetsStore(config.GOOGLE_SHEET_ID, {
  json: config.GOOGLE_SERVICE_ACCOUNT_JSON,
  keyFile: config.GOOGLE_APPLICATION_CREDENTIALS,
});
const seed = JSON.parse(readFileSync("data/listings.json", "utf8")) as Listing[];
const created = await store.ensureTabs(seed);
console.log(created.length ? `Created tabs: ${created.join(", ")}` : "All tabs already existed; headers refreshed.");
