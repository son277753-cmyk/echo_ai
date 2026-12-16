'use strict';
/**
 * Storage adapter for the packaged apps. Keeps the whole database as one JSON
 * document in a key-value store (window.localStorage in the Android WebView and
 * in Electron), written after every change. Same interface as sqlite-store.js.
 */

const EMPTY = () => ({ version: 1, seq: { users: 0, tasks: 0, notes: 0 }, users: [], sessions: [], tasks: [], notes: [] });

function createLocalStore(kv, key = 'echo.db') {
  let db;
  try {
    db = JSON.parse(kv.getItem(key)) || EMPTY();
  } catch {
    db = EMPTY();
  }
  const save = () => kv.setItem(key, JSON.stringify(db));
  const clone = (x) => (x ? { ...x } : null);
  const byNewest = (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id;

  function insert(table, row) {
    const id = ++db.seq[table];
    db[table].push({ ...row, id });
    save();
    return id;
  }
  function update(table, id, uid, row) {
    const i = db[table].findIndex((r) => r.id === id && r.user_id === uid);
    if (i >= 0) { db[table][i] = { ...row, id, user_id: uid }; save(); }
  }
  function remove(table, id, uid) {
    const before = db[table].length;
    db[table] = db[table].filter((r) => !(r.id === id && r.user_id === uid));
    if (db[table].length !== before) { save(); return true; }
    return false;
  }
  const find = (table, id, uid) => clone(db[table].find((r) => r.id === id && r.user_id === uid));

  return {
    findUserByEmail: (email) => clone(db.users.find((u) => u.email.toLowerCase() === email.toLowerCase())),
    insertUser: (u) => insert('users', u),
    insertSession(s) {
      const now = new Date().toISOString();
      db.sessions = db.sessions.filter((x) => x.expires_at > now); // drop expired ones
      db.sessions.push({ ...s });
      save();
    },
    findSession(hash) {
      const s = db.sessions.find((x) => x.token_hash === hash);
      const u = s && db.users.find((x) => x.id === s.user_id);
      return u ? { expires_at: s.expires_at, user: { id: u.id, email: u.email, name: u.name, created_at: u.created_at } } : null;
    },
    deleteSession(hash) {
      db.sessions = db.sessions.filter((x) => x.token_hash !== hash);
      save();
    },

    listTasks: (uid) => db.tasks.filter((t) => t.user_id === uid).map(clone).sort(byNewest),
    getTask: (id, uid) => find('tasks', id, uid),
    insertTask: (row) => insert('tasks', row),
    updateTask: (id, uid, row) => update('tasks', id, uid, row),
    deleteTask: (id, uid) => remove('tasks', id, uid),

    listNotes: (uid) => db.notes
      .filter((n) => n.user_id === uid)
      .map(clone)
      .sort((a, b) => (b.pinned - a.pinned) || b.updated_at.localeCompare(a.updated_at) || b.id - a.id),
    getNote: (id, uid) => find('notes', id, uid),
    insertNote: (row) => insert('notes', row),
    updateNote: (id, uid, row) => update('notes', id, uid, row),
    deleteNote: (id, uid) => remove('notes', id, uid),

  };
}

module.exports = { createLocalStore };
