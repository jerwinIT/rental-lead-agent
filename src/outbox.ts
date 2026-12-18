import { pathToFileURL } from "node:url";
import type { Sender } from "./channels/index.js";
import type { OutboxItem, Store } from "./store/types.js";

/**
 * Sends every Outbox message a teammate has marked "approved" in the sheet.
 * Each message is sent at most once: its row moves to "sent" or "failed".
 */
export async function sendApproved(store: Store, sender: Sender): Promise<OutboxItem[]> {
  const approved = (await store.listOutbox()).filter((o) => o.status === "approved");
  const done: OutboxItem[] = [];
  for (const item of approved) {
    const next: OutboxItem = { ...item };
    try {
      await sender.send(item);
      next.status = "sent";
      next.error = "";
    } catch (err) {
      next.status = "failed";
      next.error = err instanceof Error ? err.message : String(err);
    }
    await store.updateOutbox(next);
    done.push(next);
  }
  return done;
}

// npm run send-approved: the same step as the sheet menu, run from this machine.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { createDeps } = await import("./runtime.js");
  const deps = createDeps();
  const done = await sendApproved(deps.store, deps.sender);
  console.log(done.length ? done.map((d) => `${d.id} -> ${d.status}${d.error ? ` (${d.error})` : ""}`).join("\n") : "No approved messages to send.");
}
