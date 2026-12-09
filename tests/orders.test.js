// Orders placed from the Reorder plan (backend/Orders.gs).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend, callApi } = require('../dev/fake-apps-script');

function setup(now = '2026-10-28T15:00:00Z') {
  const b = loadBackend({ now });
  b.loadSampleData();
  const api = (action, payload) => callApi(b, { key: 'dev-key', user: 'Siddart', action, payload });
  return { b, api };
}
const row = (api, sku) => api('getBootstrap').data.summary.find((s) => s.sku === sku);

test('placing an order: open, on order in the summary, one open order per product', () => {
  const { api } = setup();
  const before = row(api, 'LB-CORAL');
  assert.equal(before.status, 'REORDER NOW');
  const res = api('createOrder', { sku: 'LB-CORAL', qty: 180, kind: 'PRODUCTION', expected_on: '2026-11-07', reference: 'BATCH-77' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.order.status, 'OPEN');
  assert.equal(res.data.order.created_by, 'Siddart');
  assert.equal(res.data.order.est_cost, 180 * 2.1);

  const boot = api('getBootstrap').data;
  assert.equal(boot.orders.length, 1);
  const after = boot.summary.find((s) => s.sku === 'LB-CORAL');
  assert.deepEqual([after.on_order, after.order_expected], [180, '2026-11-07']);
  assert.equal(after.on_hand, before.on_hand, 'nothing arrives until it is received');

  assert.match(api('createOrder', { sku: 'LB-CORAL', qty: 60, kind: 'PRODUCTION', expected_on: '2026-11-07' }).error, /already on order/);
});

test('receiving adds the stock as a movement and closes the order', () => {
  const { api } = setup();
  const order = api('createOrder', { sku: 'LB-CORAL', qty: 180, kind: 'RESTOCK', expected_on: '2026-11-07' }).data.order;
  const before = row(api, 'LB-CORAL').on_hand;
  const res = api('receiveOrder', { order_id: order.order_id, qty: 175, date: '2026-10-28' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.order.status, 'RECEIVED');
  assert.equal(res.data.order.received_qty, 175);
  const after = row(api, 'LB-CORAL');
  assert.equal(after.on_hand, before + 175);
  assert.equal(after.on_order, 0);
  const m = api('listMovements', { sku: 'LB-CORAL', type: 'RESTOCK' }).data.movements[0];
  assert.match(m.note, new RegExp('Received order ' + order.order_id));
  assert.match(api('receiveOrder', { order_id: order.order_id, qty: 1 }).error, /already received/);
});

test('cancelling closes the order without changing stock', () => {
  const { api } = setup();
  const order = api('createOrder', { sku: 'OP-BLUE', qty: 150, kind: 'PRODUCTION', expected_on: '2026-11-18' }).data.order;
  const before = row(api, 'OP-BLUE').on_hand;
  assert.equal(api('cancelOrder', { order_id: order.order_id, note: 'changed plan' }).data.order.status, 'CANCELLED');
  const after = row(api, 'OP-BLUE');
  assert.deepEqual([after.on_hand, after.on_order], [before, 0]);
  assert.equal(api('getBootstrap').data.orders.length, 0);
});

test('checks on orders', () => {
  const { api } = setup();
  const bad = api('createOrder', { sku: 'LB-CORAL', qty: 0, kind: 'PRODUCTION', expected_on: 'soon' });
  assert.equal(bad.ok, false);
  assert.equal(bad.details.fields.length, 2);
  assert.match(api('createOrder', { sku: 'NOPE', qty: 1, expected_on: '2026-11-01' }).error, /not found/);
  const order = api('createOrder', { sku: 'LB-CORAL', qty: 60, kind: 'PRODUCTION', expected_on: '2026-11-07' }).data.order;
  assert.match(api('receiveOrder', { order_id: order.order_id, qty: 60, date: '2030-01-01' }).error, /today or earlier/);
});

test('a product on order is left out of alert emails unless it has run out', () => {
  const { b, api } = setup('2026-10-28T13:10:00Z');
  b.appendRows_('AlertRecipients', [{ recipient_id: 'R1', email: 'o@example.com', hour: 7, minute: 0, timezone: 'America/Costa_Rica',
    frequency: 'daily', weekday: 1, language: 'en', active: true, added_by: 't', created_at: '', updated_at: '', last_sent: '' }]);
  api('createOrder', { sku: 'LB-CORAL', qty: 180, kind: 'PRODUCTION', expected_on: '2026-11-07' });  // REORDER NOW
  api('createOrder', { sku: 'ST-M1V', qty: 80, kind: 'PRODUCTION', expected_on: '2026-11-18' });     // OUT
  b.alertCheckJob();
  const body = b.__sentEmails[0].body;
  assert.doesNotMatch(body, /LB-CORAL/);
  assert.match(body, /ST-M1V/, 'out of stock is still reported');
});

test('Record form "Order": several orders at once, stock only goes up when received', () => {
  const { api } = setup();
  const before = { coral: row(api, 'LB-CORAL').on_hand, blue: row(api, 'OP-BLUE').on_hand };
  const coral = api('getBootstrap').data.products.find((p) => p.sku === 'LB-CORAL');
  const res = api('createOrders', { date: '2026-10-27', reference: 'PO-9', note: 'from the form',
    lines: [{ sku: 'LB-CORAL', qty: 50 }, { sku: 'op-blue', qty: 20 }] });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.saved, 2);
  const [o1, o2] = res.data.orders;
  assert.deepEqual([o1.ordered_on, o1.reference, o1.status, o2.sku], ['2026-10-27', 'PO-9', 'OPEN', 'OP-BLUE']);
  assert.equal(o1.expected_on, require('../backend/forecast.js').addDays('2026-10-27', Number(coral.lead_time_days)), 'empty = lead time');
  assert.notEqual(o1.order_id, o2.order_id);

  const boot = api('getBootstrap').data;
  assert.equal(boot.orders.length, 2);
  assert.equal(boot.summary.find((s) => s.sku === 'LB-CORAL').on_hand, before.coral, 'placing an order adds nothing');
  assert.equal(boot.summary.find((s) => s.sku === 'OP-BLUE').on_order, 20);

  api('receiveOrder', { order_id: o2.order_id, qty: 20, date: '2026-10-28' });
  assert.equal(row(api, 'OP-BLUE').on_hand, before.blue + 20);
  assert.equal(row(api, 'LB-CORAL').on_hand, before.coral, 'the other order is still on its way');
});

test('Record form "Order": kind follows the supplier, all or nothing, one open order per product', () => {
  const { api } = setup();
  const boot = api('getBootstrap').data;
  const bought = boot.products.find((p) => p.active && p.supplier_id && p.supplier_id !== 'SUP-INHOUSE');
  const made = boot.products.find((p) => p.active && p.supplier_id === 'SUP-INHOUSE');
  const lines = [made, bought].filter(Boolean).map((p) => ({ sku: p.sku, qty: 5 }));
  const res = api('createOrders', { date: '2026-10-28', expected_on: '2026-11-15', lines });
  assert.equal(res.ok, true, res.error);
  res.data.orders.forEach((o) => {
    assert.equal(o.expected_on, '2026-11-15');
    assert.equal(o.kind, o.supplier_id === 'SUP-INHOUSE' ? 'PRODUCTION' : 'RESTOCK');
  });

  const bad = api('createOrders', { date: '2026-10-28', lines: [{ sku: 'LB-CORAL', qty: 5 }, { sku: 'LB-CORAL', qty: 0 }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Line 2/);
  assert.equal(api('getBootstrap').data.orders.length, res.data.saved, 'nothing saved when a line is wrong');
  assert.match(api('createOrders', { date: '2030-01-01', lines: [{ sku: 'LB-CORAL', qty: 5 }] }).error, /today or earlier/);
  assert.match(api('createOrders', { lines: [] }).error, /at least one/);
});
