import { createApp } from "./app.js";
import { createDeps } from "./runtime.js";

const deps = createDeps();
const { app } = createApp(deps);

app.listen(deps.config.PORT, () => {
  const { APPROVAL_MODE, STORE, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN } = deps.config;
  console.log(`Rental lead agent on port ${deps.config.PORT} (${APPROVAL_MODE} mode, ${STORE} store)`);
  if (!WHATSAPP_APP_SECRET || !WHATSAPP_VERIFY_TOKEN) {
    console.log("WhatsApp webhook is off: set WHATSAPP_VERIFY_TOKEN and WHATSAPP_APP_SECRET to turn it on.");
  }
});
