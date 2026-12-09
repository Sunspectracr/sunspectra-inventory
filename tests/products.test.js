// Size, SPF, shade / skin type and description columns on products.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend, callApi } = require('../dev/fake-apps-script');

const plain = (v) => JSON.parse(JSON.stringify(v));

test('old names are split into their own columns once, the first time the app loads', () => {
  const b = loadBackend();
  b.loadSampleData();
  const api = (action, payload) => callApi(b, { key: 'dev-key', user: 'T', action, payload });
  const products = Object.fromEntries(api('getBootstrap').data.products.map((p) => [p.sku, p]));

  const pick = (sku) => { const p = products[sku]; return [p.name, p.size, p.size_unit, p.spf, p.variant, p.description]; };
  assert.deepEqual(pick('LB-CORAL'), ['Lip Balm Coral', 12, 'g', 30, '', '']);
  assert.deepEqual(pick('SS-SPF50-300'), ['SkinSaver Cream', 300, 'ml', 50, '', '']);
  assert.deepEqual(pick('ST-K1V'), ['Sport Mineral Stick', 80, 'g', null, 'K1V', '']);
  assert.deepEqual(pick('ST-CLEAR'), ['Sport Mineral Stick', 80, 'g', null, 'Transparent', '']);
  assert.deepEqual(pick('OP-GREEN'), ['Opticks Green', 100, 'ml', null, 'Combination-oily', '']);
  assert.deepEqual(pick('OPP-L1V'), ['Opticks Powder', null, '', null, 'L1V', 'Compact']);
  assert.deepEqual(pick('KIT-ALIA'), ['Kit Alia', null, '', null, '', 'Care & hydration']);
  assert.deepEqual(pick('KIT-DARKSPOT'), ['Dark Spot Control Kit', null, '', null, '', '']);

  // Done once: a later rename is left alone.
  api('upsertProduct', { is_new: false, product: { ...products['KIT-DARKSPOT'], name: 'Dark Spot Kit 2 g' } });
  b.clearCache_();
  assert.equal(api('getBootstrap').data.products.find((p) => p.sku === 'KIT-DARKSPOT').name, 'Dark Spot Kit 2 g');
  assert.equal(api('getBootstrap').data.settings.product_fields_split, 'TRUE');
});

test('display name used in emails and reports', () => {
  const b = loadBackend();
  assert.equal(b.displayName_({ name: 'Sport Mineral Stick', variant: 'K1V', size: 80, size_unit: 'g' }), 'Sport Mineral Stick K1V · 80 g');
  assert.equal(b.displayName_({ name: 'Lip Balm Coral', size: 12, size_unit: 'g', spf: 30 }), 'Lip Balm Coral · 12 g · SPF 30');
  assert.equal(b.displayName_({ name: 'Makeup Kit', size: null, spf: null, variant: '' }), 'Makeup Kit');
});

test('saving a product with size, SPF, shade and description, and the checks on them', () => {
  const b = loadBackend();
  b.setup();
  const api = (action, payload) => callApi(b, { key: 'dev-key', user: 'T', action, payload });
  const base = { sku: 'LB-NEW', name: 'Lip Balm New', category: 'Lip Balm', lead_time_days: 10, retail_price: 7 };
  const ok = api('upsertProduct', { is_new: true, product: { ...base, size: '12', size_unit: 'G', spf: '30', variant: ' Rose ', description: 'Limited' } });
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(plain(ok.data.product), { ...plain(ok.data.product), size: 12, size_unit: 'g', spf: 30, variant: 'Rose', description: 'Limited' });

  const bad = api('upsertProduct', { is_new: true, product: { ...base, sku: 'LB-BAD', size: '12', size_unit: 'oz', spf: '30.5' } });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /g or ml/);
  assert.match(bad.error, /SPF/);
});

test('imports find products by their full label, and by short name only when it is unique', () => {
  const b = loadBackend();
  b.loadSampleData();
  const api = (action, payload) => callApi(b, { key: 'dev-key', user: 'T', action, payload });
  api('getBootstrap'); // runs the one-time split
  const rows = [
    { date: '2026-10-01', product_name: 'Sport Mineral Stick K1V · 80 g', type: 'SALE', qty: '1' },
    { date: '2026-10-01', product_name: 'Lip Balm Coral', type: 'SALE', qty: '1' },
    { date: '2026-10-01', product_name: 'Sport Mineral Stick', type: 'SALE', qty: '1' }
  ];
  const res = api('importRows', { kind: 'movements', rows, dry_run: true }).data;
  assert.deepEqual(res.unknown_names, ['Sport Mineral Stick'], 'four sticks share that name, so it must be mapped');
  assert.equal(res.errors.length, 1);
});
