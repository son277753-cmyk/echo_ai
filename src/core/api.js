'use strict';
/**
 * Transport-independent API. The same code serves the HTTP server (Express +
 * SQLite) and the packaged desktop/Android apps (in-process + device storage).
 *
 *   const api = createApi({ store, crypto });
 *   const { status, body } = await api.handle({ method, path, query, body, token });
 *
 * `store` is a synchronous storage adapter (see sqlite-store.js / local-store.js).
 * `crypto` provides async hashPassword / verifyPassword / randomToken / sha256.
 */
const { classify, trainUserModel, CATEGORIES } = require('../intelligence/classifier');
const { search } = require('../intelligence/search');
const { recommend } = require('../intelligence/recommender');
const { isValidISODate, today: todayISO, extractDueDate } = require('../intelligence/dates');
const { computeAnalytics } = require('../analytics');

const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_DAYS = 30;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = (what) => new HttpError(404, `${what} not found`);

function str(v, field, { max = 200, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw bad(`${field} must be a string`);
  const s = v.trim();
  if (required && !s) throw bad(`${field} is required`);
  if (s.length > max) throw bad(`${field} must be at most ${max} characters`);
  return s;
}

function normTags(v) {
  if (v === undefined) return undefined;
  const list = Array.isArray(v) ? v : String(v).split(',');
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 12).join(',');
}

const rowToTask = (r) => r && { ...r, tags: r.tags ? r.tags.split(',') : [] };
const rowToNote = (r) => r && { ...r, pinned: !!r.pinned, tags: r.tags ? r.tags.split(',') : [] };

function readCategory(body, out) {
  if (body.category !== undefined && body.category !== null && body.category !== '') {
    if (!CATEGORIES.includes(body.category)) throw bad(`category must be one of ${CATEGORIES.join(', ')}`);
    out.category = body.category;
  }
}

function readTaskInput(body, { partial }) {
  const out = {
    title: str(body.title, 'title', { required: !partial, max: 200 }),
    description: str(body.description, 'description', { max: 5000 }),
    tags: normTags(body.tags),
  };
  if (body.priority !== undefined) {
    if (!PRIORITIES.includes(body.priority)) throw bad(`priority must be one of ${PRIORITIES.join(', ')}`);
    out.priority = body.priority;
  }
  readCategory(body, out);
  if (body.due_date !== undefined) {
    if (body.due_date === null || body.due_date === '') out.due_date = null;
    else if (!isValidISODate(body.due_date)) throw bad('due_date must be YYYY-MM-DD');
    else out.due_date = body.due_date;
  }
  if (body.estimate_minutes !== undefined) {
    if (body.estimate_minutes === null || body.estimate_minutes === '') out.estimate_minutes = null;
    else {
      const n = Number(body.estimate_minutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) throw bad('estimate_minutes must be an integer 1-1440');
      out.estimate_minutes = n;
    }
  }
  if (body.status !== undefined) {
    if (!['todo', 'done'].includes(body.status)) throw bad("status must be 'todo' or 'done'");
    out.status = body.status;
  }
  return out;
}

function readNoteInput(body, { partial }) {
  const out = {
    title: str(body.title, 'title', { required: !partial, max: 200 }),
    content: str(body.content, 'content', { max: 20000 }),
    tags: normTags(body.tags),
  };
  readCategory(body, out);
  if (body.pinned !== undefined) out.pinned = body.pinned ? 1 : 0;
  return out;
}

