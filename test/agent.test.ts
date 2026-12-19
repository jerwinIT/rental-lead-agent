import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleLead, type AgentDeps } from "../src/agent.js";
import type { Sender } from "../src/channels/index.js";
import { loadConfig } from "../src/config.js";
import { sendApproved } from "../src/outbox.js";
import { buildReport } from "../src/report.js";
import { LocalStore } from "../src/store/localStore.js";
import { normalizeContact, type Lead } from "../src/store/types.js";

type Block = Anthropic.Beta.BetaContentBlock;
let callId = 0;
const toolUse = (name: string, input: unknown): Block =>
  ({ type: "tool_use", id: `toolu_${++callId}`, name, input }) as Block;
const text = (t: string): Block => ({ type: "text", text: t, citations: null }) as Block;

/** A stand-in for the Claude API that replies with a fixed script, one response per call. */
function scriptedClient(turns: { content: Block[]; stop_reason: string }[]) {
  const requests: { messages: Anthropic.Beta.BetaMessageParam[] }[] = [];
  const create = vi.fn(async (params: { messages: Anthropic.Beta.BetaMessageParam[] }) => {
    // Copy the request: the agent keeps appending to the same messages array.
    requests.push(structuredClone(params));
    const turn = turns.shift();
    if (!turn) throw new Error("model called more times than scripted");
    return { ...turn, id: "msg", role: "assistant", model: "test" };
  });
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, requests };
}

const NOW = new Date("2026-12-18T17:00:00Z");
let deps: AgentDeps;
let store: LocalStore;
let sent: string[];

function setup(turns: { content: Block[]; stop_reason: string }[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "lead-agent-"));
  store = new LocalStore(path.join(dir, "store.json"));
  sent = [];
  const sender: Sender = { send: async (item) => void sent.push(item.text) };
  const { client, requests } = scriptedClient(turns);
  deps = {
    client,
    config: loadConfig({ TENANT_FORM_URL: "https://forms.gle/test-form", ...env }),
    store,
    sender,
    crm: { upsertContact: async () => {} },
    now: () => NOW,
  };
  return requests;
}

const lead = {
  contact: "+1 (604) 555-0199",
  channel: "whatsapp" as const,
  message: "Hi! Looking for a furnished room in Vancouver under $1,200 from Jan 1. Can I apply?",
};

beforeEach(() => {
  callId = 0;
});

