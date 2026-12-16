'use strict';
const path = require('node:path');
const express = require('express');
const {
  hashPassword, verifyPassword, createSession, destroySession, requireAuth, rateLimit,
} = require('./auth');
const { classify, trainUserModel, CATEGORIES } = require('./intelligence/classifier');
const { search } = require('./intelligence/search');
const { recommend } = require('./intelligence/recommender');
const { isValidISODate, today: todayISO, extractDueDate } = require('./intelligence/dates');
const { computeAnalytics } = require('./analytics');

const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);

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

function rowToTask(r) {
  return r && { ...r, tags: r.tags ? r.tags.split(',') : [] };
}
function rowToNote(r) {
  return r && { ...r, pinned: !!r.pinned, tags: r.tags ? r.tags.split(',') : [] };
}

function createApp(db, { now = () => new Date() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  const auth = requireAuth(db);
  const limiter = rateLimit({ windowMs: 60000, max: 30 });

  // ---------- data access ----------
  const q = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)'),
    tasks: db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC, id DESC'),
    task: db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?'),
    notes: db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id DESC'),
    note: db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?'),
    manualExamples: db.prepare(`
      SELECT title || ' ' || description AS text, category FROM tasks WHERE user_id = ? AND category_source = 'manual'
      UNION ALL
      SELECT title || ' ' || content AS text, category FROM notes WHERE user_id = ? AND category_source = 'manual'`),
  };

  const allTasks = (uid) => q.tasks.all(uid).map(rowToTask);
  const allNotes = (uid) => q.notes.all(uid).map(rowToNote);
  const userModel = (uid) => trainUserModel(q.manualExamples.all(uid, uid));
  const classifyFor = (uid, text) => classify(text, { userModel: userModel(uid), now: now() });

  const wrap = (fn) => (req, res, next) => {
    try { fn(req, res, next); } catch (e) { next(e); }
  };

  // ---------- auth ----------
  app.post('/api/auth/register', limiter, wrap((req, res) => {
    const email = str(req.body.email, 'email', { required: true, max: 254 }).toLowerCase();
    const name = str(req.body.name, 'name', { required: true, max: 80 });
    const password = req.body.password;
    if (!EMAIL_RE.test(email)) throw bad('A valid email is required');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw bad('Password must be 8-200 characters');
    }
    if (q.userByEmail.get(email)) throw new HttpError(409, 'An account with this email already exists');
    const info = q.insertUser.run(email, name, hashPassword(password), now().toISOString());
    const id = Number(info.lastInsertRowid);
    const token = createSession(db, id);
    res.status(201).json({ token, user: { id, email, name } });
  }));

  app.post('/api/auth/login', limiter, wrap((req, res) => {
    const email = str(req.body.email, 'email', { required: true, max: 254 }).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = q.userByEmail.get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new HttpError(401, 'Incorrect email or password');
    }
    const token = createSession(db, user.id);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name } });
  }));

  app.post('/api/auth/logout', auth, (req, res) => {
    destroySession(db, req.token);
    res.status(204).end();
  });

  app.get('/api/auth/me', auth, (req, res) => res.json({ user: req.user }));

  // ---------- tasks ----------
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
    if (body.category !== undefined && body.category !== null && body.category !== '') {
      if (!CATEGORIES.includes(body.category)) throw bad(`category must be one of ${CATEGORIES.join(', ')}`);
      out.category = body.category;
    }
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

  app.get('/api/tasks', auth, wrap((req, res) => {
    let tasks = allTasks(req.user.id);
    const { status, category, priority } = req.query;
    if (status) tasks = tasks.filter((t) => t.status === status);
    if (category) tasks = tasks.filter((t) => t.category === category);
    if (priority) tasks = tasks.filter((t) => t.priority === priority);
    res.json({ tasks });
  }));

  app.post('/api/tasks', auth, wrap((req, res) => {
    const input = readTaskInput(req.body || {}, { partial: false });
    const text = `${input.title} ${input.description || ''}`;
    const ai = classifyFor(req.user.id, text);
    const ts = now().toISOString();
    const status = input.status || 'todo';
    const row = {
      title: input.title,
      description: input.description || '',
      status,
      priority: input.priority || ai.suggestedPriority,
      category: input.category || ai.category,
      category_source: input.category ? 'manual' : 'auto',
      due_date: input.due_date !== undefined ? input.due_date : extractDueDate(input.title, now()),
      estimate_minutes: input.estimate_minutes ?? null,
      tags: input.tags || '',
    };
    const info = db.prepare(`
      INSERT INTO tasks (user_id, title, description, status, priority, category, category_source, due_date,
        estimate_minutes, tags, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.user.id, row.title, row.description, row.status, row.priority, row.category, row.category_source,
      row.due_date, row.estimate_minutes, row.tags, ts, ts, status === 'done' ? ts : null,
    );
    const task = rowToTask(q.task.get(Number(info.lastInsertRowid), req.user.id));
    res.status(201).json({ task, classification: ai });
  }));

  app.get('/api/tasks/:id', auth, wrap((req, res) => {
    const task = rowToTask(q.task.get(Number(req.params.id), req.user.id));
    if (!task) throw new HttpError(404, 'Task not found');
    res.json({ task });
  }));

  app.patch('/api/tasks/:id', auth, wrap((req, res) => {
    const id = Number(req.params.id);
    const existing = q.task.get(id, req.user.id);
    if (!existing) throw new HttpError(404, 'Task not found');
    const input = readTaskInput(req.body || {}, { partial: true });
    const next = { ...existing };
    for (const [k, v] of Object.entries(input)) if (v !== undefined) next[k] = v;
    if (input.category !== undefined) next.category_source = 'manual';
    else if (existing.category_source === 'auto' && (input.title !== undefined || input.description !== undefined)) {
      next.category = classifyFor(req.user.id, `${next.title} ${next.description}`).category;
    }
    if (input.status !== undefined && input.status !== existing.status) {
      next.completed_at = input.status === 'done' ? now().toISOString() : null;
    }
    next.updated_at = now().toISOString();
    db.prepare(`
      UPDATE tasks SET title=?, description=?, status=?, priority=?, category=?, category_source=?, due_date=?,
        estimate_minutes=?, tags=?, updated_at=?, completed_at=? WHERE id=? AND user_id=?`).run(
      next.title, next.description, next.status, next.priority, next.category, next.category_source, next.due_date,
      next.estimate_minutes, next.tags, next.updated_at, next.completed_at, id, req.user.id,
    );
    res.json({ task: rowToTask(q.task.get(id, req.user.id)) });
  }));

  app.post('/api/tasks/:id/complete', auth, wrap((req, res) => {
    const id = Number(req.params.id);
    const existing = q.task.get(id, req.user.id);
    if (!existing) throw new HttpError(404, 'Task not found');
    const done = req.body && req.body.done === false ? 'todo' : 'done';
    const ts = now().toISOString();
    db.prepare('UPDATE tasks SET status=?, completed_at=?, updated_at=? WHERE id=? AND user_id=?')
      .run(done, done === 'done' ? existing.completed_at || ts : null, ts, id, req.user.id);
    res.json({ task: rowToTask(q.task.get(id, req.user.id)) });
  }));

  app.delete('/api/tasks/:id', auth, wrap((req, res) => {
    const info = db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
    if (!info.changes) throw new HttpError(404, 'Task not found');
    res.status(204).end();
  }));

  // ---------- notes ----------
  function readNoteInput(body, { partial }) {
    const out = {
      title: str(body.title, 'title', { required: !partial, max: 200 }),
      content: str(body.content, 'content', { max: 20000 }),
      tags: normTags(body.tags),
    };
    if (body.category !== undefined && body.category !== null && body.category !== '') {
      if (!CATEGORIES.includes(body.category)) throw bad(`category must be one of ${CATEGORIES.join(', ')}`);
      out.category = body.category;
    }
    if (body.pinned !== undefined) out.pinned = body.pinned ? 1 : 0;
    return out;
  }

  app.get('/api/notes', auth, wrap((req, res) => {
    let notes = allNotes(req.user.id);
    if (req.query.category) notes = notes.filter((n) => n.category === req.query.category);
    res.json({ notes });
  }));

  app.post('/api/notes', auth, wrap((req, res) => {
    const input = readNoteInput(req.body || {}, { partial: false });
    const ai = classifyFor(req.user.id, `${input.title} ${input.content || ''}`);
    const ts = now().toISOString();
    const info = db.prepare(`
      INSERT INTO notes (user_id, title, content, category, category_source, tags, pinned, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.user.id, input.title, input.content || '', input.category || ai.category,
      input.category ? 'manual' : 'auto', input.tags || '', input.pinned || 0, ts, ts,
    );
    res.status(201).json({ note: rowToNote(q.note.get(Number(info.lastInsertRowid), req.user.id)), classification: ai });
  }));

  app.patch('/api/notes/:id', auth, wrap((req, res) => {
    const id = Number(req.params.id);
    const existing = q.note.get(id, req.user.id);
    if (!existing) throw new HttpError(404, 'Note not found');
    const input = readNoteInput(req.body || {}, { partial: true });
    const next = { ...existing };
    for (const [k, v] of Object.entries(input)) if (v !== undefined) next[k] = v;
    if (input.category !== undefined) next.category_source = 'manual';
    else if (existing.category_source === 'auto' && (input.title !== undefined || input.content !== undefined)) {
      next.category = classifyFor(req.user.id, `${next.title} ${next.content}`).category;
    }
    next.updated_at = now().toISOString();
    db.prepare('UPDATE notes SET title=?, content=?, category=?, category_source=?, tags=?, pinned=?, updated_at=? WHERE id=? AND user_id=?')
      .run(next.title, next.content, next.category, next.category_source, next.tags, next.pinned, next.updated_at, id, req.user.id);
    res.json({ note: rowToNote(q.note.get(id, req.user.id)) });
  }));

  app.delete('/api/notes/:id', auth, wrap((req, res) => {
    const info = db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
    if (!info.changes) throw new HttpError(404, 'Note not found');
    res.status(204).end();
  }));

  // ---------- intelligence ----------
  app.get('/api/search', auth, wrap((req, res) => {
    const query = str(req.query.q, 'q', { required: true, max: 300 });
    const docs = [
      ...allTasks(req.user.id).map((t) => ({ ...t, type: 'task', tags: t.tags.join(' ') })),
      ...allNotes(req.user.id).map((n) => ({ ...n, type: 'note', tags: n.tags.join(' ') })),
    ];
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
    res.json(search(docs, query, { now: now(), limit }));
  }));

  app.post('/api/classify', auth, wrap((req, res) => {
    const text = str(req.body && req.body.text, 'text', { required: true, max: 5000 });
    res.json(classifyFor(req.user.id, text));
  }));

  app.get('/api/recommendations', auth, wrap((req, res) => {
    const minutes = req.query.minutes ? Math.min(Math.max(Number(req.query.minutes) || 0, 0), 1440) : null;
    res.json(recommend(allTasks(req.user.id), { now: now(), minutes, limit: 5 }));
  }));

  app.get('/api/analytics', auth, wrap((req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 14, 7), 90);
    res.json(computeAnalytics(allTasks(req.user.id), allNotes(req.user.id), { now: now(), days }));
  }));

  app.get('/api/dashboard', auth, wrap((req, res) => {
    const tasks = allTasks(req.user.id);
    const notes = allNotes(req.user.id);
    const t = todayISO(now());
    const stats = computeAnalytics(tasks, notes, { now: now(), days: 14 });
    const open = tasks.filter((x) => x.status !== 'done');
    const hour = now().getHours();
    res.json({
      user: req.user,
      greeting: hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening',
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
      recentlyCompleted: tasks
        .filter((x) => x.status === 'done')
        .sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)))
        .slice(0, 5),
    });
  }));

  app.get('/api/meta', (req, res) => res.json({ categories: CATEGORIES, priorities: PRIORITIES }));
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---------- static front-end ----------
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // ---------- errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp, extractDueDate };
