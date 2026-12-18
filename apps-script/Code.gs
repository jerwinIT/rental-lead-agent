/**
 * Apps Script for the rental lead agent's Google Sheet.
 * Paste into Extensions > Apps Script on the sheet, then set Script Properties
 * (Project Settings > Script Properties):
 *   AGENT_URL       e.g. https://your-agent.example.com  (where `npm run serve` is reachable)
 *   WEBHOOK_SECRET  same value as WEBHOOK_SECRET in the agent's .env
 *   REPORT_EMAIL    who gets the daily report
 */

const LEADS = 'Leads';
const OUTBOX = 'Outbox';

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Rental Agent')
    .addItem('Send approved messages', 'sendApprovedMessages')
    .addItem('Email the last 24 hours now', 'emailDailyReport')
    .addSeparator()
    .addItem('Set up approval dropdown', 'setUpOutbox')
    .addItem('Turn on daily report (8 AM)', 'installDailyTrigger')
    .addToUi();
}

/** Reads a tab into objects keyed by the header row. */
function readTab_(name) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sheet) throw new Error('Missing tab: ' + name);
  const [header, ...rows] = sheet.getDataRange().getValues();
  return rows
    .filter(r => r[0] !== '')
    .map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

/** Status dropdown on the Outbox so approving a draft is one click, and colours per status. */
function setUpOutbox() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(OUTBOX);
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const col = header.indexOf('status') + 1;
  const range = sheet.getRange(2, col, sheet.getMaxRows() - 1, 1);
  range.setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['draft', 'approved', 'sent', 'failed', 'flagged'], true)
      .build()
  );
  const colours = { draft: '#fff2cc', approved: '#cfe2f3', sent: '#d9ead3', failed: '#f4cccc', flagged: '#fce5cd' };
  sheet.setConditionalFormatRules(
    Object.entries(colours).map(([value, colour]) =>
      SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(value).setBackground(colour).setRanges([range]).build()
    )
  );
}

/** Asks the agent server to send every row a teammate marked "approved". */
function sendApprovedMessages() {
  const props = PropertiesService.getScriptProperties();
  const res = UrlFetchApp.fetch(props.getProperty('AGENT_URL') + '/outbox/send-approved', {
    method: 'post',
    headers: { 'x-webhook-secret': props.getProperty('WEBHOOK_SECRET') },
    muteHttpExceptions: true,
  });
  const body = res.getContentText();
  if (res.getResponseCode() !== 200) throw new Error('Agent returned ' + res.getResponseCode() + ': ' + body);
  const result = JSON.parse(body);
  SpreadsheetApp.getActive().toast(
    result.sent + ' sent, ' + result.failed.length + ' failed', 'Rental Agent', 8
  );
}

/**
 * Same numbers as `npm run report`, emailed. Covers the last 24 hours up to now,
 * not a calendar day, because the agent stores times in UTC and the sheet may be
 * in another time zone. An 8 AM report covers everything since 8 AM yesterday.
 */
function buildReport_(now, hours) {
  const leads = readTab_(LEADS);
  const outbox = readTab_(OUTBOX);
  const since = now.getTime() - hours * 60 * 60 * 1000;
  // created_at is an ISO time like 2026-12-18T06:22:41.000Z (or a Date, if the sheet converted it).
  const inWindow = v => {
    const t = new Date(v).getTime();
    return t > since && t <= now.getTime();
  };

  const recent = leads.filter(l => inWindow(l.created_at));
  const byStatus = {};
  recent.forEach(l => { byStatus[l.status] = (byStatus[l.status] || 0) + 1; });
  // Open items count regardless of when they were created.
  const drafts = outbox.filter(o => o.status === 'draft');
  const needsHuman = leads.filter(l => l.status === 'needs_human');
  const failed = outbox.filter(o => o.status === 'failed' && inWindow(o.created_at));

  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  const fmt = d => Utilities.formatDate(d, tz, 'MMM d, h:mm a');
  const lines = [
    'Lead report: ' + fmt(new Date(since)) + ' to ' + fmt(now) + ' (' + tz + ')',
    '',
    'New leads: ' + recent.length,
    ...Object.entries(byStatus).map(([s, n]) => '  ' + s + ': ' + n),
    'Messages waiting for approval: ' + drafts.length,
    'Messages that failed to send: ' + failed.length,
    'Leads waiting for a person: ' + needsHuman.length,
  ];
  if (needsHuman.length) {
    lines.push('', 'Needs a person:');
    needsHuman.forEach(l => lines.push('  ' + l.id + ' ' + (l.name || l.contact) + ': ' + (l.notes || l.last_message)));
  }
  if (failed.length) {
    lines.push('', 'Failed sends:');
    failed.forEach(f => lines.push('  ' + f.lead_id + ' via ' + f.channel + ': ' + f.error));
  }
  lines.push('', 'Sheet: ' + SpreadsheetApp.getActive().getUrl());
  return lines.join('\n');
}

function emailDailyReport() {
  const now = new Date();
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  MailApp.sendEmail({
    to: PropertiesService.getScriptProperties().getProperty('REPORT_EMAIL'),
    subject: 'Rental leads, last 24 hours: ' + Utilities.formatDate(now, tz, 'MMM d'),
    body: buildReport_(now, 24),
  });
}

/** Runs emailDailyReport every morning around 8 AM in the sheet's time zone. */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'emailDailyReport')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('emailDailyReport').timeBased().everyDays(1).atHour(8).create();
  SpreadsheetApp.getActive().toast('Daily report is on (around 8 AM).', 'Rental Agent', 5);
}
