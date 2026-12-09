// reorder.js: what to order now, how much, by when and from whom. Each product has a Reorder
// button: the order popup records a production batch or supplier order, and the product moves to
// "On order" until it is marked as received (stock is added) or cancelled. Exports to CSV too.
import { getBootstrap, write } from './api.js';
import { t } from './i18n.js';
import {
  esc, money, num, fmtDate, todayISO, addDays, productMap, statusBadge, downloadCSV, withLoading, productLabel,
  openDialog, closeDialog, confirmDialog, errorBox, toast, optionsHtml
} from './utils.js';

const STATUS_RANK = { 'OUT': 0, 'REORDER NOW': 1, 'LOW': 2, 'OK': 3, 'INACTIVE': 4 };
let includeLow = false;
const edited = {}; // sku -> quantity typed by the person (kept while the app is open)

export async function render(container) {
  const boot = await getBootstrap();
  const products = productMap(boot);
  const suppliers = Object.fromEntries(boot.suppliers.map((s) => [s.supplier_id, s]));
  const onOrder = new Set(boot.orders.map((o) => o.sku));

  container.innerHTML = `
    <div class="page-head">
      <div><h1>${esc(t('ro.title'))}</h1><div class="muted">${esc(t('ro.subtitle'))}</div></div>
      <button type="button" class="secondary" id="ro-export">${esc(t('common.exportCsv'))}</button>
    </div>
    <label class="check" style="margin-bottom:1rem"><input type="checkbox" id="ro-low" ${includeLow ? 'checked' : ''}> ${esc(t('ro.includeLow'))}</label>
    <div id="ro-table"></div>
    <div id="ro-orders"></div>`;

  // Products to order: not the ones already on order.
  const rowsNow = () => boot.summary
    .filter((r) => products[r.sku]?.active && !onOrder.has(r.sku) &&
      (r.status === 'OUT' || r.status === 'REORDER NOW' || (includeLow && r.status === 'LOW')))
    .sort((a, b) => (STATUS_RANK[a.status] - STATUS_RANK[b.status]) || String(a.reorder_by_date).localeCompare(String(b.reorder_by_date)))
    .map((r) => {
      const p = products[r.sku];
      const qty = edited[r.sku] ?? r.suggested_qty;
      return { ...r, name: productLabel(p), unit_cost: p.unit_cost || 0, qty, cost: qty * (p.unit_cost || 0),
        supplier: suppliers[p.supplier_id]?.name || t('ro.noSupplier'), supplier_email: suppliers[p.supplier_id]?.email || '' };
    });

  const reload = () => render(container);

  const draw = () => {
    const rows = rowsNow();
    const el = container.querySelector('#ro-table');
    if (!rows.length) { el.innerHTML = `<div class="card msg info">${esc(t('ro.nothing'))}</div>`; return; }
    const total = rows.reduce((sum, r) => sum + r.cost, 0);
    el.innerHTML = `<div class="card" style="padding:0"><div class="table-wrap"><table>
      <thead><tr>
        <th>${esc(t('col.product'))}</th><th>${esc(t('col.status'))}</th><th class="num">${esc(t('col.onHand'))}</th>
        <th>${esc(t('fc.reorderBy'))}</th><th>${esc(t('col.supplier'))}</th><th class="num">${esc(t('ro.qty'))}</th>
        <th class="num">${esc(t('ro.unitCost'))}</th><th class="num">${esc(t('ro.estCost'))}</th><th></th>
      </tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td><a href="#/products/${encodeURIComponent(r.sku)}">${esc(r.name)}</a><div class="muted small">${esc(r.sku)}</div></td>
        <td>${statusBadge(r.status)}</td>
        <td class="num">${num(r.on_hand)}</td>
        <td class="nowrap">${fmtDate(r.reorder_by_date)}${r.reorder_by_date && r.reorder_by_date < boot.today ? ` <span class="small" style="color:var(--danger)">(${esc(t('fc.overdue'))})</span>` : ''}</td>
        <td class="small">${esc(r.supplier)}</td>
        <td class="num"><input type="number" min="0" step="1" inputmode="numeric" value="${r.qty}" data-sku="${esc(r.sku)}"
          aria-label="${esc(t('ro.qty'))} ${esc(r.sku)}" style="width:90px;text-align:right"></td>
        <td class="num">${money(r.unit_cost)}</td>
        <td class="num" data-cost="${esc(r.sku)}">${money(r.cost)}</td>
        <td class="actions"><button type="button" class="small" data-order="${esc(r.sku)}">${esc(t('ro.reorder'))}</button></td>
      </tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="7">${esc(t('ro.total'))}</th><th class="num" id="ro-total">${money(total)}</th><th></th></tr></tfoot>
    </table></div></div>`;

    el.querySelectorAll('input[data-sku]').forEach((input) => input.addEventListener('input', () => {
      edited[input.dataset.sku] = Math.max(0, Math.round(Number(input.value) || 0));
      const fresh = rowsNow();
      el.querySelector(`[data-cost="${CSS.escape(input.dataset.sku)}"]`).textContent = money(fresh.find((r) => r.sku === input.dataset.sku).cost);
      el.querySelector('#ro-total').textContent = money(fresh.reduce((sum, r) => sum + r.cost, 0));
    }));
    el.querySelectorAll('[data-order]').forEach((btn) => btn.addEventListener('click', () => {
      const r = rowsNow().find((x) => x.sku === btn.dataset.order);
      openOrderDialog(r, products[r.sku], boot, async () => { delete edited[r.sku]; await reload(); });
    }));
  };

  drawOrders(container.querySelector('#ro-orders'), boot, products, suppliers, reload);

  container.querySelector('#ro-low').addEventListener('change', (e) => { includeLow = e.target.checked; draw(); });
  container.querySelector('#ro-export').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
    const rows = rowsNow().filter((r) => r.qty > 0);
    downloadCSV(`reorder-plan-${todayISO()}.csv`, rows, [
      ['supplier', 'supplier'], ['supplier_email', 'supplier_email'], ['sku', 'sku'], ['name', 'product'],
      ['status', 'status'], ['on_hand', 'on_hand'], ['reorder_by_date', 'reorder_by'], ['qty', 'order_qty'],
      ['unit_cost', 'unit_cost'], [(r) => r.cost.toFixed(2), 'estimated_cost']
    ]);
  }));
  draw();
}