function createApi({ store, crypto, now = () => new Date() }) {
  const allTasks = (uid) => store.listTasks(uid).map(rowToTask);
  const allNotes = (uid) => store.listNotes(uid).map(rowToNote);
  const userModel = (uid) => trainUserModel([
    ...store.listTasks(uid).filter((t) => t.category_source === 'manual').map((t) => ({ text: `${t.title} ${t.description}`, category: t.category })),
    ...store.listNotes(uid).filter((n) => n.category_source === 'manual').map((n) => ({ text: `${n.title} ${n.content}`, category: n.category })),
  ]);
  const classifyFor = (uid, text) => classify(text, { userModel: userModel(uid), now: now() });

  async function createSession(userId) {
    const token = crypto.randomToken();
    const created = now();
    store.insertSession({
      token_hash: await crypto.sha256(token),
      user_id: userId,
      created_at: created.toISOString(),
      expires_at: new Date(created.getTime() + SESSION_DAYS * 86400000).toISOString(),
    });
    return token;
  }

  async function authenticate(token) {
    if (!token) throw new HttpError(401, 'Authentication required');
    const s = store.findSession(await crypto.sha256(token));
    if (!s || s.expires_at < now().toISOString()) throw new HttpError(401, 'Session expired or invalid');
    return s.user;
  }

  // ---- route handlers: (ctx) => [status, body] ----
  const routes = [];
  const route = (method, pattern, opts, fn) => {
    if (typeof opts === 'function') { fn = opts; opts = {}; }
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, fn, auth: opts.auth !== false });
  };

  // auth
  route('POST', '/auth/register', { auth: false }, async ({ body }) => {
    const email = str(body.email, 'email', { required: true, max: 254 }).toLowerCase();
    const name = str(body.name, 'name', { required: true, max: 80 });
    const { password } = body;
    if (!EMAIL_RE.test(email)) throw bad('A valid email is required');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw bad('Password must be 8-200 characters');
    }
    if (store.findUserByEmail(email)) throw new HttpError(409, 'An account with this email already exists');
    const id = store.insertUser({ email, name, password_hash: await crypto.hashPassword(password), created_at: now().toISOString() });
    return [201, { token: await createSession(id), user: { id, email, name } }];
  });

  route('POST', '/auth/login', { auth: false }, async ({ body }) => {
    const email = str(body.email, 'email', { required: true, max: 254 }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const user = store.findUserByEmail(email);
    if (!user || !(await crypto.verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'Incorrect email or password');
    }
    return [200, { token: await createSession(user.id), user: { id: user.id, email: user.email, name: user.name } }];
  });

  route('POST', '/auth/logout', async ({ token }) => {
    store.deleteSession(await crypto.sha256(token));
    return [204, null];
  });

  route('GET', '/auth/me', async ({ user }) => [200, { user }]);

  // tasks
  route('GET', '/tasks', ({ user, query }) => {
    let tasks = allTasks(user.id);
    if (query.status) tasks = tasks.filter((t) => t.status === query.status);
    if (query.category) tasks = tasks.filter((t) => t.category === query.category);
    if (query.priority) tasks = tasks.filter((t) => t.priority === query.priority);
    return [200, { tasks }];
  });

  route('POST', '/tasks', ({ user, body }) => {
    const input = readTaskInput(body, { partial: false });
    const ai = classifyFor(user.id, `${input.title} ${input.description || ''}`);
    const ts = now().toISOString();
    const status = input.status || 'todo';
    const id = store.insertTask({
      user_id: user.id,
      title: input.title,
      description: input.description || '',
      status,
      priority: input.priority || ai.suggestedPriority,
      category: input.category || ai.category,
      category_source: input.category ? 'manual' : 'auto',
      // Due dates are only inferred from the title, never from free-form details.
      due_date: input.due_date !== undefined ? input.due_date : extractDueDate(input.title, now()),
      estimate_minutes: input.estimate_minutes ?? null,
      tags: input.tags || '',
      created_at: ts,
      updated_at: ts,
      completed_at: status === 'done' ? ts : null,
    });
    return [201, { task: rowToTask(store.getTask(id, user.id)), classification: ai }];
  });

  route('GET', '/tasks/:id', ({ user, params }) => {
    const task = rowToTask(store.getTask(Number(params.id), user.id));
    if (!task) throw notFound('Task');
    return [200, { task }];
  });

  route('PATCH', '/tasks/:id', ({ user, params, body }) => {
    const id = Number(params.id);
    const existing = store.getTask(id, user.id);
    if (!existing) throw notFound('Task');
    const input = readTaskInput(body, { partial: true });
    const next = { ...existing };
    for (const [k, v] of Object.entries(input)) if (v !== undefined) next[k] = v;
    if (input.category !== undefined) next.category_source = 'manual';
    else if (existing.category_source === 'auto' && (input.title !== undefined || input.description !== undefined)) {
      next.category = classifyFor(user.id, `${next.title} ${next.description}`).category;
    }
    if (input.status !== undefined && input.status !== existing.status) {
      next.completed_at = input.status === 'done' ? now().toISOString() : null;
    }
    next.updated_at = now().toISOString();
    store.updateTask(id, user.id, next);
    return [200, { task: rowToTask(store.getTask(id, user.id)) }];
  });

  route('POST', '/tasks/:id/complete', ({ user, params, body }) => {
    const id = Number(params.id);
    const existing = store.getTask(id, user.id);
    if (!existing) throw notFound('Task');
    const status = body.done === false ? 'todo' : 'done';
    const ts = now().toISOString();
    store.updateTask(id, user.id, {
      ...existing,
      status,
      completed_at: status === 'done' ? existing.completed_at || ts : null,
      updated_at: ts,
    });
    return [200, { task: rowToTask(store.getTask(id, user.id)) }];
  });

  route('DELETE', '/tasks/:id', ({ user, params }) => {
    if (!store.deleteTask(Number(params.id), user.id)) throw notFound('Task');
    return [204, null];
  });

  // notes
  route('GET', '/notes', ({ user, query }) => {
    let notes = allNotes(user.id);
    if (query.category) notes = notes.filter((n) => n.category === query.category);
    return [200, { notes }];
  });

  route('POST', '/notes', ({ user, body }) => {
    const input = readNoteInput(body, { partial: false });
    const ai = classifyFor(user.id, `${input.title} ${input.content || ''}`);
    const ts = now().toISOString();
    const id = store.insertNote({
      user_id: user.id,
      title: input.title,
      content: input.content || '',
      category: input.category || ai.category,
      category_source: input.category ? 'manual' : 'auto',
      tags: input.tags || '',
      pinned: input.pinned || 0,
      created_at: ts,
      updated_at: ts,
    });
    return [201, { note: rowToNote(store.getNote(id, user.id)), classification: ai }];
  });

  route('PATCH', '/notes/:id', ({ user, params, body }) => {
    const id = Number(params.id);
    const existing = store.getNote(id, user.id);
    if (!existing) throw notFound('Note');
    const input = readNoteInput(body, { partial: true });
    const next = { ...existing };
    for (const [k, v] of Object.entries(input)) if (v !== undefined) next[k] = v;
    if (input.category !== undefined) next.category_source = 'manual';
    else if (existing.category_source === 'auto' && (input.title !== undefined || input.content !== undefined)) {
      next.category = classifyFor(user.id, `${next.title} ${next.content}`).category;
    }
    next.updated_at = now().toISOString();
    store.updateNote(id, user.id, next);
    return [200, { note: rowToNote(store.getNote(id, user.id)) }];
  });

  route('DELETE', '/notes/:id', ({ user, params }) => {
    if (!store.deleteNote(Number(params.id), user.id)) throw notFound('Note');
    return [204, null];
  });

  // search, classification, recommendations, statistics
  route('GET', '/search', ({ user, query }) => {
    const q = str(query.q, 'q', { required: true, max: 300 });
    const docs = [
      ...allTasks(user.id).map((t) => ({ ...t, type: 'task', tags: t.tags.join(' ') })),
      ...allNotes(user.id).map((n) => ({ ...n, type: 'note', tags: n.tags.join(' ') })),
    ];
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 50);
    return [200, search(docs, q, { now: now(), limit })];
  });

  route('POST', '/classify', ({ user, body }) => {
    const text = str(body.text, 'text', { required: true, max: 5000 });
    return [200, classifyFor(user.id, text)];
  });

  route('GET', '/recommendations', ({ user, query }) => {
    const minutes = query.minutes ? Math.min(Math.max(Number(query.minutes) || 0, 0), 1440) : null;
    return [200, recommend(allTasks(user.id), { now: now(), minutes, limit: 5 })];
  });

  route('GET', '/analytics', ({ user, query }) => {
    const days = Math.min(Math.max(Number(query.days) || 14, 7), 90);
    return [200, computeAnalytics(allTasks(user.id), allNotes(user.id), { now: now(), days })];
  });

  route('GET', '/dashboard', ({ user }) => {
    const tasks = allTasks(user.id);
    const notes = allNotes(user.id);
    const t = todayISO(now());
    const stats = computeAnalytics(tasks, notes, { now: now(), days: 14 });
    const open = tasks.filter((x) => x.status !== 'done');
    return [200, {
      user,
      today: t,
      totals: stats.totals,
      week: stats.timeline.slice(-7),
      insights: stats.insights,
      overdue: open.filter((x) => x.due_date && x.due_date < t).sort((a, b) => a.due_date.localeCompare(b.due_date)),
      dueToday: open.filter((x) => x.due_date === t),
      upcoming: open
        .filter((x) => x.due_date && x.due_date > t)
        .sort((a, b) => a.due_date.localeCompare(b.due_date))
        .slice(0, 5),
      recommendations: recommend(tasks, { now: now(), limit: 3 }),
      recentNotes: notes.slice(0, 4),
    }];
  });

  route('GET', '/meta', { auth: false }, () => [200, { categories: CATEGORIES, priorities: PRIORITIES }]);
  route('GET', '/health', { auth: false }, () => [200, { status: 'ok' }]);

  /** Dispatch one request. Never throws: errors become {status, body:{error}}. */
  async function handle({ method, path, query = {}, body, token }) {
    try {
      const m = String(method).toUpperCase();
      for (const r of routes) {
        if (r.method !== m) continue;
        const match = r.re.exec(path);
        if (!match) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])]));
        const user = r.auth ? await authenticate(token) : null;
        const [status, out] = await r.fn({ user, params, query, body: body && typeof body === 'object' ? body : {}, token });
        return { status, body: out };
      }
      return { status: 404, body: { error: 'Not found' } };
    } catch (err) {
      if (err instanceof HttpError) return { status: err.status, body: { error: err.message } };
      console.error(err);
      return { status: 500, body: { error: 'Internal error' } };
    }
  }

  return { handle };
}

module.exports = { createApi, PRIORITIES, CATEGORIES };
