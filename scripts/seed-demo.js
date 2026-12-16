'use strict';
/**
 * Seed a demo account with realistic tasks, notes and two weeks of history.
 *   npm run seed            -> demo@echo.local / demo-password
 * Re-running resets the demo account.
 */
const path = require('node:path');
const { openDatabase } = require('../src/db');
const crypto = require('node:crypto');
const { classify } = require('../src/intelligence/classifier');
const { today, addDays } = require('../src/intelligence/dates');

const DB_FILE = process.env.DB_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'echo.db');
const EMAIL = 'demo@echo.local';
const PASSWORD = 'demo-password';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

const db = openDatabase(DB_FILE);
db.prepare('DELETE FROM users WHERE email = ?').run(EMAIL);
const uid = Number(db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)')
  .run(EMAIL, 'Alex Morgan', hashPassword(PASSWORD), new Date(Date.now() - 30 * 86400000).toISOString()).lastInsertRowid);

const T = today();
const at = (dayOffset, hour = 10) => {
  const [y, m, d] = addDays(T, dayOffset).split('-').map(Number);
  return new Date(y, m - 1, d, hour, Math.floor(Math.random() * 60)).toISOString();
};

// [title, description, priority, dueOffset|null, estimate, createdOffset, completedOffset|null]
const TASKS = [
  ['Pay electricity bill', 'Online banking, reference on the last invoice', 'high', -1, 10, -6, null],
  ['Submit quarterly report to client', 'Include revenue charts and KPI summary', 'urgent', 0, 90, -5, null],
  ['Book dentist appointment', 'Six-month checkup and cleaning', 'medium', 2, 5, -9, null],
  ['Prepare slides for Monday team meeting', '', 'high', 4, 60, -2, null],
  ['Buy groceries for the weekend', 'Milk, eggs, spinach, coffee beans', 'medium', 1, 30, -1, null],
  ['Call mom about holiday plans', '', 'medium', null, 15, -3, null],
  ['Fix the leaking kitchen tap', 'Get a washer from the hardware store', 'low', null, 45, -20, null],
  ['Finish chapter 4 of the TypeScript course', 'Generics and utility types', 'medium', 6, 60, -4, null],
  ['Renew passport', 'Photos + form; needed before the March trip', 'high', 12, 40, -16, null],
  ['Research index funds for retirement savings', '', 'low', null, 60, -18, null],
  ['Go for a 5k run', '', 'medium', 0, 35, -1, null],
  ['Reply to recruiter email', '', 'low', null, 10, -2, null],
  // completed history
  ['Send invoice to Acme Corp', '', 'high', -10, 20, -13, -11],
  ['Weekly grocery run', '', 'medium', -12, 40, -13, -12],
  ['Yoga class', '', 'low', -11, 60, -12, -11],
  ['Code review for the payments feature', '', 'high', -9, 45, -10, -9],
  ['Read "Deep Work" chapter 2', '', 'low', null, 30, -12, -8],
  ['Pay rent', '', 'urgent', -7, 5, -9, -7],
  ['Gym session: legs', '', 'medium', -6, 60, -7, -6],
  ['Draft project roadmap', '', 'high', -5, 90, -8, -6],
  ['Clean the apartment', '', 'medium', -5, 90, -6, -5],
  ['Book flights for March trip', '', 'medium', -3, 30, -6, -4],
  ['Team retro notes', '', 'medium', -3, 20, -4, -3],
  ['Dinner with Sam for birthday', '', 'medium', -2, 120, -6, -2],
  ['Doctor follow-up call', '', 'high', -2, 15, -3, -2],
  ['Update budget spreadsheet', '', 'medium', -1, 30, -4, -1],
  ['Water the plants', '', 'low', null, 5, -2, -1],
  ['Fix login bug in the dashboard', '', 'urgent', 0, 60, -1, 0],
  ['Morning meditation', '', 'low', null, 10, 0, 0],
];

const NOTES = [
  ['Budget plan 2027', 'Save 20% of salary each month. Cancel unused streaming subscriptions. Emergency fund target: 6 months of expenses.', true],
  ['Running routine', '5k three times a week (Mon/Wed/Sat). Stretch afterwards. Goal: half marathon in spring.', false],
  ['Q1 project ideas', 'Automate the weekly report. Dashboard for customer churn. Brown-bag session on testing.', false],
  ['Japan trip itinerary', 'Tokyo 4 nights, Kyoto 3 nights. Get a JR pass. Book the ryokan early.', false],
  ['TypeScript learning notes', 'Generics let functions work over many types. Use `unknown` instead of `any`. Utility types: Partial, Pick, Omit.', false],
  ['Gift ideas', 'Sam: noise-cancelling headphones. Mom: cooking class voucher. Dad: a good book on history.', false],
];

const insTask = db.prepare(`INSERT INTO tasks (user_id, title, description, status, priority, category, category_source, due_date,
  estimate_minutes, tags, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, 'auto', ?, ?, '', ?, ?, ?)`);
for (const [title, desc, pr, due, est, created, completed] of TASKS) {
  const c = classify(`${title} ${desc}`).category;
  const createdAt = at(created, 9);
  const completedAt = completed === null ? null : at(completed, 11 + Math.floor(Math.random() * 7));
  insTask.run(uid, title, desc, completed === null ? 'todo' : 'done', pr, c, due === null ? null : addDays(T, due), est,
    createdAt, completedAt || createdAt, completedAt);
}
const insNote = db.prepare(`INSERT INTO notes (user_id, title, content, category, category_source, tags, pinned, created_at, updated_at)
  VALUES (?, ?, ?, ?, 'auto', '', ?, ?, ?)`);
NOTES.forEach(([title, content, pinned], i) => {
  const ts = at(-i * 2, 20);
  insNote.run(uid, title, content, classify(`${title} ${content}`).category, pinned ? 1 : 0, ts, ts);
});

db.close();
console.log(`Demo account ready: ${EMAIL} / ${PASSWORD}  (database: ${DB_FILE})`);
