'use strict';
/** Storage adapter backed by node:sqlite (used by the HTTP server). */

const TASK_COLS = ['user_id', 'title', 'description', 'status', 'priority', 'category', 'category_source', 'due_date',
  'estimate_minutes', 'tags', 'created_at', 'updated_at', 'completed_at'];
const NOTE_COLS = ['user_id', 'title', 'content', 'category', 'category_source', 'tags', 'pinned', 'created_at', 'updated_at'];

function createSqliteStore(db) {
  const insert = (table, cols) => db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
  const update = (table, cols) => db.prepare(`UPDATE ${table} SET ${cols.slice(1).map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND user_id = ?`);
  const s = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    session: db.prepare(`SELECT s.expires_at, u.id, u.email, u.name, u.created_at
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    tasks: db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC, id DESC'),
    task: db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?'),
    insertTask: insert('tasks', TASK_COLS),
    updateTask: update('tasks', TASK_COLS),
    deleteTask: db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?'),
    notes: db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id DESC'),
    note: db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?'),
    insertNote: insert('notes', NOTE_COLS),
    updateNote: update('notes', NOTE_COLS),
    deleteNote: db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?'),
  };
  const vals = (row, cols) => cols.map((c) => row[c] ?? null);

  return {
    findUserByEmail: (email) => s.userByEmail.get(email) || null,
    insertUser: (u) => Number(s.insertUser.run(u.email, u.name, u.password_hash, u.created_at).lastInsertRowid),
    insertSession: (x) => s.insertSession.run(x.token_hash, x.user_id, x.created_at, x.expires_at),
    findSession(hash) {
      const r = s.session.get(hash);
      return r ? { expires_at: r.expires_at, user: { id: r.id, email: r.email, name: r.name, created_at: r.created_at } } : null;
    },
    deleteSession: (hash) => s.deleteSession.run(hash),

    listTasks: (uid) => s.tasks.all(uid),
    getTask: (id, uid) => s.task.get(id, uid) || null,
    insertTask: (row) => Number(s.insertTask.run(...vals(row, TASK_COLS)).lastInsertRowid),
    updateTask: (id, uid, row) => s.updateTask.run(...vals(row, TASK_COLS.slice(1)), id, uid),
    deleteTask: (id, uid) => s.deleteTask.run(id, uid).changes > 0,

    listNotes: (uid) => s.notes.all(uid),
    getNote: (id, uid) => s.note.get(id, uid) || null,
    insertNote: (row) => Number(s.insertNote.run(...vals(row, NOTE_COLS)).lastInsertRowid),
    updateNote: (id, uid, row) => s.updateNote.run(...vals(row, NOTE_COLS.slice(1)), id, uid),
    deleteNote: (id, uid) => s.deleteNote.run(id, uid).changes > 0,
  };
}

module.exports = { createSqliteStore };
