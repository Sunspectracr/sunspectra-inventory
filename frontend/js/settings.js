// settings.js: who gets the stock alert email (each person with their own time, time zone,
// frequency and language), the other settings grouped by topic, and the supplier list.
import { getBootstrap, write, call } from './api.js';
import { t, getLang } from './i18n.js';
import { esc, toast, withLoading, errorBox, openDialog, closeDialog, confirmDialog, optionsHtml, loadingHtml } from './utils.js';

// The settings saved by the form's Save button, in sections: [section title key, hint key, fields].
// Field: [setting key, label key, input type, hint key]. The alert list is separate (each person
// is saved with their own button).
const SECTIONS = [
  ['set.sectionAlerts', 'set.sectionAlertsHint', [
    ['app_url', 'set.appUrl', 'url']
  ]],
  ['set.sectionCompany', null, [
    ['company_name', 'set.companyName', 'text']
  ]],
  ['set.sectionRules', 'set.sectionRulesHint', [
    ['service_level', 'set.serviceLevel', 'select', 'set.serviceLevelHint'],
    ['forecast_window_days', 'set.forecastWindow', 'number'],
    ['stockout_warning_days', 'set.warningDays', 'number'],
    ['spike_multiplier', 'set.spike', 'number', 'set.spikeHint']
  ]]
];
const FIELDS = SECTIONS.flatMap(([, , fields]) => fields);
const SERVICE_LEVELS = [['0.9', '90%'], ['0.95', '95%'], ['0.98', '98%']];
const EMAIL_RE = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;

// ---- choices for the alert list
const pad2 = (n) => String(Number(n) || 0).padStart(2, '0');
const FALLBACK_ZONES = ['America/Costa_Rica', 'America/Mexico_City', 'America/Bogota', 'America/Lima', 'America/New_York',
  'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo', 'Europe/London', 'Europe/Madrid',
  'Europe/Berlin', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Australia/Sydney', 'UTC'];
/** Every time zone the browser knows (falls back to a short list in older browsers). */
function timeZones(current) {
  let zones = FALLBACK_ZONES;
  try { if (Intl.supportedValuesOf) zones = Intl.supportedValuesOf('timeZone'); } catch { /* keep the short list */ }
  return [...new Set([current, ...zones].filter(Boolean))].sort();
}
function browserZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Costa_Rica'; } catch { return 'America/Costa_Rica'; }
}

