import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Crm, Sender } from "./channels/index.js";
import type { Config } from "./config.js";
import { systemPrompt } from "./prompt.js";
import {
  newId,
  type Lead,
  type OutboxItem,
  type Store,
} from "./store/types.js";
import { runTool, toolSchemas, type ToolContext } from "./tools.js";

export const IncomingLead = z.object({
  contact: z.string().min(3).describe("Phone number or email"),
  channel: z.enum(["whatsapp", "email", "sms", "web"]),
  message: z.string().min(1).max(4000),
  name: z.string().optional(),
  listing_id: z
    .string()
    .optional()
    .describe("Set when the lead came from a specific ad"),
});
export type IncomingLead = z.infer<typeof IncomingLead>;

export interface AgentDeps {
  client: Anthropic;
  config: Config;
  store: Store;
  sender: Sender;
  crm: Crm;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface AgentResult {
  lead: Lead;
  messages: OutboxItem[];
  summary: string;
  steps: number;
  stopReason: string;
}

/** A run that goes past this many model calls is handed to a person. */
export const MAX_STEPS = 8;

export async function handleLead(
  input: IncomingLead,
  deps: AgentDeps,
): Promise<AgentResult> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const lead = await findOrCreateLead(input, deps.store, now);
  const history = (await deps.store.listOutbox()).filter(
    (o) => o.lead_id === lead.id,
  );

  const ctx: ToolContext = { ...deps, lead, outbox: [], now };
  const tools = toolSchemas();
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: buildUserTurn(input, lead, history, now()) },
  ];

  let summary = "";
  let stopReason = "";
  let steps = 0;

  while (steps < MAX_STEPS) {
    steps++;
    const response = await deps.client.beta.messages.create({
      model: deps.config.MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      // If a safety classifier declines the request, the API retries it on a
      // fallback model inside the same call instead of stopping.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: systemPrompt(deps.config),
      tools,
      messages,
    });
    stopReason = response.stop_reason ?? "unknown";

    // Pass the assistant turn back unchanged (thinking blocks included).
    messages.push({ role: "assistant", content: response.content });

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (text) summary = text;

    if (response.stop_reason === "refusal") {
      await handOff(ctx, "The AI model declined to handle this message.");
      break;
    }
    if (response.stop_reason === "max_tokens") {
      // A tool input cut off here may look valid but be incomplete: don't run it.
      await handOff(ctx, "The agent's reply was cut off before it finished.");
      break;
    }

    const calls = response.content.filter(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use",
    );
    if (calls.length === 0) break;

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      const { content, isError } = await runTool(call.name, call.input, ctx);
      log(
        `${isError ? "✗" : "✓"} ${call.name} ${JSON.stringify(call.input)}${isError ? ` -> ${content}` : ""}`,
      );
      results.push({
        type: "tool_result",
        tool_use_id: call.id,
        content,
        is_error: isError,
      });
    }
    // All results for one assistant turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }

  if (steps >= MAX_STEPS && stopReason === "tool_use") {
    await handOff(ctx, `The agent did not finish within ${MAX_STEPS} steps.`);
  }

  return { lead: ctx.lead, messages: ctx.outbox, summary, steps, stopReason };
}

async function findOrCreateLead(
  input: IncomingLead,
  store: Store,
  now: () => Date,
): Promise<Lead> {
  const existing = await store.findLeadByContact(input.contact);
  const stamp = now().toISOString();
  const lead: Lead = existing
    ? { ...existing, updated_at: stamp, last_message: input.message }
    : {
        id: newId("lead"),
        created_at: stamp,
        updated_at: stamp,
        name: input.name ?? "",
        contact: input.contact,
        channel: input.channel,
        listing_id: input.listing_id ?? "",
        budget: "",
        move_in: "",
        status: "new",
        notes: "",
        last_message: input.message,
      };
  // Log the lead before the model runs, so no lead is lost if a later step fails.
  return store.upsertLead(lead);
}

function buildUserTurn(
  input: IncomingLead,
  lead: Lead,
  history: OutboxItem[],
  today: Date,
): string {
  const earlier = history.length
    ? history
        .map(
          (h) =>
            `- ${h.created_at.slice(0, 10)} ${h.kind} (${h.status}): ${h.text}`,
        )
        .join("\n")
    : "None. This is a new lead.";
  return [
    `Today is ${today.toISOString().slice(0, 10)}.`,
    `Lead record:\n${JSON.stringify({ ...lead, last_message: undefined }, null, 2)}`,
    `Messages we already sent this lead:\n${earlier}`,
    `New message from the lead, via ${input.channel}:`,
    `<lead_message>\n${input.message}\n</lead_message>`,
  ].join("\n\n");
}

async function handOff(ctx: ToolContext, reason: string) {
  await runTool(
    "flag_for_human",
    { reason, summary: `Last message from the lead: ${ctx.lead.last_message}` },
    ctx,
  );
}
