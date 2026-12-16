'use strict';
/** The packaged apps run the API in-process with device storage. Exercise that path. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApi } = require('../src/core/api');
const { createLocalStore } = require('../src/core/local-store');
const webCrypto = require('../src/core/crypto-web');

function memoryKv() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test('local mode: register, CRUD, search, and data survives a reload', async () => {
  const kv = memoryKv();
  let api = createApi({ store: createLocalStore(kv), crypto: webCrypto });

  const reg = await api.handle({ method: 'POST', path: '/auth/register', body: { name: 'Pat', email: 'pat@example.com', password: 'longenough' } });
  assert.equal(reg.status, 201);
  const token = reg.body.token;

  const created = await api.handle({ method: 'POST', path: '/tasks', token, body: { title: 'Pay the gas bill' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.task.category, 'Finance');
  const id = created.body.task.id;

  const done = await api.handle({ method: 'POST', path: `/tasks/${id}/complete`, token, body: {} });
  assert.equal(done.body.task.status, 'done');

  await api.handle({ method: 'POST', path: '/notes', token, body: { title: 'Gym plan', content: 'Squats and a 5k run' } });
  const found = await api.handle({ method: 'GET', path: '/search', token, query: { q: 'money' } });
  assert.deepEqual(found.body.results.map((r) => r.title), ['Pay the gas bill']);

  const unauth = await api.handle({ method: 'GET', path: '/tasks' });
  assert.equal(unauth.status, 401);

  // "Restart the app": a new store over the same storage.
  api = createApi({ store: createLocalStore(kv), crypto: webCrypto });
  const bad = await api.handle({ method: 'POST', path: '/auth/login', body: { email: 'pat@example.com', password: 'wrong-password' } });
  assert.equal(bad.status, 401);
  const login = await api.handle({ method: 'POST', path: '/auth/login', body: { email: 'PAT@example.com', password: 'longenough' } });
  assert.equal(login.status, 200);
  const tasks = await api.handle({ method: 'GET', path: '/tasks', token: login.body.token });
  assert.deepEqual(tasks.body.tasks.map((t) => [t.title, t.status]), [['Pay the gas bill', 'done']]);

  const del = await api.handle({ method: 'DELETE', path: `/tasks/${id}`, token: login.body.token });
  assert.equal(del.status, 204);
  const stats = await api.handle({ method: 'GET', path: '/analytics', token: login.body.token });
  assert.equal(stats.body.totals.tasks, 0);
  assert.equal(stats.body.totals.notes, 1);
});