describe("handleLead", () => {
  it("searches, saves the lead and drafts the tenant form for approval", async () => {
    const requests = setup([
      { content: [toolUse("search_listings", { city: "Vancouver", max_rent: 1200, move_in_by: "2027-01-01" })], stop_reason: "tool_use" },
      { content: [toolUse("update_lead", { budget: "$1,200/month", move_in: "2027-01-01", listing_id: "VAN-101" })], stop_reason: "tool_use" },
      { content: [toolUse("send_tenant_form", { intro: "Yes! The Collingwood room (VAN-101) is $1,150 with utilities." })], stop_reason: "tool_use" },
      { content: [text("Lead wants VAN-101 from Jan 1; tenant form drafted.")], stop_reason: "end_turn" },
    ]);

    const result = await handleLead(lead, deps);

    // The search tool returned only the room that fits.
    const secondCall = requests[1];
    const searchResult = JSON.stringify(secondCall.messages.at(-1));
    expect(searchResult).toContain("VAN-101");
    expect(searchResult).not.toContain("VAN-102"); // over budget and too late

    expect(result.lead.status).toBe("form_sent");
    expect(result.lead.listing_id).toBe("VAN-101");
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({ kind: "tenant_form", status: "draft" });
    expect(result.messages[0].text).toContain("https://forms.gle/test-form");
    expect(result.messages[0].text).toContain(result.lead.id);
    expect(sent).toEqual([]); // draft mode: nothing leaves until a person approves
    expect(result.summary).toContain("VAN-101");
  });

  it("fills in the lead's reference in the form link when the field is set", async () => {
    setup(
      [
        { content: [toolUse("send_tenant_form", { intro: "Here's the application form." })], stop_reason: "tool_use" },
        { content: [text("Form drafted.")], stop_reason: "end_turn" },
      ],
      { TENANT_FORM_URL: "https://docs.google.com/forms/d/e/abc/viewform", TENANT_FORM_REF_FIELD: "entry.123" },
    );
    const result = await handleLead(lead, deps);
    expect(result.messages[0].text).toContain(
      `https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.123=${result.lead.id}`,
    );
  });

  it("keeps a lead who already applied as applied", async () => {
    setup([
      { content: [text("First message logged.")], stop_reason: "end_turn" },
      { content: [toolUse("update_lead", { status: "replied", notes: "Asked about parking." })], stop_reason: "tool_use" },
      { content: [toolUse("send_tenant_form", { intro: "Here's the form again." })], stop_reason: "tool_use" },
      { content: [text("Answered.")], stop_reason: "end_turn" },
    ]);
    const first = await handleLead(lead, deps);
    await store.upsertLead({ ...first.lead, status: "applied" }); // what the sheet does when the form comes back

    const second = await handleLead({ ...lead, message: "Is there parking?" }, deps);
    expect(second.lead.status).toBe("applied");
    expect(second.lead.notes).toBe("Asked about parking."); // other fields still update
    expect((await store.getLead(first.lead.id))?.status).toBe("applied");
  });

  it("sends right away in auto mode", async () => {
    setup(
      [
        { content: [toolUse("send_message", { text: "Hi! What's your budget and move-in date?" })], stop_reason: "tool_use" },
        { content: [text("Asked for budget and date.")], stop_reason: "end_turn" },
      ],
      { APPROVAL_MODE: "auto" },
    );
    const result = await handleLead({ ...lead, message: "Is a room available?" }, deps);
    expect(sent).toEqual(["Hi! What's your budget and move-in date?"]);
    expect(result.messages[0].status).toBe("sent");
    expect(result.lead.status).toBe("replied");
  });

  it("reuses the same lead when the number is written differently", async () => {
    setup([
      { content: [text("First message logged.")], stop_reason: "end_turn" },
      { content: [text("Second message logged.")], stop_reason: "end_turn" },
    ]);
    const first = await handleLead(lead, deps);
    const second = await handleLead({ ...lead, contact: "604-555-0199", message: "Any update?" }, deps);
    expect(second.lead.id).toBe(first.lead.id);
    expect(await store.listLeads()).toHaveLength(1);
    expect(normalizeContact("+1 604 555 0199")).toBe(normalizeContact("6045550199"));
  });

  it("returns bad tool input to the model as an error instead of running it", async () => {
    const requests = setup([
      { content: [toolUse("send_message", { text: "" })], stop_reason: "tool_use" },
      { content: [text("Gave up.")], stop_reason: "end_turn" },
    ]);
    const result = await handleLead(lead, deps);
    const followUp = requests[1];
    const toolResult = (followUp.messages.at(-1)!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0];
    expect(toolResult.is_error).toBe(true);
    expect(String(toolResult.content)).toContain("Invalid input");
    expect(result.messages).toHaveLength(0);
  });

  it("caps how many messages one run can send", async () => {
    setup([
      {
        content: [
          toolUse("send_message", { text: "one" }),
          toolUse("send_message", { text: "two" }),
          toolUse("send_message", { text: "three" }),
        ],
        stop_reason: "tool_use",
      },
      { content: [text("done")], stop_reason: "end_turn" },
    ]);
    const result = await handleLead(lead, deps);
    expect(result.messages.map((m) => m.text)).toEqual(["one", "two"]);
  });

  it("hands the lead to a person when the model declines", async () => {
    setup([{ content: [], stop_reason: "refusal" }]);
    const result = await handleLead(lead, deps);
    expect(result.lead.status).toBe("needs_human");
    expect(result.messages[0]).toMatchObject({ kind: "handoff", status: "flagged" });
  });

  it("never runs tools from a reply that was cut off", async () => {
    setup([{ content: [toolUse("send_message", { text: "Hi, the room is" })], stop_reason: "max_tokens" }]);
    const result = await handleLead(lead, deps);
    expect(result.messages.map((m) => m.kind)).toEqual(["handoff"]);
    expect(sent).toEqual([]);
  });
});

describe("approval and reporting", () => {
  it("sends approved drafts once and reports the day", async () => {
    setup([
      { content: [toolUse("send_message", { text: "Hello!" })], stop_reason: "tool_use" },
      { content: [text("ok")], stop_reason: "end_turn" },
    ]);
    const { messages } = await handleLead(lead, deps);
    await store.updateOutbox({ ...messages[0], status: "approved" });

    const first = await sendApproved(store, deps.sender);
    const second = await sendApproved(store, deps.sender);
    expect(first.map((m) => m.status)).toEqual(["sent"]);
    expect(second).toEqual([]);
    expect(sent).toEqual(["Hello!"]);

    const report = buildReport(await store.listLeads(), await store.listOutbox(), NOW);
    expect(report).toContain("New leads: 1");
    expect(report).toContain("replied: 1");
    expect(report).toContain("Messages waiting for approval: 0");
  });

  it("reports a rolling 24 hours, not a calendar day", () => {
    const at = (iso: string, status: Lead["status"]) =>
      ({ id: iso, created_at: iso, status, name: "", contact: "x", notes: "", last_message: "" }) as Lead;
    const leads = [
      at("2026-12-17T23:30:00Z", "replied"), // yesterday in UTC, 1 hour before the report: counted
      at("2026-12-17T00:15:00Z", "replied"), // just over 24 hours ago: not counted
      at("2026-12-10T08:00:00Z", "needs_human"), // old, but still open: listed under "Needs a person"
    ];
    // 8:30 AM in Manila is 00:30 UTC, when a calendar-day report would see almost nothing.
    const report = buildReport(leads, [], new Date("2026-12-18T00:30:00Z"));
    expect(report).toContain("New leads: 1");
    expect(report).toContain("Leads waiting for a person: 1");
    expect(buildReport(leads, [], new Date("2026-12-18T00:30:00Z"), 24 * 14)).toContain("New leads: 3");
  });
});