// ================================================================ the order popup

function openOrderDialog(r, p, boot, onDone) {
  const supplierOptions = boot.suppliers.map((s) => [s.supplier_id, s.name]);
  const defaultKind = (p.supplier_id || 'SUP-INHOUSE') === 'SUP-INHOUSE' ? 'PRODUCTION' : 'RESTOCK';
  const field = (id, label, control, hint = '') => `<div class="field"><label for="${id}">${esc(label)}</label>${control}${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;

  const body = `<form id="order-form" novalidate>
    <p style="margin-top:0"><strong>${esc(productLabel(p))}</strong> <span class="muted small">${esc(p.sku)}</span><br>
      ${statusBadge(r.status)} <span class="small">${esc(t('ro.orderContext', { onHand: num(r.on_hand), reorderBy: fmtDate(r.reorder_by_date), lead: p.lead_time_days }))}</span></p>
    <div class="form-grid">
      ${field('o-qty', t('ro.qty'), `<input id="o-qty" name="qty" type="number" min="1" step="1" inputmode="numeric" value="${esc(r.qty || p.min_order_qty || 1)}">`,
        t('ro.qtyHint', { suggested: num(r.suggested_qty), moq: num(p.min_order_qty || 1) }))}
      ${field('o-kind', t('ro.kind'), `<select id="o-kind" name="kind">${optionsHtml([['PRODUCTION', t('ro.kind.PRODUCTION')], ['RESTOCK', t('ro.kind.RESTOCK')]], defaultKind)}</select>`)}
      ${field('o-supplier', t('col.supplier'), `<select id="o-supplier" name="supplier_id">${optionsHtml(supplierOptions, p.supplier_id, '—')}</select>`)}
      ${field('o-expected', t('ro.expected'), `<input id="o-expected" name="expected_on" type="date" value="${esc(addDays(boot.today, Number(p.lead_time_days) || 7))}">`,
        t('ro.expectedHint', { lead: p.lead_time_days }))}
      ${field('o-reference', t('ro.reference'), `<input id="o-reference" name="reference" placeholder="PO-123, BATCH-77…">`)}
      ${field('o-note', t('col.note'), `<input id="o-note" name="note">`)}
    </div>
    <div id="o-supplier-info" class="msg info small"></div>
    <p class="small">${esc(t('ro.estCost'))}: <strong id="o-cost"></strong></p>
    <div id="o-error"></div>
  </form>`;
  const dlg = openDialog(t('ro.orderTitle'), body,
    `<button type="button" class="secondary" data-close>${esc(t('common.cancel'))}</button>
     <button type="submit" form="order-form" id="o-save">${esc(t('ro.placeOrder'))}</button>`);
  const form = dlg.querySelector('#order-form');

  const refresh = () => {
    const qty = Math.max(0, Number(form.elements.qty.value) || 0);
    dlg.querySelector('#o-cost').textContent = money(qty * (Number(p.unit_cost) || 0));
    const s = boot.suppliers.find((x) => x.supplier_id === form.elements.supplier_id.value);
    const info = s ? [s.contact, s.email, s.phone].filter(Boolean).join(' · ') : '';
    const box = dlg.querySelector('#o-supplier-info');
    box.textContent = s ? `${s.name}${info ? ': ' + info : ''}${s.notes ? ' (' + s.notes + ')' : ''}` : '';
    box.classList.toggle('hidden', !s);
  };
  form.elements.qty.addEventListener('input', refresh);
  form.elements.supplier_id.addEventListener('change', refresh);
  refresh();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    data.sku = p.sku;
    data.qty = Number(data.qty);
    withLoading(dlg.querySelector('#o-save'), async () => {
      try {
        await write('createOrder', data);
        closeDialog();
        toast(t('ro.ordered', { name: productLabel(p) }));
        await onDone();
      } catch (err) {
        dlg.querySelector('#o-error').innerHTML = errorBox(err);
      }
    });
  });
}

// ================================================================ on order: received / cancel

function drawOrders(el, boot, products, suppliers, reload) {
  if (!boot.orders.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="card" style="margin-top:1rem">
    <h2 style="margin-top:0">${esc(t('ro.onOrder'))}</h2>
    <p class="muted small" style="margin-top:-.4rem">${esc(t('ro.onOrderHint'))}</p>
    <div class="table-wrap"><table class="compact">
      <thead><tr><th>${esc(t('col.product'))}</th><th class="num">${esc(t('ro.qty'))}</th><th>${esc(t('ro.kind'))}</th>
        <th>${esc(t('col.supplier'))}</th><th>${esc(t('ro.orderedOn'))}</th><th>${esc(t('ro.expected'))}</th>
        <th>${esc(t('ro.reference'))}</th><th class="num">${esc(t('ro.estCost'))}</th><th></th></tr></thead>
      <tbody>${boot.orders.map((o) => {
        const late = o.expected_on < boot.today;
        return `<tr>
          <td><a href="#/products/${encodeURIComponent(o.sku)}">${esc(productLabel(products[o.sku]) || o.sku)}</a>
            <div class="muted small">${esc(o.sku)} · ${esc(t('ro.by', { name: o.created_by }))}</div></td>
          <td class="num">${num(o.qty)}</td>
          <td>${esc(t('ro.kind.' + o.kind))}</td>
          <td class="small">${esc(suppliers[o.supplier_id]?.name || '')}</td>
          <td class="nowrap">${fmtDate(o.ordered_on)}</td>
          <td class="nowrap">${fmtDate(o.expected_on)}${late ? ` <span class="small" style="color:var(--danger)">(${esc(t('ro.late'))})</span>` : ''}</td>
          <td class="small">${esc(o.reference)}</td>
          <td class="num">${money(o.est_cost)}</td>
          <td class="actions"><button type="button" class="small" data-receive="${esc(o.order_id)}">${esc(t('ro.received'))}</button>
            <button type="button" class="small danger" data-cancel="${esc(o.order_id)}">${esc(t('ro.cancelOrder'))}</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
  </div>`;

  el.querySelectorAll('[data-receive]').forEach((btn) => btn.addEventListener('click', () => {
    const o = boot.orders.find((x) => x.order_id === btn.dataset.receive);
    const dlg = openDialog(t('ro.receiveTitle'), `<form id="recv-form" novalidate>
        <p style="margin-top:0"><strong>${esc(productLabel(products[o.sku]))}</strong></p>
        <div class="form-grid">
          <div class="field"><label for="r-qty">${esc(t('ro.receivedQty'))}</label>
            <input id="r-qty" name="qty" type="number" min="1" step="1" inputmode="numeric" value="${esc(o.qty)}"></div>
          <div class="field"><label for="r-date">${esc(t('ro.receivedOn'))}</label>
            <input id="r-date" name="date" type="date" value="${esc(boot.today)}" max="${esc(boot.today)}"></div>
          <div class="field"><label for="r-note">${esc(t('col.note'))}</label><input id="r-note" name="note"></div>
        </div>
        <p class="muted small">${esc(t('ro.receiveHint'))}</p>
        <div id="recv-error"></div></form>`,
      `<button type="button" class="secondary" data-close>${esc(t('common.cancel'))}</button>
       <button type="submit" form="recv-form" id="recv-save">${esc(t('ro.addStock'))}</button>`);
    const form = dlg.querySelector('#recv-form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = { ...Object.fromEntries(new FormData(form).entries()), order_id: o.order_id };
      data.qty = Number(data.qty);
      withLoading(dlg.querySelector('#recv-save'), async () => {
        try {
          await write('receiveOrder', data);
          closeDialog();
          toast(t('ro.receivedDone', { qty: num(data.qty), name: productLabel(products[o.sku]) }));
          await reload();
        } catch (err) {
          dlg.querySelector('#recv-error').innerHTML = errorBox(err);
        }
      });
    });
  }));

  el.querySelectorAll('[data-cancel]').forEach((btn) => btn.addEventListener('click', async () => {
    const o = boot.orders.find((x) => x.order_id === btn.dataset.cancel);
    const ok = await confirmDialog(t('ro.cancelTitle'), `<p>${esc(t('ro.cancelBody', { qty: num(o.qty), name: productLabel(products[o.sku]) }))}</p>`, t('ro.cancelOrder'));
    if (!ok) return;
    await withLoading(btn, async () => {
      try {
        await write('cancelOrder', { order_id: o.order_id });
        toast(t('ro.cancelled'));
        await reload();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }));
}
