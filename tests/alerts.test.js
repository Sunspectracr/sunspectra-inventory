// Tests for the stock alert emails (backend/Alerts.gs and backend/Recipients.gs),
// run against the fake spreadsheet with the clock fixed at chosen moments.
// Costa Rica is UTC-6 all year, so 13:10 UTC is 07:10 in Costa Rica.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend, callApi } = require('../dev/fake-apps-script');

/** Backend at a fixed moment. Without `saved`, it starts with the sample data (dated around 28 Oct 2026). */
function backendAt(now, saved) {
  const b = loadBackend({ now, saved });
  if (!saved) b.loadSampleData();
  return b;
}
const api = (b, action, payload) => callApi(b, { key: 'dev-key', user: 'Siddart', action, payload });
const person = (extra = {}) => ({ email: 'owner@example.com', hour: 7, minute: 0, timezone: 'America/Costa_Rica', frequency: 'daily', weekday: 1, language: 'en', ...extra });

/** Puts someone on the list directly (no "welcome" email), like the move from the old list does. */
function addRow(b, extra = {}) {
  const p = person(extra);
  b.appendRows_('AlertRecipients', [{
    recipient_id: 'R-' + p.email, ...p, active: true, added_by: 'test', created_at: '', updated_at: '', last_sent: ''
  }]);
}
const sentTo = (b) => b.__sentEmails.map((m) => m.to);

test('the old single alert list moves to the new list once, and the old setting is emptied', () => {
  const b = backendAt('2026-10-28T13:00:00Z');
  api(b, 'updateSettings', { settings: { alert_email: 'owner@example.com, manager@example.com', alert_hour: 8 } });

  const list = api(b, 'listRecipients').data;
  assert.deepEqual(list.recipients.map((r) => [r.email, r.hour, r.timezone, r.frequency, r.language]), [
    ['owner@example.com', 8, 'America/Costa_Rica', 'daily', 'en'],
    ['manager@example.com', 8, 'America/Costa_Rica', 'daily', 'en']
  ]);
  assert.equal(api(b, 'getBootstrap').data.settings.alert_email, '');
  assert.equal(api(b, 'listRecipients').data.recipients.length, 2, 'not moved twice');
});

test('the app creates its own 5-minute check and removes the old daily and hourly ones, without duplicates', () => {
  const b = backendAt('2026-10-28T13:00:00Z');
  b.__triggers.push({ getHandlerFunction: () => 'dailyAlertJob' }, { getHandlerFunction: () => 'hourlyAlertJob' });
  assert.equal(api(b, 'listRecipients').data.trigger, 'ok');
  api(b, 'listRecipients');
  assert.deepEqual(b.__triggers.map((t) => [t.getHandlerFunction(), t.everyMinutes]), [['alertCheckJob', 5]]);
});

test('an old hourly trigger switches itself over to the 5-minute check', () => {
  const b = backendAt('2026-10-28T13:00:00Z');
  b.__triggers.push({ getHandlerFunction: () => 'hourlyAlertJob' });
  b.hourlyAlertJob();
  assert.deepEqual(b.__triggers.map((t) => t.getHandlerFunction()), ['alertCheckJob']);
});

test('minutes count: someone at 07:30 is not due at 07:20 but is at 07:35', () => {
  const early = backendAt('2026-10-28T13:20:00Z');   // 07:20 in Costa Rica
  addRow(early, { hour: 7, minute: 30 });
  assert.equal(early.alertCheckJob().due, 0);
  const onTime = backendAt('2026-10-28T13:35:00Z', early.__dump());
  assert.equal(onTime.alertCheckJob().sent, 1);
  assert.match(onTime.__sentEmails[0].body, /every day at 07:30 \(America\/Costa_Rica\)/);
});

test('saving a person emails them straight away, in their language, and records who added them', () => {
  const b = backendAt('2026-10-28T13:00:00Z');   // 07:00 in Costa Rica
  const res = api(b, 'saveRecipient', { recipient: person({ language: 'es', hour: 9 }) });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.email_sent, true);
  assert.ok(res.data.items > 0);
  assert.equal(res.data.recipient.added_by, 'Siddart');
  assert.equal(res.data.recipient.last_sent, '', 'their 09:00 email today is still to come');
  const mail = b.__sentEmails[0];
  assert.equal(mail.to, 'owner@example.com');
  assert.match(mail.subject, /^Alerta de inventario de SunSpectra/);
  assert.match(mail.body, /AGOTADOS/);
  assert.match(mail.body, /todos los días a las 09:00 \(America\/Costa_Rica\)/);
  assert.equal(api(b, 'listRecipients').data.recipients.length, 1);
});

