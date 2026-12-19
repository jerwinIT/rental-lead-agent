import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Crm, Sender } from "./channels/index.js";
import type { Config } from "./config.js";
import { newId, type Lead, type OutboxItem, type Store } from "./store/types.js";

/** What every tool can reach while the agent works on one lead. */
export interface ToolContext {
  config: Config;
  store: Store;
  sender: Sender;
  crm: Crm;
  lead: Lead;
  /** Messages created during this run, for the run summary. */
  outbox: OutboxItem[];
  now: () => Date;
}

interface ToolDef<S extends z.ZodObject> {
  name: string;
  description: string;
  input: S;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
}

const tool = <S extends z.ZodObject>(def: ToolDef<S>) => def;

/** Most messages a single run may send, so a confused model can't spam a lead. */
export const MAX_MESSAGES_PER_RUN = 2;

const searchListings = tool({
  name: "search_listings",
  description:
    "Search the company's rooms that are still available. Every filter is optional; call with no filters to see all available rooms. " +
    "Only describe rooms this tool returns, using its exact rent, dates and details.",
  input: z.object({
    city: z.string().optional().describe("City, e.g. Vancouver, Burnaby, Toronto, Calgary"),
    max_rent: z.number().optional().describe("Highest monthly rent in CAD the lead can pay"),
    move_in_by: z.string().optional().describe("Lead's move-in date, YYYY-MM-DD. Returns rooms available on or before it."),
    furnished: z.boolean().optional(),
    listing_id: z.string().optional().describe("Exact listing id, if the lead named one"),
  }),
  async run(input, ctx) {
    const all = await ctx.store.listListings();
    if (input.listing_id) {
      const hit = all.find((l) => l.id.toLowerCase() === input.listing_id!.toLowerCase());
      return hit ? [hit] : { result: "No listing with that id." };
    }
    const matches = all.filter(
      (l) =>
        l.status === "available" &&
        (!input.city || l.city.toLowerCase() === input.city.toLowerCase()) &&
        (input.max_rent === undefined || l.rent <= input.max_rent) &&
        (!input.move_in_by || l.available_from <= input.move_in_by) &&
        (input.furnished === undefined || l.furnished === input.furnished),
    );
    return matches.length ? matches : { result: "No available rooms match these filters." };
  },
});

const updateLead = tool({
  name: "update_lead",
  description:
    "Save what you learned about the lead to the Leads sheet (and the CRM). Only include fields the lead actually told you or that you decided. " +
    "Call it once you know their details, before you reply.",
  input: z.object({
    name: z.string().optional(),
    listing_id: z.string().optional().describe("The room they're interested in"),
    budget: z.string().optional().describe("Their budget as they said it, e.g. '$1,200/month'"),
    move_in: z.string().optional().describe("Move-in date, YYYY-MM-DD when known"),
    status: z.enum(["new", "replied", "form_sent", "needs_human", "not_a_fit"]).optional(),
    notes: z.string().optional().describe("One or two lines a teammate would want to know"),
  }),
  async run(input, ctx) {
    // "applied" comes from the submitted form; the model can't move a lead out of it.
    const changes = ctx.lead.status === "applied" ? { ...input, status: undefined } : input;
    const updated: Lead = {
      ...ctx.lead,
      ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined && v !== "")),
      updated_at: ctx.now().toISOString(),
    };
    await ctx.store.upsertLead(updated);
    ctx.lead = updated;
    await ctx.crm.upsertContact(updated);
    return { saved: true, lead: updated };
  },
});

async function queueOrSend(
  ctx: ToolContext,
  kind: OutboxItem["kind"],
  text: string,
): Promise<OutboxItem> {
  const sent = ctx.outbox.filter((o) => o.kind !== "handoff").length;
  if (kind !== "handoff" && sent >= MAX_MESSAGES_PER_RUN) {
    throw new Error(`Limit reached: at most ${MAX_MESSAGES_PER_RUN} messages to a lead per run.`);
  }
  const item: OutboxItem = {
    id: newId("msg"),
    created_at: ctx.now().toISOString(),
    lead_id: ctx.lead.id,
    channel: ctx.lead.channel,
    to: ctx.lead.contact,
    kind,
    text,
    status: kind === "handoff" ? "flagged" : "draft",
    error: "",
  };
  if (kind !== "handoff" && ctx.config.APPROVAL_MODE === "auto") {
    try {
      await ctx.sender.send(item);
      item.status = "sent";
    } catch (err) {
      item.status = "failed";
      item.error = err instanceof Error ? err.message : String(err);
    }
  }
  await ctx.store.addOutbox(item);
  ctx.outbox.push(item);

  // Keep the lead's status in step with what was sent, so the sheet is right
  // even if the model forgets to update it.
  // A lead who already applied stays "applied".
  const status =
    kind === "tenant_form" && ctx.lead.status !== "applied" ? "form_sent"
    : kind === "reply" && ctx.lead.status === "new" ? "replied"
    : undefined;
  if (status) {
    ctx.lead = { ...ctx.lead, status, updated_at: ctx.now().toISOString() };
    await ctx.store.upsertLead(ctx.lead);
  }
  return item;
}

