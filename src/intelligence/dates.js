'use strict';
/** Date helpers. All dates are handled as local calendar days in YYYY-MM-DD form. */

function pad(n) {
  return String(n).padStart(2, '0');
}

function toISODate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function today(now = new Date()) {
  return toISODate(now);
}

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + n);
  return toISODate(date);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). Positive when `to` is later. */
function daysBetween(from, to) {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

function isValidISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

/** Local calendar day of an ISO timestamp (stored as UTC). */
function dayOf(timestamp) {
  return toISODate(new Date(timestamp));
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Detect a due-date hint in free text: "today", "tonight", "tomorrow", "next week",
 * "in 3 days", "by friday", "on monday". Returns YYYY-MM-DD or null.
 */
function extractDueDate(text, now = new Date()) {
  const t = String(text || '').toLowerCase();
  const base = today(now);
  if (/\b(today|tonight|this evening|eod|end of day)\b/.test(t)) return base;
  if (/\btomorrow\b/.test(t)) return addDays(base, 1);
  const inDays = t.match(/\bin (\d{1,2}) days?\b/);
  if (inDays) return addDays(base, Number(inDays[1]));
  if (/\bnext week\b/.test(t)) return addDays(base, 7);
  if (/\b(this weekend|weekend)\b/.test(t)) {
    const diff = (6 - now.getDay() + 7) % 7;
    return addDays(base, diff);
  }
  if (/\b(end of (the )?week|this week)\b/.test(t)) {
    const diff = (5 - now.getDay() + 7) % 7;
    return addDays(base, diff);
  }
  const wd = t.match(/\b(?:by|on|this|next|until|before)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[1]);
    let diff = (target - now.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    return addDays(base, diff);
  }
  return null;
}

module.exports = { today, addDays, daysBetween, isValidISODate, dayOf, toISODate, extractDueDate };