test('with nothing to report, saving sends a short "you are set up" email', () => {
  const b = loadBackend({ now: '2026-10-28T13:00:00Z' });
  b.setup();
  const res = api(b, 'saveRecipient', { recipient: person({ frequency: 'weekly', weekday: 5, hour: 16, minute: 45 }) });
  assert.equal(res.data.email_sent, true);
  assert.equal(res.data.items, 0);
  assert.match(b.__sentEmails[0].subject, /stock alerts are set up/);
  assert.match(b.__sentEmails[0].body, /every Friday at 16:45 \(America\/Costa_Rica\)/);
});

test('saving someone during their sending window counts as that day\'s email; no second one', () => {
  const b = backendAt('2026-10-28T13:10:00Z');   // 07:10 in Costa Rica
  const res = api(b, 'saveRecipient', { recipient: person({ hour: 7 }) });
  assert.equal(res.data.recipient.last_sent, '2026-10-28');
  assert.equal(b.alertCheckJob().due, 0);
  assert.equal(b.__sentEmails.length, 1, 'only the email from saving');
});

test('the hourly check emails a person once a day at their hour, then follows the 3-day rule', () => {
  const early = backendAt('2026-10-28T12:30:00Z');   // 06:30 in Costa Rica
  addRow(early, { hour: 7 });
  assert.equal(early.alertCheckJob().due, 0, 'not 7:00 yet');

  const onTime = backendAt('2026-10-28T13:10:00Z', early.__dump());
  assert.deepEqual(JSON.parse(JSON.stringify(onTime.alertCheckJob())), { checked: 1, due: 1, sent: 1 });
  assert.deepEqual(sentTo(onTime), ['owner@example.com']);
  assert.match(onTime.__sentEmails[0].subject, /^SunSpectra stock alert: /);

  const laterSameDay = backendAt('2026-10-28T15:10:00Z', onTime.__dump());
  assert.equal(laterSameDay.alertCheckJob().due, 0, 'already had today\'s email');

  const nextDay = backendAt('2026-10-29T13:10:00Z', laterSameDay.__dump());
  const r = nextDay.alertCheckJob();
  assert.equal(r.due, 1);
  assert.equal(r.sent, 0, 'same products within 3 days: nothing new, no email');

  const threeDaysLater = backendAt('2026-10-31T13:10:00Z', nextDay.__dump());
  assert.equal(threeDaysLater.alertCheckJob().sent, 1, 'repeated after 3 days');

  const log = threeDaysLater.__dump().AlertLog;
  assert.equal(log[0][5], 'recipient', 'the AlertLog tab got its new column by itself');
  assert.ok(log.slice(1).every((row) => row[5] === 'owner@example.com'));
});

test('a check a few minutes late still sends; with no check in the 30 minutes after, that day is skipped', () => {
  const late = backendAt('2026-10-28T13:20:00Z');   // 07:20 in Costa Rica, 20 minutes after 07:00
  addRow(late, { hour: 7 });
  assert.equal(late.alertCheckJob().sent, 1);

  const tooLate = backendAt('2026-10-28T13:40:00Z');   // 07:40: the 07:00 email is not sent this late
  addRow(tooLate, { hour: 7 });
  assert.equal(tooLate.alertCheckJob().due, 0);
  const evening = backendAt('2026-10-29T00:20:00Z', tooLate.__dump());   // 18:20, e.g. after new data was pasted
  assert.equal(evening.alertCheckJob().due, 0, 'no surprise email hours later');
  assert.equal(evening.__sentEmails.length + tooLate.__sentEmails.length, 0);

  const nextMorning = backendAt('2026-10-29T13:05:00Z', evening.__dump());
  assert.equal(nextMorning.alertCheckJob().sent, 1, 'the next day goes out as normal');
});

test('a time just before midnight: the check after midnight still counts for that day, once', () => {
  const b = backendAt('2026-10-29T05:55:00Z');   // 23:55 on 28 Oct in Costa Rica
  addRow(b, { hour: 23, minute: 50 });
  assert.equal(b.alertCheckJob().sent, 1);
  assert.equal(b.__dump().AlertRecipients[1][11], '2026-10-28', 'counted as the 28th');
  const afterMidnight = backendAt('2026-10-29T06:10:00Z', b.__dump());   // 00:10 on the 29th
  assert.equal(afterMidnight.alertCheckJob().due, 0, 'not sent twice');
});

