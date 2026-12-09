/**
 * Orders.gs
 * Orders placed from the Reorder plan: a production batch or a purchase from a supplier that has
 * been started but has not arrived yet. One row per order in the Orders tab (created on first use).
 *
 *   createOrder   status OPEN. The product leaves the reorder list and shows under "On order".
 *   createOrders  the same for several products at once (Record form, type "Order").
 * Stock never changes when an order is placed: only receiveOrder adds it.
 * PRODUCTION (made in-house) and RESTOCK (bought) are both shown as "Order" in the app; the kind
 * follows the supplier and only decides how the received stock is counted on the dashboard.
 *   receiveOrder  adds the stock (a PRODUCTION or RESTOCK movement) and closes the order (RECEIVED).
 *   cancelOrder   closes the order (CANCELLED); the product goes back on the reorder list if needed.
 * Orders are never deleted, so there is always a record of what was ordered and when.
 */

var ORDER_KINDS = ['PRODUCTION', 'RESTOCK'];

/** Open orders, oldest expected first. */
function openOrders_() {
  return readTable_('Orders').filter(function (o) { return o.status === 'OPEN'; })
    .sort(function (a, b) { return a.expected_on < b.expected_on ? -1 : a.expected_on > b.expected_on ? 1 : 0; });
}

/** {sku: {qty, expected_on}} for the open orders (expected_on = the earliest). */
function onOrderBySku_(orders) {
  var map = {};
  orders.forEach(function (o) {
    var m = map[o.sku] || (map[o.sku] = { qty: 0, expected_on: o.expected_on });
    m.qty += Number(o.qty) || 0;
    if (o.expected_on < m.expected_on) m.expected_on = o.expected_on;
  });
  return map;
}

/** In-house products are made (PRODUCTION); everything else is bought from a supplier (RESTOCK). */
function orderKindFor_(product, supplierId) {
  return (supplierId || product.supplier_id || 'SUP-INHOUSE') === 'SUP-INHOUSE' ? 'PRODUCTION' : 'RESTOCK';
}

/**
 * Checks one order line and returns the new order row, or pushes messages into `errors`.
 * line: { sku, qty, kind?, supplier_id?, ordered_on?, expected_on?, reference, note }
 * When expected_on is empty, it is the order date + the product's lead time.
 */
function buildOrder_(line, ctx, products, openSkus, errors, prefix, index) {
  var sku = String(line.sku || '').toUpperCase();
  var product = products.filter(function (p) { return p.sku === sku; })[0];
  if (!product) { errors.push(prefix + 'Product ' + sku + ' was not found.'); return null; }
  var name = displayName_(product);
  var before = errors.length;
  if (!product.active) errors.push(prefix + sku + ' is deactivated.');
  var qty = Number(line.qty);
  if (!isPositiveInt_(qty)) errors.push(prefix + 'The quantity must be a whole number above 0.');
  var orderedOn = line.ordered_on || todayISO_();
  // Up to one day ahead is accepted: the phone's date can be ahead of the Sheet's time zone near midnight.
  if (!isISODate_(orderedOn) || orderedOn > addDays(todayISO_(), 1)) errors.push(prefix + 'The order date must be today or earlier.');
  var expected = line.expected_on || (isISODate_(orderedOn) ? addDays(orderedOn, Number(product.lead_time_days) || 7) : '');
  if (!isISODate_(expected)) errors.push(prefix + 'Choose the expected arrival date.');
  if (openSkus[sku]) errors.push(prefix + name + ' is already on order. Mark that order as received or cancel it first.');
  if (errors.length > before) return null;
  openSkus[sku] = true;

  var supplierId = String(line.supplier_id || product.supplier_id || '');
  var now = nowISO_();
  return {
    order_id: newId_('O', index), sku: sku, qty: qty,
    kind: ORDER_KINDS.indexOf(line.kind) === -1 ? orderKindFor_(product, supplierId) : line.kind,
    supplier_id: supplierId, ordered_on: orderedOn, expected_on: expected,
    reference: String(line.reference || '').trim(), note: String(line.note || '').trim(),
    est_cost: Math.round(qty * (Number(product.unit_cost) || 0) * 100) / 100,
    status: 'OPEN', received_on: '', received_qty: null, created_by: ctx.user, created_at: now, updated_at: now, closed_by: ''
  };
}

