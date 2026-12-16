'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { addDays, today } = require('../src/intelligence/dates');

let server, base, db, dir;
const T = today();

async function call(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function register(email = `u${Math.random().toString(36).slice(2)}@example.com`) {
  const r = await call('POST', '/api/auth/register', { body: { email, name: 'Test User', password: 'correct horse' } });
  assert.equal(r.status, 201);
  return r.body.token;
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-test-'));
  db = openDatabase(path.join(dir, 'test.db'));
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('registration and login', async () => {
  const email = 'alice@example.com';
  const reg = await call('POST', '/api/auth/register', { body: { email, name: 'Alice', password: 'supersecret' } });
  assert.equal(reg.status, 201);
  assert.ok(reg.body.token);

  const dup = await call('POST', '/api/auth/register', { body: { email: 'ALICE@example.com', name: 'A', password: 'supersecret' } });
  assert.equal(dup.status, 409);

  const short = await call('POST', '/api/auth/register', { body: { email: 'b@example.com', name: 'B', password: 'short' } });
  assert.equal(short.status, 400);

  const wrong = await call('POST', '/api/auth/login', { body: { email, password: 'nope-nope' } });
  assert.equal(wrong.status, 401);

  const ok = await call('POST', '/api/auth/login', { body: { email, password: 'supersecret' } });
  assert.equal(ok.status, 200);
  const me = await call('GET', '/api/auth/me', { token: ok.body.token });
  assert.equal(me.body.user.name, 'Alice');

  await call('POST', '/api/auth/logout', { token: ok.body.token });
  const after = await call('GET', '/api/auth/me', { token: ok.body.token });
  assert.equal(after.status, 401);
});

test('endpoints require authentication', async () => {
  for (const url of ['/api/tasks', '/api/notes', '/api/search?q=x', '/api/analytics', '/api/dashboard', '/api/recommendations']) {
    const r = await call('GET', url);
    assert.equal(r.status, 401, url);
  }
});

test('task CRUD with automatic classification', async () => {
  const token = await register();
  const created = await call('POST', '/api/tasks', { token, body: { title: 'Pay the electricity bill tomorrow' } });
  assert.equal(created.status, 201);
  const task = created.body.task;
  assert.equal(task.category, 'Finance');
  assert.equal(task.category_source, 'auto');
  assert.equal(task.due_date, addDays(T, 1), 'due date inferred from "tomorrow"');
  assert.equal(task.priority, 'high');

  const edited = await call('PATCH', `/api/tasks/${task.id}`, { token, body: { title: 'Pay the electricity bill', priority: 'low', estimate_minutes: 10 } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.task.priority, 'low');
  assert.equal(edited.body.task.estimate_minutes, 10);

  const done = await call('POST', `/api/tasks/${task.id}/complete`, { token });
  assert.equal(done.body.task.status, 'done');
  assert.ok(done.body.task.completed_at);

  const reopened = await call('PATCH', `/api/tasks/${task.id}`, { token, body: { status: 'todo' } });
  assert.equal(reopened.body.task.completed_at, null);

  const manual = await call('PATCH', `/api/tasks/${task.id}`, { token, body: { category: 'Home' } });
  assert.equal(manual.body.task.category_source, 'manual');

  const bad = await call('PATCH', `/api/tasks/${task.id}`, { token, body: { due_date: '2026-02-30' } });
  assert.equal(bad.status, 400);

  const del = await call('DELETE', `/api/tasks/${task.id}`, { token });
  assert.equal(del.status, 204);
  const gone = await call('GET', `/api/tasks/${task.id}`, { token });
  assert.equal(gone.status, 404);
});

test('users cannot see each other\'s data', async () => {
  const a = await register();
  const b = await register();
  const t = await call('POST', '/api/tasks', { token: a, body: { title: 'Secret plan' } });
  assert.equal((await call('GET', `/api/tasks/${t.body.task.id}`, { token: b })).status, 404);
  assert.equal((await call('DELETE', `/api/tasks/${t.body.task.id}`, { token: b })).status, 404);
  assert.equal((await call('GET', '/api/tasks', { token: b })).body.tasks.length, 0);
});

test('notes are auto-categorised and editable', async () => {
  const token = await register();
  const n = await call('POST', '/api/notes', { token, body: { title: 'Workout routine', content: 'Gym on Monday, run 5k on Wednesday, yoga on Friday' } });
  assert.equal(n.status, 201);
  assert.equal(n.body.note.category, 'Health');
  const e = await call('PATCH', `/api/notes/${n.body.note.id}`, { token, body: { pinned: true } });
  assert.equal(e.body.note.pinned, true);
  assert.equal((await call('DELETE', `/api/notes/${n.body.note.id}`, { token })).status, 204);
});

test('smart search understands meaning, typos and intent', async () => {
  const token = await register();
  const mk = (body) => call('POST', '/api/tasks', { token, body });
  await mk({ title: 'Pay electricity bill', due_date: addDays(T, -2), priority: 'high' });
  await mk({ title: 'Book dentist appointment', due_date: T });
  await mk({ title: 'Prepare slides for the team meeting', due_date: addDays(T, 3), priority: 'urgent' });
  await mk({ title: 'Buy groceries for dinner' });
  await call('POST', '/api/notes', { token, body: { title: 'Budget for 2027', content: 'Save 20% of salary and cancel unused subscriptions' } });

  const titles = async (q) => (await call('GET', `/api/search?q=${encodeURIComponent(q)}`, { token })).body.results.map((r) => r.title);

  // Semantic: no shared words with "money".
  const money = await titles('money stuff');
  assert.ok(money.includes('Pay electricity bill'));
  assert.ok(money.includes('Budget for 2027'));
  assert.ok(!money.includes('Buy groceries for dinner') || money.indexOf('Buy groceries for dinner') > 1);

  // Concept: doctor -> dentist.
  assert.equal((await titles('doctor'))[0], 'Book dentist appointment');

  // Typo tolerance.
  assert.equal((await titles('meetng'))[0], 'Prepare slides for the team meeting');

  // Intent filters.
  assert.deepEqual(await titles('overdue'), ['Pay electricity bill']);
  assert.deepEqual(await titles('what is due today'), ['Book dentist appointment']);
  const urgentWork = await call('GET', `/api/search?q=${encodeURIComponent('urgent work this week')}`, { token });
  assert.deepEqual(urgentWork.body.results.map((r) => r.title), ['Prepare slides for the team meeting']);
  assert.ok(urgentWork.body.understood.includes('high priority'));
  assert.ok((await titles('notes about finances')).every((t) => t === 'Budget for 2027'));
});

test('recommendations rank overdue and urgent work first, and plan time', async () => {
  const token = await register();
  await call('POST', '/api/tasks', { token, body: { title: 'Someday learn guitar', priority: 'low' } });
  await call('POST', '/api/tasks', { token, body: { title: 'File tax return', due_date: addDays(T, -1), priority: 'high', estimate_minutes: 60 } });
  await call('POST', '/api/tasks', { token, body: { title: 'Reply to landlord', priority: 'medium', estimate_minutes: 10 } });
  const r = await call('GET', '/api/recommendations?minutes=30', { token });
  assert.equal(r.status, 200);
  assert.equal(r.body.recommendations[0].title, 'File tax return');
  assert.ok(r.body.recommendations[0].reasons.some((x) => x.startsWith('overdue')));
  assert.match(r.body.focus, /overdue/);
  assert.ok(r.body.plan.used <= 30);
  assert.ok(r.body.plan.tasks.some((t) => t.title === 'Reply to landlord'));
});

test('classifier learns from manual corrections', async () => {
  const token = await register();
  // "Rollout" is not in the built-in lexicon; teach Echo that it is work.
  for (const title of ['Rollout phase one', 'Rollout checklist', 'Rollout retro']) {
    await call('POST', '/api/tasks', { token, body: { title, category: 'Work' } });
  }
  const c = await call('POST', '/api/classify', { token, body: { text: 'Rollout dry run' } });
  assert.equal(c.body.category, 'Work');
  assert.equal(c.body.method, 'lexicon+personal');
});

test('analytics and dashboard report statistics', async () => {
  const token = await register();
  const a = await call('POST', '/api/tasks', { token, body: { title: 'Write report', category: 'Work' } });
  await call('POST', '/api/tasks', { token, body: { title: 'Go for a run', category: 'Health', due_date: addDays(T, -3) } });
  await call('POST', `/api/tasks/${a.body.task.id}/complete`, { token });

  const an = await call('GET', '/api/analytics', { token });
  assert.equal(an.body.totals.tasks, 2);
  assert.equal(an.body.totals.completed, 1);
  assert.equal(an.body.totals.overdue, 1);
  assert.equal(an.body.totals.completionRate, 50);
  assert.equal(an.body.timeline.length, 14);
  assert.equal(an.body.timeline.at(-1).completed, 1);
  assert.equal(an.body.totals.streak, 1);

  const d = await call('GET', '/api/dashboard', { token });
  assert.equal(d.status, 200);
  assert.equal(d.body.overdue.length, 1);
  assert.equal(d.body.recommendations.recommendations[0].title, 'Go for a run');
});

test('data persists across application restarts', async () => {
  const file = path.join(dir, 'persist.db');
  let db1 = openDatabase(file);
  let s1 = createApp(db1).listen(0);
  await new Promise((r) => s1.once('listening', r));
  const url1 = `http://127.0.0.1:${s1.address().port}`;
  const reg = await (await fetch(`${url1}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'p@example.com', name: 'P', password: 'persistent' }),
  })).json();
  await fetch(`${url1}/api/tasks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` },
    body: JSON.stringify({ title: 'Survive the restart' }),
  });
  await new Promise((r) => s1.close(r));
  db1.close();

  const db2 = openDatabase(file);
  const s2 = createApp(db2).listen(0);
  await new Promise((r) => s2.once('listening', r));
  const url2 = `http://127.0.0.1:${s2.address().port}`;
  const login = await (await fetch(`${url2}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'p@example.com', password: 'persistent' }),
  })).json();
  const { tasks } = await (await fetch(`${url2}/api/tasks`, { headers: { Authorization: `Bearer ${login.token}` } })).json();
  assert.deepEqual(tasks.map((t) => t.title), ['Survive the restart']);
  await new Promise((r) => s2.close(r));
  db2.close();
});
