/**
 * Logu AI CFO — India bank email alerts → Logu CFO  (version 2)
 *
 * Every 10 minutes: finds bank "debited / credited" mails from the last 7 days and sends each one ONCE
 * (remembered by Gmail message id, not by label — so nothing is missed and nothing is sent twice).
 * The server seals each mail to your encrypted inbox; the app also skips duplicates.
 *
 * Setup: script.google.com → your project → replace all code with this → Save → choose "setup" → Run.
 */

const URL = 'https://logu-ai-cfo.82gpj92hfn.workers.dev/api/sms';
const KEY = 'PASTE_YOUR_lg_KEY_HERE';
const QUERY = 'newer_than:7d (debited OR credited OR debit OR credit OR spent OR withdrawn OR purchase)';

function sendBankMails() {
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('sent_ids') || '[]');
  const seen = new Set(sent);
  const label = GmailApp.getUserLabelByName('logu-cfo') || GmailApp.createLabel('logu-cfo');
  const threads = GmailApp.search(QUERY, 0, 100);
  let n = 0;
  for (const t of threads) {
    for (const m of t.getMessages()) {
      const id = m.getId();
      if (seen.has(id)) continue;
      const text = (m.getSubject() + ' ' + m.getPlainBody()).replace(/\s+/g, ' ').trim().slice(0, 900);
      const date = Utilities.formatDate(m.getDate(), 'Asia/Qatar', 'yyyy-MM-dd');
      const r = UrlFetchApp.fetch(URL, {
        method: 'post', contentType: 'application/json', headers: { 'X-Logu-Key': KEY },
        payload: JSON.stringify({ text: text, id: id, date: date, area: 'personal' }), muteHttpExceptions: true,
      });
      if (r.getResponseCode() >= 300) { console.log('Logu error ' + r.getResponseCode() + ': ' + r.getContentText()); props.setProperty('sent_ids', JSON.stringify(sent.slice(-1500))); return; }
      sent.push(id); seen.add(id); n++;
    }
    t.addLabel(label);
  }
  props.setProperty('sent_ids', JSON.stringify(sent.slice(-1500)));
  if (n) console.log('Sent ' + n + ' bank mails to Logu CFO');
}

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (tr) { ScriptApp.deleteTrigger(tr); });
  ScriptApp.newTrigger('sendBankMails').timeBased().everyMinutes(10).create();
  sendBankMails();
  console.log('Logu CFO Gmail sync v2 ready');
}