const sendMessage = tool({
  name: "send_message",
  description:
    "Reply to the lead on the channel they used. Write it the way a friendly, brief leasing assistant texts: plain sentences, no markdown, under 120 words. " +
    "Depending on settings it is sent now or saved as a draft for a teammate to approve; the result says which.",
  input: z.object({ text: z.string().min(1).max(1200) }),
  async run(input, ctx) {
    const item = await queueOrSend(ctx, "reply", input.text);
    return { status: item.status, error: item.error || undefined };
  },
});

/** The form link, with the lead's reference filled in when the form has a field for it. */
export function tenantFormLink(config: Config, leadId: string): string {
  if (!config.TENANT_FORM_REF_FIELD) return config.TENANT_FORM_URL;
  const url = new URL(config.TENANT_FORM_URL);
  url.searchParams.set("usp", "pp_url");
  url.searchParams.set(config.TENANT_FORM_REF_FIELD, leadId);
  return url.toString();
}

const sendTenantForm = tool({
  name: "send_tenant_form",
  description:
    "Send the tenant application form. Use it when the lead wants to apply or book a viewing for a room that fits their budget and dates. " +
    "Give a short intro line; the form link and their reference number are added for you. This counts as your reply.",
  input: z.object({ intro: z.string().min(1).max(400) }),
  async run(input, ctx) {
    // The intro usually ends by pointing at the form, so the link follows it directly.
    const text = `${input.intro}\n${tenantFormLink(ctx.config, ctx.lead.id)}\n\nYour reference: ${ctx.lead.id}`;
    const item = await queueOrSend(ctx, "tenant_form", text);
    return { status: item.status, error: item.error || undefined };
  },
});

const flagForHuman = tool({
  name: "flag_for_human",
  description:
    "Hand the lead to a person. Use it for anything you can't answer from the listings or that needs a decision: " +
    "negotiating rent, pets or other exceptions, complaints, legal or payment questions, current tenants, or a message you can't understand.",
  input: z.object({
    reason: z.string().describe("Why a person needs to look, in one line"),
    summary: z.string().describe("What the lead wants and what you've already told them"),
  }),
  async run(input, ctx) {
    await queueOrSend(ctx, "handoff", `${input.reason}\n\n${input.summary}`);
    const updated: Lead = { ...ctx.lead, status: "needs_human", updated_at: ctx.now().toISOString() };
    await ctx.store.upsertLead(updated);
    ctx.lead = updated;
    await ctx.crm.upsertContact(updated);
    return { flagged: true };
  },
});

export const TOOLS = [searchListings, updateLead, sendMessage, sendTenantForm, flagForHuman] as ToolDef<z.ZodObject>[];

/** Tool definitions in the shape the Messages API takes. */
export function toolSchemas(): Anthropic.Beta.BetaTool[] {
  return TOOLS.map((t) => {
    const { $schema: _ignored, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>;
    return {
      name: t.name,
      description: t.description,
      input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
    };
  });
}

/**
 * Validates the model's input against the tool's schema, then runs it.
 * Problems come back as error results the model can read and fix, never as crashes.
 */
export async function runTool(
  name: string,
  rawInput: unknown,
  ctx: ToolContext,
): Promise<{ content: string; isError: boolean }> {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return { content: `Unknown tool: ${name}`, isError: true };
  const parsed = def.input.safeParse(rawInput);
  if (!parsed.success) {
    return { content: `Invalid input: ${z.prettifyError(parsed.error)}`, isError: true };
  }
  try {
    return { content: JSON.stringify(await def.run(parsed.data, ctx)), isError: false };
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), isError: true };
  }
}
