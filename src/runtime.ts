import Anthropic from "@anthropic-ai/sdk";
import type { AgentDeps } from "./agent.js";
import { createCrm, createSender } from "./channels/index.js";
import { loadConfig } from "./config.js";
import { createStore } from "./store/index.js";

/** Wires the real client, store and channels from .env. */
export function createDeps(log: (line: string) => void = console.log): AgentDeps {
  const config = loadConfig();
  return {
    client: new Anthropic(),
    config,
    store: createStore(config),
    sender: createSender(config),
    crm: createCrm(config),
    log,
  };
}
