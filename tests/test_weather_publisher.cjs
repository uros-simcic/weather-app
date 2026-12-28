const assert = require('assert').strict;
const { test } = require('node:test');

const controller = { cron: '7,22,37,52 * * * *' };
const env = { PUBLISH_ENABLED: 'true', GITHUB_DISPATCH_TOKEN: 'synthetic-token' };
const worker = import('../ops/weather-publisher.mjs').then((module) => module.default);

test('disabled by default and has no HTTP trigger', async (t) => {
  const calls = t.mock.fn();
  t.mock.method(globalThis, 'fetch', calls);
  const publisher = await worker;
  await publisher.scheduled(controller, {});
  await publisher.scheduled(controller, { ...env, PUBLISH_ENABLED: 'false' });
  assert.equal(calls.mock.callCount(), 0);
  assert.equal(publisher.fetch, undefined);
});

test('rejects unexpected schedules and missing credentials before any request', async (t) => {
  const calls = t.mock.fn();
  t.mock.method(globalThis, 'fetch', calls);
  const publisher = await worker;
  await assert.rejects(publisher.scheduled({ cron: '* * * * *' }, env), /Unexpected/);
  await assert.rejects(publisher.scheduled(controller, { PUBLISH_ENABLED: 'true' }), /missing/);
  assert.equal(calls.mock.callCount(), 0);
});

test('dispatches only the fixed publisher on master, without following redirects', async (t) => {
  const calls = t.mock.fn(async () => ({ ok: true, status: 204 }));
  t.mock.method(globalThis, 'fetch', calls);
  await (await worker).scheduled(controller, env);
  assert.equal(calls.mock.callCount(), 1);
  const [url, options] = calls.mock.calls[0].arguments;
  assert.equal(url, 'https://api.github.com/repos/uros-simcic/weather-app/actions/workflows/now.yml/dispatches');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal(options.headers['X-GitHub-Api-Version'], '2026-03-10');
  assert.deepEqual(JSON.parse(options.body), { ref: 'master' });
  assert.ok(options.signal instanceof AbortSignal);
});

test('HTTP failures are reported without retries or response bodies', async (t) => {
  for (const status of [301, 401, 403, 429, 500]) {
    const calls = t.mock.fn(async () => ({ ok: false, status }));
    const stub = t.mock.method(globalThis, 'fetch', calls);
    await assert.rejects((await worker).scheduled(controller, env), {
      message: 'Weather publisher dispatch returned HTTP ' + status,
    });
    assert.equal(calls.mock.callCount(), 1);
    stub.mock.restore();
  }
});

test('transport errors are sanitized and never retried', async (t) => {
  const calls = t.mock.fn(async () => { throw new Error('synthetic-token'); });
  t.mock.method(globalThis, 'fetch', calls);
  await assert.rejects((await worker).scheduled(controller, env), {
    message: 'Weather publisher dispatch unavailable',
  });
  assert.equal(calls.mock.callCount(), 1);
});
