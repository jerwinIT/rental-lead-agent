/**
 * Apps Script for the rental lead agent's Google Sheet.
 * Paste into Extensions > Apps Script on the sheet, then set Script Properties
 * (Project Settings > Script Properties):
 *   AGENT_URL       e.g. https://your-agent.example.com  (where `npm run serve` is reachable)
 *   WEBHOOK_SECRET  same value as WEBHOOK_SECRET in the agent's .env
 *   REPORT_EMAIL    who gets the daily report and new-application emails
 */

const LEADS = 'Leads';
const OUTBOX = 'Outbox';
// Where the tenant form's responses land (Responses > Link to Sheets, then rename the tab).
const APPLICATIONS = 'Applications';
// How each form question's title starts, so small wording changes don't break the match.
const FORM_QUESTIONS = {
  reference: 'Reference number',
  name: 'Full name',
  phone: 'Phone number',
  email: 'Email',
  room: 'Room',
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Rental Agent')
    .addItem('Send approved messages', 'sendApprovedMessages')
    .addItem('Email the last 24 hours now', 'emailDailyReport')
    .addSeparator()
    .addItem('Set up approval dropdown', 'setUpOutbox')
    .addItem('Turn on daily report (8 AM)', 'installDailyTrigger')
    .addItem('Turn on application tracking', 'installApplicationTrigger')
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

/** Same rule as normalizeContact in the agent: +1 604 555 1234 and 6045551234 match. */
function normalizeContact_(contact) {
  const c = String(contact).trim().toLowerCase();
  if (c.includes('@')) return c;
  const digits = c.replace(/[^\d]/g, '');
  return digits.length === 10 ? '1' + digits : digits;
}

/**
 * Runs when a tenant form is submitted. Finds the lead by the reference number
 * (pre-filled by the agent's link), or by phone or email if the reference was
 * changed, marks it "applied", and emails the team.
 */
function onApplicationSubmitted(e) {
  if (!e || !e.range || e.range.getSheet().getName() !== APPLICATIONS) return;
  const appSheet = e.range.getSheet();
  const appHeader = appSheet.getRange(1, 1, 1, appSheet.getLastColumn()).getValues()[0];
  const answers = e.range.getValues()[0];
  const answer = key => {
    const i = appHeader.findIndex(h => String(h).startsWith(FORM_QUESTIONS[key]));
    return i < 0 ? '' : String(answers[i]).trim();
  };
  const app = {
    reference: answer('reference'),
    name: answer('name'),
    phone: answer('phone'),
    email: answer('email'),
    room: answer('room'),
  };

  // The agent may be writing to Leads at the same moment, so change single cells only.
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let lead, matchedBy, keptStatus;
  try {
    const sheet = SpreadsheetApp.getActive().getSheetByName(LEADS);
    const [header, ...rows] = sheet.getDataRange().getValues();
    const col = name => header.indexOf(name);
    const contacts = [app.phone, app.email].filter(Boolean).map(normalizeContact_);
    let i = app.reference ? rows.findIndex(r => r[col('id')] === app.reference) : -1;
    matchedBy = 'reference';
    if (i < 0) {
      i = rows.findIndex(r => r[col('contact')] !== '' && contacts.includes(normalizeContact_(r[col('contact')])));
      matchedBy = 'phone or email';
    }
    if (i >= 0) {
      const rowNumber = i + 2;
      const set = (name, value) => sheet.getRange(rowNumber, col(name) + 1).setValue(value);
      // A lead waiting for a person keeps that status, so it stays on the team's list.
      keptStatus = rows[i][col('status')] === 'needs_human';
      if (!keptStatus) set('status', 'applied');
      set('updated_at', new Date().toISOString());
      if (!rows[i][col('name')] && app.name) set('name', app.name);
      if (!rows[i][col('listing_id')] && app.room) set('listing_id', app.room.toUpperCase());
      lead = Object.fromEntries(header.map((h, j) => [h, rows[i][j]]));
    }
  } finally {
    lock.releaseLock();
  }

  const details = appHeader
    .map((h, i) => h + ': ' + (answers[i] instanceof Date ? answers[i].toDateString() : answers[i]))
    .filter(line => !/: $/.test(line));
  const subject = lead
    ? 'New application: ' + (app.name || lead.contact) + ' (' + lead.id + ')'
    : 'New application with no matching lead: ' + (app.name || app.email || app.phone);
  const intro = lead
    ? 'Lead ' + lead.id + (keptStatus
        ? ' applied, but is still marked "needs_human" because an earlier question is open'
        : ' is now marked "applied"') + ' (matched by ' + matchedBy + ').' +
      (matchedBy !== 'reference' ? ' The reference on the form was "' + app.reference + '".' : '')
    : 'No lead matched reference "' + app.reference + '" or the phone or email given. Please check it by hand.';
  MailApp.sendEmail({
    to: PropertiesService.getScriptProperties().getProperty('REPORT_EMAIL'),
    subject: subject,
    body: [intro, '', ...details, '', 'Sheet: ' + SpreadsheetApp.getActive().getUrl()].join('\n'),
  });
}

/** Runs onApplicationSubmitted each time the tenant form is submitted. */
function installApplicationTrigger() {
  const ss = SpreadsheetApp.getActive();
  if (!ss.getSheetByName(APPLICATIONS)) {
    throw new Error('No "' + APPLICATIONS + '" tab. Link the form to this sheet and rename its responses tab first.');
  }
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'onApplicationSubmitted')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onApplicationSubmitted').forSpreadsheet(ss).onFormSubmit().create();
  ss.toast('New applications will now mark their lead "applied".', 'Rental Agent', 5);
}
