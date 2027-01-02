const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const tests = [];
function test(name, run) { tests.push({ name, run }); }

// Run the actual browser module's data/render orchestration without starting
// its timers or making network requests. Drawing is captured at renderTopRow.
const source = fs.readFileSync(path.join(__dirname, '../docs/app.js'), 'utf8')
  .replace(/^import .*;$/m, '').replace(/^init\(\);$/m, '');
function app(testHail = false) {
  const context = vm.createContext({ console: { error() {} } });
  vm.runInContext(source, context);
  if (!testHail) context.renderHailPill = () => {};
  vm.runInContext(`
    renderHeader = renderStaleBanner = renderWeekRow =
      renderLinks = renderPanels = () => {};
    paint = async () => {};
    renderTopRow = (forecast, now) => { globalThis.rendered = now; };
  `, context);
  return context;
}

test('station label uses the observation time in Ljubljana in both seasons', () => {
  const ctx = app();
  for (const observed_at of ['2026-11-12T13:00:00Z', '2026-07-12T12:00:00Z']) {
    assert.equal(ctx.currentConditionsLabel({ source: 'stations', observed_at }), 'zdaj · 14:00');
  }
  assert.equal(ctx.currentConditionsLabel({ source: 'stations' }), 'zdaj');
  assert.equal(ctx.currentConditionsLabel({ source: 'stations', observed_at: 'bad' }), 'zdaj');
});

test('stale station data renders a visibly labelled forecast fallback', async () => {
  const ctx = app();
  const now = Date.now();
  const forecast = { days: [{ blocks: [{ start: new Date(now - 60000).toISOString(),
    end: new Date(now + 60000).toISOString(), t: 14, icon: 'cloud' }] }] };
  ctx.fetchJson = async (name) => ({ value: name === 'forecast.json' ? forecast :
    { measured_at: new Date(now - 121 * 60000).toISOString(), t: 10, source: 'stations' } });
  await ctx.loadAndRender();
  assert.equal(ctx.rendered.t, 14);
  assert.equal(ctx.currentConditionsLabel(ctx.rendered), 'danes');
});

test('fresh model fallback is also labelled as forecast', async () => {
  const ctx = app();
  ctx.fetchJson = async (name) => ({ value: name === 'forecast.json' ? {} :
    { measured_at: new Date().toISOString(), t: 14, source: 'model_fallback' } });
  await ctx.loadAndRender();
  assert.equal(ctx.currentConditionsLabel(ctx.rendered), 'danes');
});

test('missing readings and no current forecast block do not invent current conditions', async () => {
  const ctx = app();
  ctx.fetchJson = async (name) => name === 'forecast.json' ? { value: { days: [] } } : { error: 'offline' };
  await ctx.loadAndRender();
  assert.equal(ctx.rendered, null);
});

test('unverifiable and future publication times use the forecast fallback', async () => {
  const clock = 1800000000000;
  for (const measured_at of [undefined, null, '', 'bad', 42, {},
    new Date(clock + 60000).toISOString()]) {
    const ctx = app();
    vm.runInContext('Date.now = () => 1800000000000', ctx);
    const forecast = { blocks: [{ start: new Date(clock - 60000).toISOString(),
      end: new Date(clock + 60000).toISOString(), t: 14, icon: 'cloud' }] };
    ctx.fetchJson = async (name) => ({ value: name === 'forecast.json' ? forecast :
      { measured_at, t: 10, source: 'stations' } });
    await ctx.loadAndRender();
    assert.equal(ctx.rendered.t, 14);
    assert.equal(ctx.currentConditionsLabel(ctx.rendered), 'danes');
  }
});

test('fresh readings and the exact 120-minute boundary remain usable', async () => {
  const clock = 1800000000000;
  for (const age of [0, 120]) {
    const ctx = app();
    vm.runInContext('Date.now = () => 1800000000000', ctx);
    ctx.fetchJson = async (name) => ({ value: name === 'forecast.json' ? {} :
      { measured_at: new Date(clock - age * 60000).toISOString(), t: 10, source: 'stations' } });
    await ctx.loadAndRender();
    assert.equal(ctx.rendered.t, 10);
    assert.equal(ctx.rendered.source, 'stations');
  }
});

test('an invalid publication time and no current forecast block render no current conditions', async () => {
  const ctx = app();
  ctx.fetchJson = async (name) => ({ value: name === 'forecast.json' ? { days: [] } :
    { measured_at: 'bad', t: 10, source: 'stations' } });
  await ctx.loadAndRender();
  assert.equal(ctx.rendered, null);
});

test('hail has its own freshness clock and never defaults to zero', async () => {
  const ctx = app(true);
  const pill = { classList: { remove() {}, add() {} } };
  ctx.document = { getElementById: () => pill };
  let expire;
  ctx.clearTimeout = () => { expire = null; };
  ctx.setTimeout = (fn) => { expire = fn; };
  const clock = 1800000000000;
  vm.runInContext('Date.now = () => 1800000000000', ctx);
  const reading = (status, age) => ({ status, observed_at: new Date(clock - age).toISOString() });
  const missing = 'Verjetnost toče: ni podatka';
  for (const [level, status] of ['none', 'low', 'medium', 'high'].entries()) {
    ctx.renderHailPill(reading(status, 3600000));
    assert.equal(pill.textContent, 'Verjetnost toče: ' + level + '/3');
    expire();
    assert.equal(pill.textContent, missing);
  }
  for (const hail of [null, {}, { status: 'none' }, reading('none', 3600001),
    reading('high', -1), reading('unknown', 0), reading('constructor', 0)]) {
    ctx.renderHailPill(hail);
    assert.equal(pill.textContent, missing);
  }
  const block = { start: new Date(clock - 1).toISOString(), end: new Date(clock + 1).toISOString() };
  for (const blocks of [[block], []]) {
    ctx.renderHailPill(reading('high', 0));
    ctx.fetchJson = async (name) => name === 'forecast.json' ? { value: { blocks } } : { error: 'offline' };
    await ctx.loadAndRender();
    assert.equal(pill.textContent, missing);
  }
});

(async () => {
  for (const { name, run } of tests) {
    await run();
    console.log('PASS ' + name);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
