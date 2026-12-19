import type { Config } from "../config.js";
import { LocalStore } from "./localStore.js";
import { SheetsStore } from "./sheetsStore.js";
import type { Store } from "./types.js";

export function createStore(config: Config): Store {
  if (config.STORE === "sheets") {
    if (!config.GOOGLE_SHEET_ID) throw new Error("STORE=sheets needs GOOGLE_SHEET_ID in .env");
    return new SheetsStore(config.GOOGLE_SHEET_ID, {
      json: config.GOOGLE_SERVICE_ACCOUNT_JSON,
      keyFile: config.GOOGLE_APPLICATION_CREDENTIALS,
    });
  }
  return new LocalStore(config.LOCAL_STORE_PATH);
}

export * from "./types.js";
