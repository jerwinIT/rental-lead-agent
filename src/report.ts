import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { createStore, type Lead, type OutboxItem } from "./store/index.js";

/**
 * Daily report built straight from the sheet: plain counts, no AI, so the
 * numbers are always exact. (The Apps Script version emails the same thing.)
 */
export function buildReport(leads: Lead[], outbox: OutboxItem[], day: string): string {
  const today = leads.filter((l) => l.created_at.startsWith(day));
  const byStatus = new Map<string, number>();
  for (const l of today) byStatus.set(l.status, (byStatus.get(l.status) ?? 0) + 1);

  const drafts = outbox.filter((o) => o.status === "draft");
  const failed = outbox.filter((o) => o.status === "failed" && o.created_at.startsWith(day));
  const needsHuman = leads.filter((l) => l.status === "needs_human");

  const lines = [
    `Lead report for ${day}`,
    "",
    `New leads today: ${today.length}`,
    ...[...byStatus].map(([status, n]) => `  ${status}: ${n}`),
    `Messages waiting for approval: ${drafts.length}`,
    `Messages that failed to send today: ${failed.length}`,
    `Leads waiting for a person: ${needsHuman.length}`,
  ];
  if (needsHuman.length) {
    lines.push("", "Needs a person:");
    for (const l of needsHuman) lines.push(`  ${l.id} ${l.name || l.contact}: ${l.notes || l.last_message}`);
  }
  if (failed.length) {
    lines.push("", "Failed sends:");
    for (const f of failed) lines.push(`  ${f.lead_id} via ${f.channel}: ${f.error}`);
  }
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const store = createStore(loadConfig());
  const day = process.argv[2] ?? new Date().toISOString().slice(0, 10);
  console.log(buildReport(await store.listLeads(), await store.listOutbox(), day));
}
