/**
 * Alerts.gs
 * The stock alert email. Each person on the alert list (AlertRecipients tab, managed on the
 * Settings page) chooses their own time, time zone, frequency and language.
 *
 *   alertCheckJob()       run every 5 minutes by a trigger the app creates by itself (see
 *                         ensureAlertTrigger_ in Recipients.gs). Emails everyone who is due.
 *   hourlyAlertJob()      the earlier hourly version. An old trigger may still call it: it switches
 *                         the triggers over to alertCheckJob and then does the same check.
 *   sendNowTo_()          the email sent straight away when someone is saved on the Settings page.
 *   previewAlertEmail()   run by hand to see in the log what would be sent, without sending.
 *   installTriggers()     optional: does by hand what the app already does by itself.
 *   dailyAlertJob()       old single daily email, replaced by alertCheckJob. Kept (doing nothing)
 *                         because an old trigger may still call it.
 *
 * Who is due: the clock where they are is between their time and 30 minutes after it, that day
 * is one of their days (every day / Monday-Friday / their weekly day), and they have not had that
 * day's email yet. A check that runs late by a few minutes still sends; if Google runs no check at
 * all in those 30 minutes, that day's email is skipped rather than arriving at an unexpected hour.
 * Nobody gets it twice in a day.
 */

var ALERT_REPEAT_DAYS = 3;          // don't repeat the same product to the same person within 3 days...
var ALERT_STATUSES = ['OUT', 'REORDER NOW', 'LOW'];
var ALERT_RANK = { 'OUT': 0, 'REORDER NOW': 1, 'LOW': 2 }; // ...unless it got worse (lower rank)
var ALERT_WINDOW_MINUTES = 30;      // an email may go out up to 30 minutes after the chosen time

function alertCheckJob() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureTab_('AlertLog');
    migrateAlertEmails_();
    var now = new Date();
    var recipients = activeRecipients_();
    var due = recipients.filter(function (r) { return isDue_(r, now); });
    if (!due.length) return { checked: recipients.length, due: 0, sent: 0 };

    var settings = getSettings_();
    var candidates = alertCandidates_(settings);
    var log = readTable_('AlertLog');
    var sent = 0;
    due.forEach(function (r) {
      var items = newForRecipient_(candidates.items, log, r.email, candidates.today);
      if (items.length) {
        sendAlert_(r, { today: candidates.today, items: items }, settings);
        sent++;
      }
      // Marked as done for that day even when there was nothing new, so it is checked once a day.
      r.last_sent = dueDate_(r, now);
      r.updated_at = nowISO_();
      updateRow_('AlertRecipients', r);
    });
    Logger.log('Alert check: ' + due.length + ' due, ' + sent + ' email(s) sent.');
    return { checked: recipients.length, due: due.length, sent: sent };
  } finally {
    lock.releaseLock();
  }
}

/** The earlier hourly check. Its old trigger moves everything to the 5-minute check, then checks. */
function hourlyAlertJob() {
  ensureAlertTrigger_();
  return alertCheckJob();
}

/** Replaced by alertCheckJob. An old daily trigger may still call it: it does nothing. */
function dailyAlertJob() {
  Logger.log('dailyAlertJob is no longer used: alerts are sent by alertCheckJob.');
  return { sent: false, reason: 'replaced by alertCheckJob' };
}

/** Optional: the app creates the hourly trigger by itself, but running this by hand does the same. */
function installTriggers() {
  var result = ensureAlertTrigger_();
  Logger.log('Alert check every 5 minutes: ' + result);
  return result;
}

/** Logs the email that would be sent right now (ignores the 3-day rule), without sending it. */
function previewAlertEmail() {
  var settings = getSettings_();
  var candidates = alertCandidates_(settings);
  var email = composeAlertEmail_({ today: candidates.today, items: candidates.items }, settings,
    { language: 'en', hour: 7, minute: 0, timezone: DEFAULT_ALERT_TZ, frequency: 'daily', weekday: 1 });
  Logger.log(email.subject + '\n\n' + email.text);
  return email;
}

/**
 * The email sent when someone is saved on the Settings page: everything that needs attention now,
 * or a short "you're set up" email when nothing does. Returns {sent, items, error}.
 */
