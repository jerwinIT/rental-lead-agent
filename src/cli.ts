import { parseArgs } from "node:util";
import { handleLead, IncomingLead } from "./agent.js";
import { createDeps } from "./runtime.js";

// npm run lead -- --contact "+1 604 555 0199" --channel whatsapp --message "Hi, is the Collingwood room still available?"
const { values } = parseArgs({
  options: {
    contact: { type: "string" },
    channel: { type: "string", default: "whatsapp" },
    message: { type: "string" },
    name: { type: "string" },
    listing: { type: "string" },
  },
});

const input = IncomingLead.parse({
  contact: values.contact,
  channel: values.channel,
  message: values.message,
  name: values.name,
  listing_id: values.listing,
});

const deps = createDeps((line) => console.log(`  ${line}`));
console.log(`Lead from ${input.contact} (${input.channel}), approval mode: ${deps.config.APPROVAL_MODE}\n`);

const result = await handleLead(input, deps);

console.log(`\nLead ${result.lead.id}: status ${result.lead.status}, ${result.steps} model calls`);
for (const m of result.messages) {
  console.log(`\n--- ${m.kind} [${m.status}] ---\n${m.text}`);
}
console.log(`\nSummary for the team: ${result.summary}`);