function openSkuSet_() {
  var set = {};
  openOrders_().forEach(function (o) { set[o.sku] = true; });
  return set;
}

/**
 * One order from the Reorder plan popup.
 * payload: { sku, qty, kind?, supplier_id, expected_on, reference, note } (kind defaults from the supplier)
 */
function createOrder_(payload, ctx) {
  var errors = [];
  var sku = String(payload.sku || '').toUpperCase();
  var products = readTable_('Products');
  if (!products.some(function (p) { return p.sku === sku; })) throw userError_('Product ' + sku + ' was not found.');
  var order = buildOrder_(payload, ctx, products, openSkuSet_(), errors, '', 0);
  if (errors.length) throw userError_(errors.join(' '), { fields: errors });
  appendRows_('Orders', [order]);
  return { order: stripRow_(order) };
}

/**
 * Several orders at once from the Record form ("Order" type). Nothing changes in stock until each
 * order is marked as received. All or nothing: if one line is wrong, no order is saved.
 * payload: { date, expected_on?, reference, note, lines: [{ sku, qty }] }
 */
function createOrders_(payload, ctx) {
  var lines = (payload.lines || []).filter(function (l) { return l && (l.sku || l.qty); });
  if (!lines.length) throw userError_('Add at least one product.');
  var products = readTable_('Products');
  var openSkus = openSkuSet_();
  var errors = [];
  var orders = [];
  lines.forEach(function (l, i) {
    var order = buildOrder_({
      sku: l.sku, qty: l.qty, supplier_id: l.supplier_id, ordered_on: payload.date || todayISO_(),
      expected_on: payload.expected_on || '', reference: payload.reference, note: payload.note
    }, ctx, products, openSkus, errors, 'Line ' + (i + 1) + ': ', i);
    if (order) orders.push(order);
  });
  if (errors.length) throw userError_(errors.join(' '), { lines: errors });
  appendRows_('Orders', orders);
  return { saved: orders.length, orders: orders.map(stripRow_) };
}

/** payload: { order_id, qty, date, note } - adds the stock that arrived and closes the order. */
function receiveOrder_(payload, ctx) {
  var order = findOpenOrder_(payload.order_id);
  var qty = Number(payload.qty);
  var date = payload.date || todayISO_();
  var errors = [];
  if (!isPositiveInt_(qty)) errors.push('The quantity received must be a whole number above 0.');
  if (!isISODate_(date) || date > todayISO_()) errors.push('Choose the day it arrived (today or earlier).');
  if (errors.length) throw userError_(errors.join(' '), { fields: errors });

  var now = nowISO_();
  appendRows_('Movements', [{
    movement_id: newId_('M'), date: date, sku: order.sku, type: order.kind, qty: qty, channel: 'INTERNAL',
    customer: '', reference: order.reference || order.order_id,
    note: 'Received order ' + order.order_id + (payload.note ? ': ' + String(payload.note).trim() : ''),
    entered_by: ctx.user, created_at: now, reverses_id: ''
  }]);
  order.status = 'RECEIVED';
  order.received_on = date;
  order.received_qty = qty;
  order.closed_by = ctx.user;
  order.updated_at = now;
  updateRow_('Orders', order);
  return { order: stripRow_(order) };
}

/** payload: { order_id, note } */
function cancelOrder_(payload, ctx) {
  var order = findOpenOrder_(payload.order_id);
  order.status = 'CANCELLED';
  order.closed_by = ctx.user;
  order.updated_at = nowISO_();
  if (payload.note) order.note = (order.note ? order.note + ' | ' : '') + 'Cancelled: ' + String(payload.note).trim();
  updateRow_('Orders', order);
  return { order: stripRow_(order) };
}

function findOpenOrder_(orderId) {
  var order = readTable_('Orders').filter(function (o) { return o.order_id === orderId; })[0];
  if (!order) throw userError_('That order was not found. Reload the page.');
  if (order.status !== 'OPEN') throw userError_('That order is already ' + order.status.toLowerCase() + '.');
  return order;
}
