'use strict';
/**
 * Recommendation engine: "what should I work on next?"
 *
 * Every open task receives a transparent, additive score built from
 * urgency (due date), importance (priority), effort (quick wins), staleness,
 * and balance (categories the user has been neglecting). The top tasks are
 * returned with human-readable reasons. With a time budget, a plan is packed
 * greedily into the available minutes.
 */
const { today: todayISO, daysBetween, dayOf } = require('./dates');

const PRIORITY_POINTS = { urgent: 40, high: 28, medium: 15, low: 5 };

function scoreTask(task, ctx) {
  const reasons = [];
  let score = PRIORITY_POINTS[task.priority] ?? 15;
  if (task.priority === 'urgent' || task.priority === 'high') reasons.push(`${task.priority} priority`);

  if (task.due_date) {
    const d = daysBetween(ctx.today, task.due_date);
    if (d < 0) {
      score += 45 + Math.min(-d * 2, 15);
      reasons.push(`overdue by ${-d} day${d === -1 ? '' : 's'}`);
    } else if (d === 0) { score += 40; reasons.push('due today'); }
    else if (d === 1) { score += 30; reasons.push('due tomorrow'); }
    else if (d <= 3) { score += 20; reasons.push(`due in ${d} days`); }
    else if (d <= 7) { score += 10; reasons.push('due this week'); }
  }

  const est = task.estimate_minutes;
  if (est && est <= 15) { score += 8; reasons.push(`quick win (~${est} min)`); }
  else if (est && est <= 30) { score += 4; reasons.push(`short task (~${est} min)`); }

  const age = daysBetween(dayOf(task.created_at), ctx.today);
  if (age >= 14) {
    score += Math.min(Math.floor(age / 7) * 2, 10);
    reasons.push(`waiting for ${age} days`);
  }

  if (task.category && ctx.neglected.has(task.category)) {
    score += 5;
    reasons.push(`nothing done in ${task.category} lately`);
  }

  if (!reasons.length) reasons.push('steady progress item');
  return { score, reasons };
}

/**
 * @param {Array} tasks all of the user's tasks
 * @param {object} [opts] { now, limit, minutes }
 */
function recommend(tasks, { now = new Date(), limit = 5, minutes = null } = {}) {
  const today = todayISO(now);
  const open = tasks.filter((t) => t.status !== 'done');

  // Categories with open work but no completion in the last 7 days.
  const recentDone = new Set(
    tasks
      .filter((t) => t.status === 'done' && t.completed_at && daysBetween(dayOf(t.completed_at), today) <= 7)
      .map((t) => t.category),
  );
  const neglected = new Set(open.map((t) => t.category).filter((c) => c && !recentDone.has(c)));
  if (neglected.size === new Set(open.map((t) => t.category)).size) neglected.clear(); // nothing to balance against

  const scored = open
    .map((t) => ({ task: t, ...scoreTask(t, { today, neglected }) }))
    .sort((a, b) => b.score - a.score || (a.task.due_date || '9').localeCompare(b.task.due_date || '9'));

  const recommendations = scored.slice(0, limit).map(({ task, score, reasons }) => ({
    id: task.id,
    title: task.title,
    category: task.category,
    priority: task.priority,
    due_date: task.due_date,
    estimate_minutes: task.estimate_minutes,
    score,
    reasons,
  }));

  let plan = null;
  if (minutes && minutes > 0) {
    const chosen = [];
    let used = 0;
    for (const s of scored) {
      const est = s.task.estimate_minutes || 30;
      if (used + est <= minutes) {
        chosen.push({ id: s.task.id, title: s.task.title, estimate_minutes: est, reasons: s.reasons });
        used += est;
      }
    }
    plan = { minutes, used, tasks: chosen };
  }

  const overdue = open.filter((t) => t.due_date && daysBetween(today, t.due_date) < 0).length;
  const dueToday = open.filter((t) => t.due_date === today).length;
  let focus;
  if (!open.length) focus = 'Everything is done. Add a task or enjoy the free time.';
  else if (overdue) focus = `Clear the ${overdue} overdue task${overdue > 1 ? 's' : ''} first; they are holding everything else back.`;
  else if (dueToday) focus = `${dueToday} task${dueToday > 1 ? 's are' : ' is'} due today. Start with "${recommendations[0].title}".`;
  else focus = `No deadlines today. A good moment for "${recommendations[0].title}".`;

  return { focus, recommendations, plan, open: open.length };
}

module.exports = { recommend, scoreTask };
