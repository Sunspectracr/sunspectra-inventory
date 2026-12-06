// settings.js: who gets the daily alert email (a list you can add to and remove from), the other
// settings grouped by topic, and the supplier list.
import { getBootstrap, write } from './api.js';
import { t } from './i18n.js';
import { esc, toast, withLoading, errorBox, openDialog, closeDialog, confirmDialog } from './utils.js';

// The settings saved by the form's Save button, in sections: [section title key, hint key, fields].
// Field: [setting key, label key, input type, hint key]. The alert emails are not here: they have their
// own list with Add and Remove, which saves straight away.
const SECTIONS = [
  ['set.sectionAlerts', 'set.sectionAlertsHint', [
    ['alert_hour', 'set.alertHour', 'number'],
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

/** "a@x.com, b@y.com" -> ["a@x.com", "b@y.com"] (no blanks, no repeats). The Sheet keeps them comma-separated. */
export function parseEmails(value) {
  const seen = new Set();
  return String(value || '').split(/[,;\s]+/).map((x) => x.trim()).filter((x) => {
    const key = x.toLowerCase();
    if (!x || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
      <div id="email-list"></div>
      <form class="inline-form" id="email-form" novalidate>
        <div class="field" style="flex:1;min-width:220px;margin:0">
          <label for="new-email">${esc(t('set.addEmail'))}</label>
          <input id="new-email" type="email" inputmode="email" autocomplete="off" placeholder="${esc(t('set.emailPlaceholder'))}">
        </div>
        <button type="submit" id="add-email">${esc(t('set.addEmailButton'))}</button>
      </form>
      <div id="email-error"></div>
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

  // ---- alert recipients: each add or remove is saved straight away
  const listEl = container.querySelector('#email-list');
  const errorEl = container.querySelector('#email-error');
  let emails = parseEmails(s.alert_email);

  const drawEmails = () => {
    listEl.innerHTML = emails.length
      ? `<ul class="email-list">${emails.map((email, i) => `<li><span class="email">${esc(email)}</span>
          <button type="button" class="danger small" data-remove="${i}" aria-label="${esc(t('set.removeEmail'))} ${esc(email)}">${esc(t('set.removeEmail'))}</button></li>`).join('')}</ul>`
      : `<div class="msg warn">${esc(t('set.alertNone'))}</div>`;
    listEl.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', () => removeEmail(emails[Number(btn.dataset.remove)], btn)));
  };

  /** Re-reads the list from the server first, so two people editing at once don't overwrite each other. */
  const change = async (button, update, message) => {
    await withLoading(button, async () => {
      try {
        const fresh = await getBootstrap(true);
        const next = update(parseEmails(fresh.settings.alert_email));
        if (!next) return;
        await write('updateSettings', { settings: { alert_email: next.join(', ') } });
        emails = next;
        errorEl.innerHTML = '';
        drawEmails();
        toast(message);
      } catch (err) {
        errorEl.innerHTML = errorBox(err);
      }
    });
  };

  const removeEmail = async (email, button) => {
    const last = emails.length === 1;
    const ok = await confirmDialog(t('set.removeEmailTitle'),
      `<p>${esc(t('set.removeEmailBody', { email }))}</p>${last ? `<p class="msg warn">${esc(t('set.removeLastBody'))}</p>` : ''}`, t('set.removeEmail'));
    if (!ok) return;
    await change(button, (current) => current.filter((x) => x.toLowerCase() !== email.toLowerCase()), t('set.emailRemoved', { email }));
  };

  container.querySelector('#email-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const field = container.querySelector('#new-email');
    const email = field.value.trim();
    if (!EMAIL_RE.test(email)) { errorEl.innerHTML = errorBox({ message: t('set.emailBad') }); return; }
    if (emails.some((x) => x.toLowerCase() === email.toLowerCase())) { errorEl.innerHTML = errorBox({ message: t('set.emailDuplicate', { email }) }); return; }
    change(container.querySelector('#add-email'), (current) => {
      if (current.some((x) => x.toLowerCase() === email.toLowerCase())) { errorEl.innerHTML = errorBox({ message: t('set.emailDuplicate', { email }) }); return null; }
      field.value = '';
      return [...current, email];
    }, t('set.emailAdded', { email }));
  });
  drawEmails();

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
