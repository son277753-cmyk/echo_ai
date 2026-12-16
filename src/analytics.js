'use strict';
/** Statistics derived from a user's tasks and notes. */
const { today: todayISO, addDays, daysBetween, dayOf } = require('./intelligence/dates');

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function computeAnalytics(tasks, notes, { now = new Date(), days = 14 } = {}) {
  const today = todayISO(now);
  const done = tasks.filter((t) => t.status === 'done');
  const open = tasks.filter((t) => t.status !== 'done');
  const overdue = open.filter((t) => t.due_date && t.due_date < today);

  // Completed vs created per day over the window.
  const timeline = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    timeline.push({
      date: day,
      completed: done.filter((t) => t.completed_at && dayOf(t.completed_at) === day).length,
      created: tasks.filter((t) => dayOf(t.created_at) === day).length,
    });
  }

  const byCategory = {};
  for (const t of tasks) {
    const c = (byCategory[t.category] ||= { category: t.category, open: 0, done: 0, notes: 0 });
    t.status === 'done' ? c.done++ : c.open++;
  }
  for (const n of notes) (byCategory[n.category] ||= { category: n.category, open: 0, done: 0, notes: 0 }).notes++;

  const byPriority = ['urgent', 'high', 'medium', 'low'].map((p) => ({
    priority: p,
    open: open.filter((t) => t.priority === p).length,
    done: done.filter((t) => t.priority === p).length,
  }));

  const byWeekday = WEEKDAY_NAMES.map((d) => ({ day: d, completed: 0 }));
  for (const t of done) if (t.completed_at) byWeekday[new Date(t.completed_at).getDay()].completed++;

  // Average hours from creation to completion.
  const durations = done
    .filter((t) => t.completed_at)
    .map((t) => (Date.parse(t.completed_at) - Date.parse(t.created_at)) / 3600000)
    .filter((h) => h >= 0);
  const avgCompletionHours = durations.length
    ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10
    : null;

  // On-time rate for tasks that had a due date.
  const withDue = done.filter((t) => t.due_date && t.completed_at);
  const onTime = withDue.filter((t) => dayOf(t.completed_at) <= t.due_date).length;

  // Streak of consecutive days with at least one completion (today or ending yesterday).
  const doneDays = new Set(done.filter((t) => t.completed_at).map((t) => dayOf(t.completed_at)));
  let streak = 0;
  let cursor = doneDays.has(today) ? today : addDays(today, -1);
  while (doneDays.has(cursor)) { streak++; cursor = addDays(cursor, -1); }

  // Week-over-week, independent of the chart window.
  const ageOfCompletion = (t) => daysBetween(dayOf(t.completed_at), today);
  const completedWith = done.filter((t) => t.completed_at);
  const last7 = completedWith.filter((t) => ageOfCompletion(t) >= 0 && ageOfCompletion(t) < 7).length;
  const prev7 = completedWith.filter((t) => ageOfCompletion(t) >= 7 && ageOfCompletion(t) < 14).length;

  const busiest = [...byWeekday].sort((a, b) => b.completed - a.completed)[0];
  const insights = [];
  if (tasks.length) {
    if (last7 > prev7) insights.push(`You completed ${last7} tasks in the last 7 days, up from ${prev7} the week before.`);
    else if (last7 < prev7) insights.push(`You completed ${last7} tasks this week versus ${prev7} last week.`);
    if (busiest && busiest.completed > 0) insights.push(`${busiest.day} is your most productive day.`);
    if (overdue.length) insights.push(`${overdue.length} task${overdue.length > 1 ? 's are' : ' is'} overdue.`);
    const heavy = Object.values(byCategory).sort((a, b) => b.open - a.open)[0];
    if (heavy && heavy.open >= 3) insights.push(`Most of your open work is in ${heavy.category} (${heavy.open} tasks).`);
    if (withDue.length >= 3) insights.push(`${Math.round((onTime / withDue.length) * 100)}% of tasks with a deadline were finished on time.`);
    if (streak >= 2) insights.push(`You are on a ${streak}-day completion streak.`);
  }

  return {
    totals: {
      tasks: tasks.length,
      open: open.length,
      completed: done.length,
      overdue: overdue.length,
      dueToday: open.filter((t) => t.due_date === today).length,
      notes: notes.length,
      completionRate: tasks.length ? Math.round((done.length / tasks.length) * 100) : 0,
      onTimeRate: withDue.length ? Math.round((onTime / withDue.length) * 100) : null,
      avgCompletionHours,
      streak,
      completedLast7: last7,
      completedPrev7: prev7,
      openMinutes: open.reduce((a, t) => a + (t.estimate_minutes || 0), 0),
    },
    timeline,
    byCategory: Object.values(byCategory).sort((a, b) => b.open + b.done + b.notes - (a.open + a.done + a.notes)),
    byPriority,
    byWeekday,
    insights,
  };
}

module.exports = { computeAnalytics, daysBetween };