export async function render(container) {
  const boot = await getBootstrap();
  const s = boot.settings;

  const input = ([key, , type]) => {
    if (type === 'select') {
      return `<select id="s-${key}" name="${key}">${SERVICE_LEVELS.map(([v, l]) =>
        `<option value="${v}"${Number(s[key]) === Number(v) ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    }
    return `<input id="s-${key}" name="${key}" type="${type}" ${type === 'number' ? 'step="any" inputmode="decimal"' : ''} value="${esc(s[key] ?? '')}">`;
  };

  const sectionHtml = ([titleKey, hintKey, fields], i) => `
    <h2 style="${i ? '' : 'margin-top:0'}">${esc(t(titleKey))}</h2>
    ${hintKey ? `<p class="muted small" style="margin-top:-.4rem">${esc(t(hintKey))}</p>` : ''}
    <div class="form-grid">${fields.map((f) => `<div class="field"><label for="s-${f[0]}">${esc(t(f[1]))}</label>${input(f)}
      ${f[3] ? `<div class="hint">${esc(t(f[3]))}</div>` : ''}</div>`).join('')}</div>`;

  container.innerHTML = `
    <div class="page-head"><div><h1>${esc(t('set.title'))}</h1><div class="muted small">${esc(t('set.saveNote'))}</div></div></div>

    <div class="card" id="alert-card">
      <h2 style="margin-top:0">${esc(t('set.alertRecipients'))}</h2>
      <p class="muted small" style="margin-top:-.4rem">${esc(t('set.alertRecipientsHint'))}</p>
      <div id="recipients">${loadingHtml()}</div>
      <h3>${esc(t('set.addPerson'))}</h3>
      <form class="recipient new" id="add-recipient" novalidate>
        ${recipientFields({ email: '', hour: 8, minute: 0, timezone: browserZone(), frequency: 'daily', weekday: 1, language: getLang() }, 'new')}
        <div class="actions-row"><button type="submit">${esc(t('set.addAndSend'))}</button></div>
      </form>
      <div id="recipient-error"></div>
    </div>

    <form class="card" id="settings-form" novalidate>
      ${SECTIONS.map(sectionHtml).join('')}
      <label class="check"><input type="checkbox" name="include_samples_in_demand" ${String(s.include_samples_in_demand).toUpperCase() === 'TRUE' ? 'checked' : ''}>
        ${esc(t('set.includeSamples'))}</label>
      <div id="settings-error"></div>
      <p><button type="submit" id="save-settings">${esc(t('common.save'))}</button></p>
    </form>

    <div class="card">
      <div class="page-head" style="margin:0">
        <h2 style="margin:0">${esc(t('set.suppliers'))}</h2>
        <button type="button" class="secondary" id="add-supplier">${esc(t('set.addSupplier'))}</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>${esc(t('set.supplierName'))}</th><th>${esc(t('set.contact'))}</th><th>${esc(t('set.email'))}</th>
          <th>${esc(t('set.phone'))}</th><th>${esc(t('set.notes'))}</th><th></th></tr></thead>
        <tbody>${boot.suppliers.map((sup) => `<tr>
          <td>${esc(sup.name)}</td><td>${esc(sup.contact)}</td><td>${esc(sup.email)}</td><td>${esc(sup.phone)}</td>
          <td class="small">${esc(sup.notes)}</td>
          <td class="actions"><button type="button" class="secondary small" data-edit="${esc(sup.supplier_id)}">${esc(t('common.edit'))}</button></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>`;

  setupRecipients(container);

  // ---- the other settings: saved together with the Save button
  const form = container.querySelector('#settings-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const settings = Object.fromEntries(FIELDS.map(([key]) => [key, form.elements[key].value.trim()]));
    settings.include_samples_in_demand = form.elements.include_samples_in_demand.checked ? 'TRUE' : 'FALSE';
    withLoading(container.querySelector('#save-settings'), async () => {
      try {
        await write('updateSettings', { settings });
        container.querySelector('#settings-error').innerHTML = '';
        toast(t('common.saved'));
      } catch (err) {
        container.querySelector('#settings-error').innerHTML = errorBox(err);
      }
    });
  });

  const reload = () => render(container);
  container.querySelector('#add-supplier').addEventListener('click', () => openSupplierForm(null, reload));
  container.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () =>
    openSupplierForm(boot.suppliers.find((x) => x.supplier_id === b.dataset.edit), reload)));
}

// ================================================================ the alert list

/** The inputs for one person (used for each saved person and for "Add a person"). */
function recipientFields(r, id) {
  const field = (name, label, control) => `<div class="field"><label for="${id}-${name}">${esc(t(label))}</label>${control}</div>`;
  const days = [1, 2, 3, 4, 5, 6, 7].map((d) => [d, t('set.day.' + d)]);
  return `<div class="recipient-grid">
    ${field('email', 'set.col.email', `<input id="${id}-email" name="email" type="email" inputmode="email" autocomplete="off" value="${esc(r.email)}" placeholder="${esc(t('set.emailPlaceholder'))}">`)}
    <div class="field"><label for="${id}-time">${esc(t('set.col.time'))}</label>
      <input id="${id}-time" name="time" type="time" step="300" required value="${pad2(r.hour)}:${pad2(r.minute)}">
      <div class="hint">${esc(t('set.timeHint'))}</div></div>
    ${field('timezone', 'set.col.timezone', `<select id="${id}-timezone" name="timezone">${optionsHtml(timeZones(r.timezone).map((z) => [z, z.replace(/_/g, ' ')]), r.timezone)}</select>`)}
    ${field('frequency', 'set.col.frequency', `<select id="${id}-frequency" name="frequency">${optionsHtml(['daily', 'weekdays', 'weekly'].map((f) => [f, t('set.freq.' + f)]), r.frequency)}</select>`)}
    <div class="field weekday-field${r.frequency === 'weekly' ? '' : ' hidden'}"><label for="${id}-weekday">${esc(t('set.col.weekday'))}</label>
      <select id="${id}-weekday" name="weekday">${optionsHtml(days, r.weekday)}</select></div>
    ${field('language', 'set.col.language', `<select id="${id}-language" name="language">${optionsHtml([['en', t('set.lang.en')], ['es', t('set.lang.es')]], r.language)}</select>`)}
  </div>`;
}

/** Reads a person's inputs from their form. */
function readRecipient(form) {
  const v = (name) => form.elements[name].value;
  const [hour, minute] = (v('time') || '').split(':').map(Number);
  return {
    email: v('email').trim(), hour, minute, timezone: v('timezone'),
    frequency: v('frequency'), weekday: Number(v('weekday')), language: v('language')
  };
}

/** Shows the Day box only for "once a week". */
function wireFrequency(form) {
  const freq = form.elements.frequency;
  freq.addEventListener('change', () => form.querySelector('.weekday-field').classList.toggle('hidden', freq.value !== 'weekly'));
}

function setupRecipients(container) {
  const listEl = container.querySelector('#recipients');
  const errorEl = container.querySelector('#recipient-error');
  let people = [];

  const showSaved = (res) => {
    if (res.email_sent) toast(t('set.recipientSaved', { email: res.recipient.email }));
    else toast(t('set.recipientSavedNoEmail', { reason: res.email_error || '?' }), 'error');
  };

  const draw = () => {
    if (!people.length) { listEl.innerHTML = `<div class="msg warn">${esc(t('set.alertNone'))}</div>`; return; }
    listEl.innerHTML = people.map((r) => `
      <form class="recipient" data-id="${esc(r.recipient_id)}" novalidate>
        ${recipientFields(r, 'r-' + r.recipient_id)}
        <div class="actions-row">
          <button type="submit">${esc(t('set.saveAndSend'))}</button>
          <button type="button" class="danger" data-remove>${esc(t('set.removeEmail'))}</button>
          <span class="muted small">${esc(r.added_by === 'old alert list' ? t('set.fromOldList') : t('set.addedBy', { name: r.added_by || '?' }))}</span>
        </div>
      </form>`).join('');

    listEl.querySelectorAll('form.recipient').forEach((form) => {
      const person = people.find((p) => p.recipient_id === form.dataset.id);
      wireFrequency(form);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const data = { ...readRecipient(form), recipient_id: person.recipient_id };
        if (!EMAIL_RE.test(data.email)) { errorEl.innerHTML = errorBox({ message: t('set.emailBad') }); return; }
        if (!Number.isInteger(data.hour) || !Number.isInteger(data.minute)) { errorEl.innerHTML = errorBox({ message: t('set.timeBad') }); return; }
        withLoading(form.querySelector('[type=submit]'), async () => {
          try {
            const res = await write('saveRecipient', { recipient: data });
            errorEl.innerHTML = '';
            showSaved(res);
            await load();
          } catch (err) {
            errorEl.innerHTML = errorBox(err);
          }
        });
      });
      form.querySelector('[data-remove]').addEventListener('click', async (e) => {
        const button = e.currentTarget;
        const last = people.length === 1;
        const ok = await confirmDialog(t('set.removeEmailTitle'),
          `<p>${esc(t('set.removeEmailBody', { email: person.email }))}</p>${last ? `<p class="msg warn">${esc(t('set.removeLastBody'))}</p>` : ''}`,
          t('set.removeEmail'));
        if (!ok) return;
        await withLoading(button, async () => {
          try {
            await write('removeRecipient', { recipient_id: person.recipient_id });
            errorEl.innerHTML = '';
            toast(t('set.emailRemoved', { email: person.email }));
            await load();
          } catch (err) {
            errorEl.innerHTML = errorBox(err);
          }
        });
      });
    });
  };

  const load = async () => {
    try {
      const data = await call('listRecipients');
      people = data.recipients;
      draw();
    } catch (err) {
      listEl.innerHTML = errorBox(err);
    }
  };

  const addForm = container.querySelector('#add-recipient');
  wireFrequency(addForm);
  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = readRecipient(addForm);
    if (!EMAIL_RE.test(data.email)) { errorEl.innerHTML = errorBox({ message: t('set.emailBad') }); return; }
    if (!Number.isInteger(data.hour) || !Number.isInteger(data.minute)) { errorEl.innerHTML = errorBox({ message: t('set.timeBad') }); return; }
    if (people.some((p) => p.email.toLowerCase() === data.email.toLowerCase())) {
      errorEl.innerHTML = errorBox({ message: t('set.emailDuplicate', { email: data.email }) });
      return;
    }
    withLoading(addForm.querySelector('[type=submit]'), async () => {
      try {
        const res = await write('saveRecipient', { recipient: data });
        errorEl.innerHTML = '';
        addForm.elements.email.value = '';
        showSaved(res);
        await load();
      } catch (err) {
        errorEl.innerHTML = errorBox(err);
      }
    });
  });

  load();
}

function openSupplierForm(supplier, onSaved) {
  const s = supplier || {};
  const fields = [['name', 'set.supplierName'], ['contact', 'set.contact'], ['email', 'set.email'], ['phone', 'set.phone'], ['notes', 'set.notes']];
  const dlg = openDialog(supplier ? t('set.editSupplier') : t('set.newSupplier'),
    `<form id="supplier-form" novalidate>${fields.map(([k, label]) => `<div class="field"><label for="sup-${k}">${esc(t(label))}</label>
      <input id="sup-${k}" name="${k}" type="${k === 'email' ? 'email' : 'text'}" value="${esc(s[k] || '')}"></div>`).join('')}
      <div id="supplier-error"></div></form>`,
    `<button type="button" class="secondary" data-close>${esc(t('common.cancel'))}</button>
     <button type="submit" form="supplier-form" id="save-supplier">${esc(t('common.save'))}</button>`);
  const form = dlg.querySelector('#supplier-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    if (supplier) data.supplier_id = supplier.supplier_id;
    withLoading(dlg.querySelector('#save-supplier'), async () => {
      try {
        await write('upsertSupplier', { supplier: data });
        closeDialog();
        toast(t('common.saved'));
        onSaved();
      } catch (err) {
        dlg.querySelector('#supplier-error').innerHTML = errorBox(err);
      }
    });
  });
}
