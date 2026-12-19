import "dotenv/config";
import { z } from "zod";

const Env = z.object({
  MODEL: z.string().default("claude-opus-5-5"),
  // draft: every outgoing message waits in the Outbox for a person to approve.
  // auto: messages are sent right away through the lead's channel.
  APPROVAL_MODE: z.enum(["draft", "auto"]).default("draft"),
  STORE: z.enum(["local", "sheets"]).default("local"),
  LOCAL_STORE_PATH: z.string().default("data/store.json"),
  GOOGLE_SHEET_ID: z.string().optional(),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  // The key file's contents (or base64 of them), for hosts with no file system, like Railway.
  // Wins over GOOGLE_APPLICATION_CREDENTIALS when both are set.
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  TENANT_FORM_URL: z.string().url().default("https://forms.gle/your-tenant-form"),
  // Optional Google Forms field that gets the lead's reference, e.g. entry.1077597285.
  TENANT_FORM_REF_FIELD: z.string().regex(/^entry\.\d+$/, "should look like entry.123456789").optional(),
  COMPANY_NAME: z.string().default("Maple Rooms"),
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  // Incoming WhatsApp webhook: the token you type into Meta's webhook settings,
  // and the Meta app's secret, used to check each request's X-Hub-Signature-256.
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().optional(),
  GHL_API_KEY: z.string().optional(),
  GHL_LOCATION_ID: z.string().optional(),
  WEBHOOK_SECRET: z.string().optional(),
  PORT: z.coerce.number().default(3000),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings in .env as "not set".
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ""));
  return Env.parse(cleaned);
}