test('time zones: a person in Madrid gets theirs at 08:00 Madrid time', () => {
  const b = backendAt('2026-10-28T07:10:00Z');   // 08:10 in Madrid, 01:10 in Costa Rica
  addRow(b, { email: 'madrid@example.com', hour: 8, timezone: 'Europe/Madrid' });
  addRow(b, { email: 'cr@example.com', hour: 8 });
  assert.equal(b.alertCheckJob().due, 1);
  assert.deepEqual(sentTo(b), ['madrid@example.com']);
});

test('frequencies: every day, weekdays only, once a week', () => {
  const saturday = backendAt('2026-10-31T14:00:00Z');   // Saturday 08:00 in Costa Rica
  addRow(saturday, { email: 'daily@example.com', hour: 8 });
  addRow(saturday, { email: 'weekdays@example.com', hour: 8, frequency: 'weekdays' });
  addRow(saturday, { email: 'saturdays@example.com', hour: 8, frequency: 'weekly', weekday: 6 });
  addRow(saturday, { email: 'mondays@example.com', hour: 8, frequency: 'weekly', weekday: 1 });
  saturday.alertCheckJob();
  assert.deepEqual(sentTo(saturday).sort(), ['daily@example.com', 'saturdays@example.com']);

  const monday = backendAt('2026-11-02T14:00:00Z', saturday.__dump());
  monday.alertCheckJob();
  assert.deepEqual(sentTo(monday).sort(), ['mondays@example.com', 'weekdays@example.com'],
    'daily@ and saturdays@ already had these products on Saturday (3-day rule)');
});

test('each person has their own 3-day rule, and a status that gets worse is sent again', () => {
  const day1 = backendAt('2026-10-28T13:10:00Z');
  addRow(day1, { email: 'a@example.com' });
  day1.alertCheckJob();

  const day2 = backendAt('2026-10-29T13:10:00Z', day1.__dump());
  addRow(day2, { email: 'b@example.com' });
  const coral = api(day2, 'getBootstrap').data.summary.find((s) => s.sku === 'LB-CORAL');
  assert.equal(coral.status, 'REORDER NOW');
  api(day2, 'addMovements', { date: '2026-10-29', type: 'SALE', channel: 'B2C', lines: [{ sku: 'LB-CORAL', qty: coral.on_hand }] });
  day2.alertCheckJob();
  assert.deepEqual(sentTo(day2).sort(), ['a@example.com', 'b@example.com']);
  const toA = day2.__sentEmails.find((m) => m.to === 'a@example.com');
  assert.match(toA.body, /^OUT OF STOCK\n(- .*\n)*- Lip Balm Coral/m, 'a@ only gets what is new or worse');
  assert.doesNotMatch(toA.body, /REORDER NOW|RUNNING LOW/);
});

test('validation, duplicates, removing and adding back', () => {
  const b = backendAt('2026-10-28T13:00:00Z');
  const bad = api(b, 'saveRecipient', { recipient: person({ email: 'nope', hour: 7, minute: 75, timezone: 'Mars/Base' }) });
  assert.equal(bad.ok, false);
  assert.equal(bad.details.fields.length, 3);

  const first = api(b, 'saveRecipient', { recipient: person() }).data.recipient;
  assert.match(api(b, 'saveRecipient', { recipient: person({ email: 'OWNER@example.com' }) }).error, /already on the list/);

  // Change the time of an existing person: same row.
  const moved = api(b, 'saveRecipient', { recipient: { ...first, hour: 18 } }).data.recipient;
  assert.equal(moved.recipient_id, first.recipient_id);
  assert.equal(moved.hour, 18);

  assert.equal(api(b, 'removeRecipient', { recipient_id: first.recipient_id }).ok, true);
  assert.equal(api(b, 'listRecipients').data.recipients.length, 0);
  const back = api(b, 'saveRecipient', { recipient: person() }).data.recipient;
  assert.equal(back.recipient_id, first.recipient_id, 'adding the address again brings back the same row');
  assert.equal(b.__dump().AlertRecipients.length - 1, 1);
});

test('nobody on the list, or nobody due: no email; the old daily job does nothing', () => {
  const b = backendAt('2026-10-28T13:10:00Z');
  assert.deepEqual(JSON.parse(JSON.stringify(b.alertCheckJob())), { checked: 0, due: 0, sent: 0 });
  assert.equal(b.dailyAlertJob().reason, 'replaced by alertCheckJob');
  assert.equal(b.__sentEmails.length, 0);
});
