/**
 * Logu AI CFO — India bank email alerts → Logu CFO (free, runs in your own Google account)
 *
 * What it does: every 10 minutes it looks in your Gmail for bank "debited / credited" alert mails,
 * sends the alert text to your Logu CFO server (sealed to your encrypted inbox immediately),
 * and labels the mail "logu-cfo" so it is never sent twice. Your Logu app adds them on next open.
 *
 * Setup (one time):
 *  1. Open https://script.google.com → New project → delete everything → paste this whole file.
 *  2. Put your Shortcuts key (lg_...) in KEY below.
 *  3. Choose function "setup" at the top → Run → allow the Gmail permission (your own account).
 */

const URL = 'https://logu-ai-cfo.82gpj92hfn.workers.dev/api/sms';
const KEY = 'PASTE_YOUR_lg_KEY_HERE';
const QUERY = 'newer_than:3d (debited OR credited OR debit OR credit OR spent OR withdrawn) -label:logu-cfo';

function sendBankMails() {
  const label = GmailApp.getUserLabelByName('logu-cfo') || GmailApp.createLabel('logu-cfo');
  const since = Date.now() - 3 * 86400000;
  const threads = GmailApp.search(QUERY, 0, 30);
  for (const t of threads) {
    for (const m of t.getMessages()) {
      if (m.getDate().getTime() < since) continue;
      const text = (m.getSubject() + ' ' + m.getPlainBody()).replace(/\s+/g, ' ').trim().slice(0, 900);
      const r = UrlFetchApp.fetch(URL, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Logu-Key': KEY },
        payload: JSON.stringify({ text: text, area: 'personal' }),
        muteHttpExceptions: true,
      });
      if (r.getResponseCode() >= 300) { console.log('Logu error ' + r.getResponseCode() + ': ' + r.getContentText()); return; }
    }
    t.addLabel(label);
  }
}

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (tr) { ScriptApp.deleteTrigger(tr); });
  ScriptApp.newTrigger('sendBankMails').timeBased().everyMinutes(10).create();
  sendBankMails();
  console.log('✅ Logu CFO Gmail sync ready — runs every 10 minutes');
}
