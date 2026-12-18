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
