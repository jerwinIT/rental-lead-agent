# Deploy to Railway and connect WhatsApp

Puts the server online and connects the incoming WhatsApp webhook (US-23, US-26), so a WhatsApp message to your business number becomes a lead in the sheet and a draft reply in the Outbox.

Commands are for PowerShell, run from the project folder.

## 1. Get the values ready

You'll paste these into Railway in step 2.

| Variable | Where it comes from |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude Console → API keys. (`ant auth login` only works on your own computer.) |
| `GOOGLE_SHEET_ID` | Your sheet's URL, between `/d/` and `/edit`. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Your key file, base64-encoded (below). |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta app → **WhatsApp → API Setup**, under the "From" number. |
| `WHATSAPP_TOKEN` | Same page. The temporary token there lasts 24 hours; see step 5 for one that doesn't expire. |
| `WHATSAPP_APP_SECRET` | Meta app → **App settings → Basic → App secret → Show**. |
| `WHATSAPP_VERIFY_TOKEN` | Any random string you make up (below). |
| `WEBHOOK_SECRET` | Another random string, for `/leads` and the sheet's send button. |

Copy the service account key to the clipboard as base64 (base64 avoids problems with quotes and newlines in Railway's editor):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("service-account.json")) | Set-Clipboard
```

Make a random string for each of the two tokens:

```powershell
[guid]::NewGuid().ToString("N")
```

Never commit these values or paste them into chat. They only go in Railway's Variables tab and your local `.env`.

## 2. Deploy on Railway

1. Push the project to GitHub (`.env` and `service-account.json` are gitignored, so they stay on your computer).
2. On [railway.com](https://railway.com), **New Project → Deploy from GitHub repo** and pick the repo. Railway runs `npm install` and then `npm start`.
3. Open the service's **Variables** tab, choose **Raw Editor**, and paste:

   ```
   ANTHROPIC_API_KEY=
   MODEL=claude-opus-5-5
   APPROVAL_MODE=draft
   STORE=sheets
   GOOGLE_SHEET_ID=
   GOOGLE_SERVICE_ACCOUNT_JSON=
   COMPANY_NAME=Maple Rooms
   TENANT_FORM_URL=
   TENANT_FORM_REF_FIELD=
   WHATSAPP_TOKEN=
   WHATSAPP_PHONE_NUMBER_ID=
   WHATSAPP_VERIFY_TOKEN=
   WHATSAPP_APP_SECRET=
   WEBHOOK_SECRET=
   ```

   Fill in the values and save. Don't set `PORT`; Railway sets it. Keep `STORE=sheets`: Railway's disk is wiped on every deploy, so `STORE=local` would lose leads.
4. **Settings → Networking → Generate Domain.** You get a URL like `https://rental-lead-agent-production.up.railway.app`.
5. Open `https://<your domain>/health`. You should see `{"ok":true,"mode":"draft","store":"sheets"}`.
6. Check **Deployments → View logs**. There should be no line saying the WhatsApp webhook is off.

Keep the service at one replica (the default): duplicate message IDs are remembered in memory, per server.

## 3. Connect the webhook in your Meta app

1. Go to [developers.facebook.com](https://developers.facebook.com) → **My Apps** → your app. In apps made with use cases, go to **Use cases → Connect with customers through WhatsApp → Customize → Step 2. Production setup → Configure Webhooks**. In older apps it's **WhatsApp → Configuration**.
2. Fill in:
   - **Callback URL:** `https://<your domain>/webhooks/whatsapp`
   - **Verify token:** the same value as `WHATSAPP_VERIFY_TOKEN`
3. Click **Verify and save**. Meta calls `GET /webhooks/whatsapp`; the server answers only if the token matches.
4. In the list of webhook fields, make sure **messages** says **Subscribed**. Meta subscribes some fields automatically, so check this one by name. Its **Test** button sends a sample message to your server: a test lead from `+16315551181` should appear in the sheet. Delete it afterwards.

### Publish the app

While the app is unpublished, Meta only sends the dashboard's test events, not messages from real phones.

1. **App settings → Basic:** add a **Privacy policy URL** (any public page describing what the agent stores, such as a Google Doc shared as "Anyone with the link") and a **Category**, then **Save changes**.
2. **Publish** (left menu) → **Publish**. The label changes from "Unpublished".

### Link the WhatsApp account to the app

The webhook belongs to the app, but Meta only delivers a WhatsApp account's messages to apps that account is subscribed to. Meta's setup doesn't always do this, and the **Test** button works without it, so it's easy to miss. If it's missing, your phone's messages show up under **Step 1 → Check test webhooks** on the API Setup page but never reach Railway.

1. Open [Graph API Explorer](https://developers.facebook.com/tools/explorer/).
2. Choose your app under **Meta App**. Add the permissions `whatsapp_business_management` and `whatsapp_business_messaging`, then click **Generate Access Token** and allow access to your business and WhatsApp account.
3. Set the method to **POST** and the path to `<WhatsApp account ID>/subscribed_apps`. The account ID is the **Messaging account ID** (or **WhatsApp Business Account ID**) next to the phone number ID on the API Setup page.
4. Click **Submit**. You should get `{"success": true}`. A **GET** on the same path lists your app.

This Explorer token is only for this one call. Don't put it in Railway.

## 4. Test with your own phone

1. On the API Setup page, if you're using Meta's test number, open the **Recipient** (or **To**) dropdown → **Manage phone number list**, add your own number and enter the code WhatsApp sends you. Anyone can message the test number, but it can only reply to numbers on this list (up to 5). To check, pick your number and click **Send message**: the sample template should arrive on your phone.
2. From your phone, send a WhatsApp message to the business number, for example: *"Hi, is there a furnished room in Vancouver under $1,200 from January 1?"*
3. In Railway's logs, within a few seconds, you should see the agent's tool calls and then `WhatsApp wamid...: lead lead_... is <status>`.
4. In the sheet: a new row in **Leads** with your number (as `+<country code><number>`) and WhatsApp name, and a `draft` reply in **Outbox**.
5. To get the reply on your phone, set the draft's status to `approved`. Then, in Apps Script's **Script Properties**, set `AGENT_URL` to `https://<your domain>` and `WEBHOOK_SECRET` to the same value as in Railway, and use **Rental Agent → Send approved messages**. The reply arrives on your phone.

WhatsApp only allows free-form replies within 24 hours of the lead's last message. Approve drafts within that window, or the send fails and the Outbox row shows the error.

A row that failed isn't retried on its own. After fixing the cause, set it back to `approved` and send again.

## 5. Before real leads use it

- **Permanent token.** The API Setup token expires after 24 hours. In Meta Business Settings → **Users → System users**, add a system user, give it your app and WhatsApp account, and generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`. Put it in `WHATSAPP_TOKEN` on Railway.
- **Real number.** Add your business phone number in WhatsApp Manager and use its phone number ID.
- **Draft mode stays on** until you trust the replies. `APPROVAL_MODE=auto` sends straight away.

## Troubleshooting

| What you see | Likely cause |
| --- | --- |
| Meta says "The callback URL or verify token couldn't be validated" | `WHATSAPP_VERIFY_TOKEN` in Railway doesn't match what you typed, or the deploy with the new variable hasn't finished. Railway redeploys after you change variables; wait for it, then try again. |
| Railway's **HTTP logs** show `POST /webhooks/whatsapp` getting `401` | `WHATSAPP_APP_SECRET` is wrong. Copy it again from **App settings → Basic**. Rejected requests only appear in the HTTP logs, not the deploy logs. |
| `503 WHATSAPP_APP_SECRET is not set` | The variable is missing or empty in Railway. |
| The webhook **Test** button works, but messages from your phone never reach Railway | The app isn't published, or the WhatsApp account isn't linked to the app. If the messages appear under **Check test webhooks** on the API Setup page, it's the link: see "Link the WhatsApp account to the app" in step 3. |
| Nothing at all reaches Railway, not even the **Test** button | The **messages** field isn't subscribed, or the callback URL is wrong. |
| `subscribed_apps` returns "Object with ID ... does not exist, cannot be loaded due to missing permissions" | The token lacks `whatsapp_business_management` or belongs to another app. Generate one in Graph API Explorer as described in step 3. |
| A red **!** next to your message in WhatsApp Desktop or Web | WhatsApp didn't send it at all. Retry, or send from the phone app. |
| Send fails with `131030` "Recipient phone number not in allowed list" | The test number can only reply to numbers on its recipient list. Add your number (step 4.1), set the row back to `approved` and send again. |
| Lead saved, but the agent logs an error | Usually `ANTHROPIC_API_KEY` or the Google key. The lead is saved first, so you can rerun it with `npm run lead`. |
| Send fails with an error mentioning `190` | The WhatsApp token expired. Use a permanent token (step 5). |
| Send fails with `131047` | More than 24 hours passed since the lead's last message. |
| `GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON` | Paste the base64 from step 1 again, as one line with nothing added. |
