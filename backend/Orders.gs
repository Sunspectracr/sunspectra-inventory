/**
 * Orders.gs
 * Orders placed from the Reorder plan: a production batch or a purchase from a supplier that has
 * been started but has not arrived yet. One row per order in the Orders tab (created on first use).
 *
 *   createOrder   status OPEN. The product leaves the reorder list and shows under "On order".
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

/**
 * payload: { sku, qty, kind, supplier_id, expected_on, reference, note }
 */
function createOrder_(payload, ctx) {
  var sku = String(payload.sku || '').toUpperCase();
  var product = readTable_('Products').filter(function (p) { return p.sku === sku; })[0];
  var errors = [];
  if (!product) throw userError_('Product ' + sku + ' was not found.');
  if (!product.active) errors.push(sku + ' is deactivated.');
  var qty = Number(payload.qty);
  if (!isPositiveInt_(qty)) errors.push('The quantity must be a whole number above 0.');
  var kind = ORDER_KINDS.indexOf(payload.kind) === -1 ? 'PRODUCTION' : payload.kind;
  if (!isISODate_(payload.expected_on)) errors.push('Choose the expected arrival date.');
  if (errors.length) throw userError_(errors.join(' '), { fields: errors });
  if (openOrders_().some(function (o) { return o.sku === sku; })) {
    throw userError_(displayName_(product) + ' is already on order. Mark that order as received or cancel it first.');
  }

  var now = nowISO_();
  var order = {
    order_id: newId_('O'), sku: sku, qty: qty, kind: kind, supplier_id: String(payload.supplier_id || product.supplier_id || ''),
    ordered_on: todayISO_(), expected_on: payload.expected_on, reference: String(payload.reference || '').trim(),
    note: String(payload.note || '').trim(), est_cost: Math.round(qty * (Number(product.unit_cost) || 0) * 100) / 100,
    status: 'OPEN', received_on: '', received_qty: null, created_by: ctx.user, created_at: now, updated_at: now, closed_by: ''
  };
  appendRows_('Orders', [order]);
  return { order: stripRow_(order) };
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
