import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { createStore, type Lead, type OutboxItem } from "./store/index.js";

/**
 * Report built straight from the sheet: plain counts, no AI, so the numbers
 * are always exact. (The Apps Script version emails the same thing.)
 *
 * It covers a rolling window ending now (24 hours by default) rather than a
 * calendar day, so it's right whatever time zone it runs in: a report sent at
 * 8 AM covers everything since 8 AM yesterday.
 */
export function buildReport(
  leads: Lead[],
  outbox: OutboxItem[],
  now: Date = new Date(),
  hours = 24,
): string {
  const since = now.getTime() - hours * 60 * 60 * 1000;
  const inWindow = (stamp: string) => {
    const t = new Date(stamp).getTime();
    return t > since && t <= now.getTime();
  };

  const recent = leads.filter((l) => inWindow(l.created_at));
  const byStatus = new Map<string, number>();
  for (const l of recent) byStatus.set(l.status, (byStatus.get(l.status) ?? 0) + 1);

  // These are open items, so they count regardless of when they were created.
  const drafts = outbox.filter((o) => o.status === "draft");
  const needsHuman = leads.filter((l) => l.status === "needs_human");
  const failed = outbox.filter((o) => o.status === "failed" && inWindow(o.created_at));

  const lines = [
    `Lead report: last ${hours} hours, up to ${now.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    `New leads: ${recent.length}`,
    ...[...byStatus].map(([status, n]) => `  ${status}: ${n}`),
    `Messages waiting for approval: ${drafts.length}`,
    `Messages that failed to send: ${failed.length}`,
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

// npm run report        -> last 24 hours
// npm run report 168    -> last 7 days
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const hours = Number(process.argv[2] ?? 24);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("Usage: npm run report [hours]");
  const store = createStore(loadConfig());
  console.log(buildReport(await store.listLeads(), await store.listOutbox(), new Date(), hours));
}
