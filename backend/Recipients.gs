/**
 * Recipients.gs
 * The alert list on the Settings page: who gets the stock alert email, at what time, in which
 * time zone, how often and in which language. One row per person in the AlertRecipients tab.
 *
 * Removing someone sets active = FALSE: the row stays, and adding the same address again
 * brings it back. Nothing has to be set up by hand: the tab, the hourly trigger and the move
 * from the old single alert list all happen the first time the list is used.
 */

var FREQUENCIES = ['daily', 'weekdays', 'weekly'];
var ALERT_LANGUAGES = ['en', 'es'];
var DEFAULT_ALERT_TZ = 'America/Costa_Rica';
var EMAIL_PATTERN = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;
var MOVED_FROM_OLD_LIST = 'old alert list';   // added_by of people moved from the old Settings list

/** Settings page: the list (and makes sure the hourly check exists). */
function listRecipients_() {
  migrateAlertEmails_();
  return { recipients: activeRecipients_().map(stripRow_), trigger: ensureAlertTrigger_() };
}

/**
 * Adds a person or saves changes to one, then emails them straight away.
 * payload: { recipient: { recipient_id?, email, hour, minute, timezone, frequency, weekday, language } }
 */
function saveRecipient_(payload, ctx) {
  var input = payload.recipient || {};
  var clean = cleanRecipient_(input);
  var rows = readTable_('AlertRecipients');
  var email = clean.email.toLowerCase();

  var row = input.recipient_id ? rows.filter(function (r) { return r.recipient_id === input.recipient_id; })[0] : null;
  if (input.recipient_id && !row) throw userError_('That person is no longer on the list. Reload the page.');
  var clash = rows.filter(function (r) { return r.active && r.email.toLowerCase() === email && (!row || r.recipient_id !== row.recipient_id); })[0];
  if (clash) throw userError_(clean.email + ' is already on the list.');
  // Adding an address that was removed before brings its row back.
  if (!row) row = rows.filter(function (r) { return !r.active && r.email.toLowerCase() === email; })[0] || null;

  var now = nowISO_();
  var isNew = !row;
  if (isNew) row = { recipient_id: newId_('R'), added_by: ctx.user, created_at: now, last_sent: '' };
  for (var k in clean) row[k] = clean[k];
  row.active = true;
  row.updated_at = now;

  var mail = sendNowTo_(row);
  // They just got an email: if their time has already passed today, that counts as today's.
  var local = localParts_(new Date(), row.timezone);
  if (mail.sent && isScheduledDay_(row, local.weekday) && local.minutes >= chosenMinutes_(row)) row.last_sent = local.date;

  if (isNew) appendRows_('AlertRecipients', [row]);
  else updateRow_('AlertRecipients', row);

  return { recipient: stripRow_(row), email_sent: mail.sent, email_error: mail.error || '', items: mail.items, trigger: ensureAlertTrigger_() };
}

/** payload: { recipient_id } */
function removeRecipient_(payload) {
  var row = readTable_('AlertRecipients').filter(function (r) { return r.recipient_id === payload.recipient_id; })[0];
  if (!row) throw userError_('That person is no longer on the list. Reload the page.');
  row.active = false;
  row.updated_at = nowISO_();
  updateRow_('AlertRecipients', row);
  return { removed: row.email };
}

function activeRecipients_() {
  return readTable_('AlertRecipients').filter(function (r) { return r.active && r.email; });
}

/** Checks every field; one message lists all problems. */
function cleanRecipient_(r) {
  var errors = [];
  var email = String(r.email || '').trim();
  if (!EMAIL_PATTERN.test(email)) errors.push('That email address does not look right.');
  var hour = Number(r.hour);
  var minute = r.minute === undefined || r.minute === '' || r.minute === null ? 0 : Number(r.minute);
  if (!(hour >= 0 && hour <= 23) || Math.floor(hour) !== hour ||
      !(minute >= 0 && minute <= 59) || Math.floor(minute) !== minute) errors.push('Choose a time between 00:00 and 23:59.');
  var timezone = String(r.timezone || DEFAULT_ALERT_TZ).trim();
  if (!isValidTimeZone_(timezone)) errors.push('Choose a time zone from the list.');
  var frequency = FREQUENCIES.indexOf(r.frequency) === -1 ? 'daily' : r.frequency;
  var weekday = Number(r.weekday) || 1;
  if (frequency === 'weekly' && !(weekday >= 1 && weekday <= 7)) errors.push('Choose the day of the week.');
  var language = ALERT_LANGUAGES.indexOf(r.language) === -1 ? 'en' : r.language;
  if (errors.length) throw userError_(errors.join(' '), { fields: errors });
  return { email: email, hour: hour, minute: minute, timezone: timezone, frequency: frequency, weekday: weekday, language: language };
}

/** "Europe/Madrid", "America/Costa_Rica", "UTC"... and Google must be able to use it. */
function isValidTimeZone_(tz) {
  if (!/^(UTC|GMT|[A-Za-z]+(\/[A-Za-z0-9_+\-]+){1,2})$/.test(tz)) return false;
  try {
    Utilities.formatDate(new Date(), tz, 'H');
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * The old Settings kept one comma-separated list (alert_email) with one time (alert_hour).
 * Moves those addresses onto the new list once (daily, at the old hour, Costa Rica time) and
 * empties the old setting so it is never moved twice.
 */
function migrateAlertEmails_() {
  var settings = getSettings_();
  var emails = String(settings.alert_email || '').split(/[,;\s]+/).filter(function (e) { return EMAIL_PATTERN.test(e); });
  if (!String(settings.alert_email || '').trim()) return 0;
  var known = {};
  readTable_('AlertRecipients').forEach(function (r) { known[String(r.email).toLowerCase()] = true; });
  var hour = Number(settings.alert_hour);
  if (isNaN(hour) || hour < 0 || hour > 23) hour = 7;
  var now = nowISO_();
  var add = [];
  emails.forEach(function (email, i) {
    if (known[email.toLowerCase()]) return;
    known[email.toLowerCase()] = true;
    add.push({
      recipient_id: newId_('R', i), email: email, hour: hour, minute: 0, timezone: DEFAULT_ALERT_TZ, frequency: 'daily',
      weekday: 1, language: 'en', active: true, added_by: MOVED_FROM_OLD_LIST,
      created_at: now, updated_at: now, last_sent: ''
    });
  });
  appendRows_('AlertRecipients', add);
  var row = readTable_('Settings').filter(function (r) { return r.key === 'alert_email'; })[0];
  if (row) {
    row.value = '';
    updateRow_('Settings', row);
  }
  return add.length;
}

/**
 * Makes sure a trigger runs alertCheckJob every 5 minutes, and removes the older hourly and daily
 * ones. Triggers belong to the Google account the app runs as, so this only sees and changes that
 * account's triggers. Returns 'ok', or the error text (the list still works without it).
 */
function ensureAlertTrigger_() {
  try {
    var hasCheck = false;
    ScriptApp.getProjectTriggers().forEach(function (trigger) {
      var fn = trigger.getHandlerFunction();
      if (fn === 'dailyAlertJob' || fn === 'hourlyAlertJob') ScriptApp.deleteTrigger(trigger);
      if (fn === 'alertCheckJob') hasCheck = true;
    });
    if (!hasCheck) ScriptApp.newTrigger('alertCheckJob').timeBased().everyMinutes(5).create();
    return 'ok';
  } catch (err) {
    return 'error: ' + (err && err.message ? err.message : err);
  }
}