function sendNowTo_(recipient) {
  try {
    ensureTab_('AlertLog');
    var settings = getSettings_();
    var candidates = alertCandidates_(settings);
    if (candidates.items.length) {
      sendAlert_(recipient, { today: candidates.today, items: candidates.items }, settings);
    } else {
      var email = composeSetupEmail_(recipient, settings);
      MailApp.sendEmail({ to: recipient.email, subject: email.subject, body: email.text, htmlBody: email.html });
    }
    return { sent: true, items: candidates.items.length };
  } catch (err) {
    return { sent: false, items: 0, error: err && err.message ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------- who is due, what to send

/** Date, hour (0-23), minutes since midnight and weekday (1 = Monday ... 7 = Sunday) where the person is. */
function localParts_(date, timeZone) {
  var hour = Number(Utilities.formatDate(date, timeZone, 'H'));
  return {
    date: Utilities.formatDate(date, timeZone, 'yyyy-MM-dd'),
    hour: hour,
    minutes: hour * 60 + Number(Utilities.formatDate(date, timeZone, 'mm')),
    weekday: Number(Utilities.formatDate(date, timeZone, 'u'))
  };
}

/** The person's chosen time as minutes since midnight (older rows have no minute: :00). */
function chosenMinutes_(recipient) {
  return Number(recipient.hour) * 60 + (Number(recipient.minute) || 0);
}

function isScheduledDay_(recipient, weekday) {
  if (recipient.frequency === 'weekdays') return weekday <= 5;
  if (recipient.frequency === 'weekly') return weekday === Number(recipient.weekday);
  return true; // daily
}

/**
 * The date whose email is due right now, or '' when nothing is due. Usually today; for a time just
 * before midnight (e.g. 23:50) a check a few minutes after midnight still belongs to yesterday.
 */
function dueDate_(recipient, now) {
  var local = localParts_(now, recipient.timezone || DEFAULT_ALERT_TZ);
  var late = (local.minutes - chosenMinutes_(recipient) + 1440) % 1440;   // minutes since their time
  if (late >= ALERT_WINDOW_MINUTES) return '';
  var date = local.date;
  var weekday = local.weekday;
  if (local.minutes < chosenMinutes_(recipient)) {   // the window started yesterday
    date = addDays(local.date, -1);
    weekday = weekday === 1 ? 7 : weekday - 1;
  }
  if (!isScheduledDay_(recipient, weekday) || recipient.last_sent === date) return '';
  return date;
}

function isDue_(recipient, now) {
  return dueDate_(recipient, now) !== '';
}

/** Every active product that is OUT, REORDER NOW or LOW, most urgent first. */
function alertCandidates_(settings) {
  var today = todayISO_();
  var products = readTable_('Products').map(stripRow_);
  var activeBySku = {};
  products.forEach(function (p) { if (p.active) activeBySku[p.sku] = p; });
  var summary = buildSummary_(products, readTable_('Movements'), today, settings, openOrders_());

  // A product that is already on order is only reported if it has actually run out.
  var items = summary.filter(function (row) {
    if (!activeBySku[row.sku] || ALERT_STATUSES.indexOf(row.status) === -1) return false;
    return !(row.on_order > 0 && row.status !== 'OUT');
  }).sort(compareUrgency).map(function (row) {
    var p = activeBySku[row.sku];
    return {
      sku: row.sku, name: displayName_(p), status: row.status, on_hand: row.on_hand,
      days_of_cover: row.days_of_cover, reorder_by_date: row.reorder_by_date, suggested_qty: row.suggested_qty,
      message: row.status + ': ' + displayName_(p) + ', ' + row.on_hand + ' on hand' +
        (row.days_of_cover !== null ? ', ' + row.days_of_cover + ' days of cover' : '')
    };
  });
  return { today: today, items: items };
}

/**
 * The products this person has not been told about in the last 3 days, plus any whose status
 * got worse since. Old log rows without a recipient count for nobody.
 */
function newForRecipient_(items, log, email, today) {
  var since = addDays(today, -(ALERT_REPEAT_DAYS - 1));
  var who = String(email).toLowerCase();
  var recent = {};
  log.forEach(function (a) {
    if (String(a.recipient || '').toLowerCase() !== who) return;
    if (a.date < since || !(a.alert_type in ALERT_RANK)) return;
    var prev = recent[a.sku];
    if (!prev || ALERT_RANK[a.alert_type] < ALERT_RANK[prev]) recent[a.sku] = a.alert_type;
  });
  return items.filter(function (i) {
    var last = recent[i.sku];
    return !last || ALERT_RANK[i.status] < ALERT_RANK[last];
  });
}

/** Sends one alert email and records each product in AlertLog for this person. */
function sendAlert_(recipient, plan, settings) {
  var email = composeAlertEmail_(plan, settings, recipient);
  MailApp.sendEmail({ to: recipient.email, subject: email.subject, body: email.text, htmlBody: email.html });
  appendRows_('AlertLog', plan.items.map(function (item) {
    return { date: plan.today, sku: item.sku, alert_type: item.status, message: item.message, emailed: true, recipient: recipient.email };
  }));
}

// ---------------------------------------------------------------- email text (English / Spanish)

var ALERT_TEXT = {
  en: {
    subject: '{company} stock alert: {parts}',
    out: '{n} out of stock', reorder: '{n} to reorder', low: '{n} running low',
    heading: '{company} stock alert', intro: '{company} stock alert for {date}',
    sectionOut: 'Out of stock', sectionReorder: 'Reorder now',
    sectionLow: 'Running low (could run out within {days} days plus lead time)',
    product: 'Product', onHand: 'On hand', cover: 'Days of cover', reorderBy: 'Reorder by', suggested: 'Suggested qty',
    noSales: 'no recent sales', days: '{n} days',
    line: '- {name} ({sku}): {onHand} on hand, {cover}, reorder by {reorderBy}, suggested order {qty}',
    open: 'Open the reorder plan', openText: 'Open the app: {url}',
    footer: 'You get this email {schedule} because your address is on the alert list in Settings. Each product is repeated at most every 3 days unless its status gets worse.',
    setupSubject: '{company}: stock alerts are set up',
    setupBody: 'You will get a stock alert {schedule}. Right now nothing needs attention.',
    daily: 'every day at {time} ({tz})', weekdays: 'Monday to Friday at {time} ({tz})', weekly: 'every {day} at {time} ({tz})',
    dayNames: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  },
  es: {
    subject: 'Alerta de inventario de {company}: {parts}',
    out: '{n} agotados', reorder: '{n} por pedir', low: '{n} con inventario bajo',
    heading: 'Alerta de inventario de {company}', intro: 'Alerta de inventario de {company} del {date}',
    sectionOut: 'Agotados', sectionReorder: 'Pedir ya',
    sectionLow: 'Inventario bajo (podría agotarse en {days} días más el tiempo de entrega)',
    product: 'Producto', onHand: 'En inventario', cover: 'Días de cobertura', reorderBy: 'Pedir antes de', suggested: 'Cant. sugerida',
    noSales: 'sin ventas recientes', days: '{n} días',
    line: '- {name} ({sku}): {onHand} en inventario, {cover}, pedir antes de {reorderBy}, pedido sugerido {qty}',
    open: 'Abrir el plan de pedidos', openText: 'Abrir la app: {url}',
    footer: 'Recibe este correo {schedule} porque su dirección está en la lista de alertas en Ajustes. Cada producto se repite como máximo cada 3 días, salvo que su estado empeore.',
    setupSubject: '{company}: las alertas de inventario están activadas',
    setupBody: 'Recibirá una alerta de inventario {schedule}. Por ahora no hay nada que requiera atención.',
    daily: 'todos los días a las {time} ({tz})', weekdays: 'de lunes a viernes a las {time} ({tz})', weekly: 'cada {day} a las {time} ({tz})',
    dayNames: ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
  }
};

function alertText_(language) {
  return ALERT_TEXT[language] || ALERT_TEXT.en;
}

/** Replaces {name} placeholders. */
function fill_(template, values) {
  return String(template).replace(/\{(\w+)\}/g, function (m, key) { return key in values ? values[key] : m; });
}

/** "every day at 08:30 (America/Costa_Rica)" in the person's language. */
function describeSchedule_(recipient) {
  var tx = alertText_(recipient.language);
  var hour = Number(recipient.hour);
  var minute = Number(recipient.minute) || 0;
  var values = {
    time: (hour < 10 ? '0' : '') + hour + ':' + (minute < 10 ? '0' : '') + minute,
    tz: recipient.timezone || DEFAULT_ALERT_TZ,
    day: tx.dayNames[(Number(recipient.weekday) || 1) - 1]
  };
  return fill_(tx[recipient.frequency] || tx.daily, values);
}

/** Builds the subject, plain text and HTML of an alert email in the person's language. */
function composeAlertEmail_(plan, settings, recipient) {
  var tx = alertText_(recipient.language);
  var company = settings.company_name || 'SunSpectra';
  var warnDays = Number(settings.stockout_warning_days) || 14;
  var sections = [['OUT', tx.sectionOut], ['REORDER NOW', tx.sectionReorder], ['LOW', fill_(tx.sectionLow, { days: warnDays })]];

  var counts = {};
  plan.items.forEach(function (i) { counts[i.status] = (counts[i.status] || 0) + 1; });
  var parts = [];
  if (counts['OUT']) parts.push(fill_(tx.out, { n: counts['OUT'] }));
  if (counts['REORDER NOW']) parts.push(fill_(tx.reorder, { n: counts['REORDER NOW'] }));
  if (counts['LOW']) parts.push(fill_(tx.low, { n: counts['LOW'] }));
  var subject = fill_(tx.subject, { company: company, parts: parts.join(', ') });

  var cover = function (i) { return i.days_of_cover === null ? tx.noSales : fill_(tx.days, { n: i.days_of_cover }); };
  var text = [fill_(tx.intro, { company: company, date: plan.today }), ''];
  var html = ['<div style="font-family:Arial,sans-serif;color:#2b2a1e">',
    '<h2 style="color:#2f6b3b;margin:0 0 4px">' + esc_(fill_(tx.heading, { company: company })) + '</h2>',
    '<p style="margin:0 0 16px;color:#5e5a47">' + esc_(plan.today) + '</p>'];

  sections.forEach(function (section) {
    var items = plan.items.filter(function (i) { return i.status === section[0]; });
    if (!items.length) return;
    text.push(section[1].toUpperCase());
    items.forEach(function (i) {
      text.push(fill_(tx.line, { name: i.name, sku: i.sku, onHand: i.on_hand, cover: cover(i), reorderBy: i.reorder_by_date || '-', qty: i.suggested_qty }));
    });
    text.push('');
    html.push('<h3 style="margin:16px 0 6px">' + esc_(section[1]) + '</h3>',
      '<table cellpadding="6" style="border-collapse:collapse;font-size:14px">',
      '<tr style="background:#f4ead2;text-align:left"><th>' + esc_(tx.product) + '</th><th>' + esc_(tx.onHand) + '</th><th>' + esc_(tx.cover) +
      '</th><th>' + esc_(tx.reorderBy) + '</th><th>' + esc_(tx.suggested) + '</th></tr>');
    items.forEach(function (i) {
      html.push('<tr style="border-bottom:1px solid #e5d9bd"><td>' + esc_(i.name) + '<br><small style="color:#5e5a47">' + esc_(i.sku) +
        '</small></td><td align="right">' + i.on_hand + '</td><td align="right">' + esc_(cover(i)) +
        '</td><td>' + esc_(i.reorder_by_date || '-') + '</td><td align="right">' + i.suggested_qty + '</td></tr>');
    });
    html.push('</table>');
  });

  addLinkAndFooter_(text, html, settings, tx, recipient);
  return { subject: subject, text: text.join('\n'), html: html.join('') };
}

/** "You're set up, nothing needs attention" email, sent on save when there is nothing to report. */
function composeSetupEmail_(recipient, settings) {
  var tx = alertText_(recipient.language);
  var company = settings.company_name || 'SunSpectra';
  var body = fill_(tx.setupBody, { schedule: describeSchedule_(recipient) });
  var text = [body, ''];
  var html = ['<div style="font-family:Arial,sans-serif;color:#2b2a1e">',
    '<h2 style="color:#2f6b3b;margin:0 0 12px">' + esc_(fill_(tx.setupSubject, { company: company })) + '</h2>',
    '<p>' + esc_(body) + '</p>'];
  addLinkAndFooter_(text, html, settings, tx, recipient);
  return { subject: fill_(tx.setupSubject, { company: company }), text: text.join('\n'), html: html.join('') };
}

function addLinkAndFooter_(text, html, settings, tx, recipient) {
  if (settings.app_url) {
    text.push(fill_(tx.openText, { url: settings.app_url + '#/reorder' }));
    html.push('<p style="margin-top:20px"><a href="' + esc_(settings.app_url) + '#/reorder" style="background:#2f6b3b;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">' +
      esc_(tx.open) + '</a></p>');
  }
  var footer = fill_(tx.footer, { schedule: describeSchedule_(recipient) });
  text.push('', footer);
  html.push('<p style="color:#5e5a47;font-size:12px;margin-top:24px">' + esc_(footer) + '</p></div>');
}

function esc_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
