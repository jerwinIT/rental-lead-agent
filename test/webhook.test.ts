import { createHmac } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentDeps, AgentResult, IncomingLead } from "../src/agent.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { parseServiceAccountKey } from "../src/store/sheetsStore.js";
import type { Lead } from "../src/store/types.js";

const APP_SECRET = "test-app-secret";
const VERIFY_TOKEN = "test-verify-token";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** Starts the app on a free port with a stand-in for handleLead. */
async function start(handleLead: (lead: IncomingLead) => Promise<void> = async () => {}) {
  const handled: IncomingLead[] = [];
  const deps = {
    config: loadConfig({ WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN }),
  } as AgentDeps;
  const { app, idle } = createApp(deps, {
    handleLead: async (lead) => {
      handled.push(lead);
      await handleLead(lead);
      return { lead: { id: "L1", status: "replied" } as Lead } as AgentResult;
    },
  });
  server = app.listen(0);
  await new Promise((resolve) => server!.once("listening", resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}/webhooks/whatsapp`;
  return { base, handled, idle };
}

function post(base: string, body: unknown, secret = APP_SECRET) {
  const raw = JSON.stringify(body);
  const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  return fetch(base, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    body: raw,
  });
}

/** The shape Meta sends for one incoming message. */
function payload(messages: object[], contacts = [{ wa_id: "16045550199", profile: { name: "Maria" } }]) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_ID",
        changes: [
          {
            field: "messages",
            value: { messaging_product: "whatsapp", metadata: { phone_number_id: "PN_ID" }, contacts, messages },
          },
        ],
      },
    ],
  };
}

const textMessage = (id: string, body = "Is the Vancouver room still free?") => ({
  from: "16045550199",
  id,
  timestamp: "1766160000",
  type: "text",
  text: { body },
});

describe("WhatsApp webhook", () => {
  it("answers Meta's verify handshake only with the right token", async () => {
    const { base } = await start();
    const ok = await fetch(`${base}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=12345`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");

    const bad = await fetch(`${base}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345`);
    expect(bad.status).toBe(403);
  });

  it("rejects a request with a missing or wrong signature", async () => {
    const { base, handled, idle } = await start();
    const unsigned = await fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload([textMessage("wamid.1")])),
    });
    expect(unsigned.status).toBe(401);
    expect((await post(base, payload([textMessage("wamid.1")]), "not-the-secret")).status).toBe(401);
    await idle();
    expect(handled).toHaveLength(0);
  });

  it("replies 200 before the agent finishes, then runs it with the lead's details", async () => {
    let finish!: () => void;
    const agentDone = new Promise<void>((resolve) => (finish = resolve));
    const { base, handled, idle } = await start(() => agentDone);

    const res = await post(base, payload([textMessage("wamid.1")]));
    expect(res.status).toBe(200); // the agent is still waiting on agentDone here
    await vi.waitFor(() => expect(handled).toHaveLength(1));
    expect(handled[0]).toEqual({
      contact: "+16045550199",
      channel: "whatsapp",
      message: "Is the Vancouver room still free?",
      name: "Maria",
    });
    finish();
    await idle();
  });

  it("handles a message once when Meta delivers it twice", async () => {
    const { base, handled, idle } = await start();
    await post(base, payload([textMessage("wamid.1")]));
    await post(base, payload([textMessage("wamid.1")]));
    await post(base, payload([textMessage("wamid.2", "And from Feb 1?")]));
    await idle();
    expect(handled.map((l) => l.message)).toEqual(["Is the Vancouver room still free?", "And from Feb 1?"]);
  });

  it("ignores receipts and non-text messages but still replies 200", async () => {
    const { base, handled, idle } = await start();
    const receipt = payload([]);
    (receipt.entry[0].changes[0].value as Record<string, unknown>).statuses = [{ id: "wamid.0", status: "read" }];
    expect((await post(base, receipt)).status).toBe(200);
    const image = { from: "16045550199", id: "wamid.3", type: "image", image: { id: "media1" } };
    expect((await post(base, payload([image]))).status).toBe(200);
    await idle();
    expect(handled).toHaveLength(0);
  });

  it("keeps going when one lead fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { base, handled, idle } = await start(async (lead) => {
      if (lead.message === "boom") throw new Error("model down");
    });
    await post(base, payload([textMessage("wamid.1", "boom"), textMessage("wamid.2", "hello")]));
    await idle();
    expect(handled.map((l) => l.message)).toEqual(["boom", "hello"]);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("service account key from an env var", () => {
  const key = { type: "service_account", client_email: "agent@proj.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n" };

  it("reads the key as JSON or as base64", () => {
    const json = JSON.stringify(key);
    expect(parseServiceAccountKey(json)).toEqual({ client_email: key.client_email, private_key: key.private_key });
    expect(parseServiceAccountKey(Buffer.from(json).toString("base64")).private_key).toContain("\nabc\n");
  });

  it("explains a bad key without printing it", () => {
    expect(() => parseServiceAccountKey("{not json")).toThrow(/not valid JSON/);
    expect(() => parseServiceAccountKey(JSON.stringify({ private_key: "secret-bits" }))).toThrow(/client_email/);
    expect(() => parseServiceAccountKey(JSON.stringify({ private_key: "secret-bits" }))).not.toThrow(/secret-bits/);
  });
});
