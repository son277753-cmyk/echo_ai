'use strict';
/**
 * Automated classification.
 *
 * Two signals are blended:
 *  1. A prior from the concept lexicon (works from the very first item).
 *  2. A per-user multinomial Naive Bayes model trained on the items the user
 *     categorised by hand, so the classifier adapts to personal vocabulary
 *     ("Q3 rollout" -> Work for one person, "Garden club" -> Social for another).
 *
 * It also suggests a priority and a due date from the wording.
 */
const { stems, stem, tokenize, conceptsFor } = require('./text');
const { extractDueDate, today, daysBetween } = require('./dates');

const CATEGORIES = ['Work', 'Finance', 'Health', 'Learning', 'Home', 'Shopping', 'Social', 'Travel', 'Ideas', 'General'];
const CONCEPT_TO_CATEGORY = {
  work: 'Work', finance: 'Finance', health: 'Health', learning: 'Learning', home: 'Home',
  shopping: 'Shopping', social: 'Social', travel: 'Travel', ideas: 'Ideas',
};

function lexiconScores(tokens) {
  const scores = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  for (const tok of tokens) {
    const hits = conceptsFor(tok, { minSimilarity: 0.72 }).filter((h) => CONCEPT_TO_CATEGORY[h.concept]);
    // A word that belongs to several concepts spreads its vote.
    for (const h of hits) scores[CONCEPT_TO_CATEGORY[h.concept]] += h.weight / hits.length;
  }
  return scores;
}

function softmax(scores, temperature = 1) {
  const entries = Object.entries(scores);
  const max = Math.max(...entries.map(([, v]) => v));
  const exps = entries.map(([k, v]) => [k, Math.exp((v - max) / temperature)]);
  const sum = exps.reduce((a, [, v]) => a + v, 0);
  return Object.fromEntries(exps.map(([k, v]) => [k, v / sum]));
}

/**
 * Build a personal vocabulary from items the user categorised by hand:
 * for each word, how often it appeared under each category.
 */
function trainUserModel(examples) {
  const model = { docs: 0, tokens: new Map() };
  for (const ex of examples) {
    if (!CATEGORIES.includes(ex.category)) continue;
    model.docs++;
    for (const t of new Set(stems(ex.text))) {
      if (!model.tokens.has(t)) model.tokens.set(t, {});
      const counts = model.tokens.get(t);
      counts[ex.category] = (counts[ex.category] || 0) + 1;
    }
  }
  return model;
}

/**
 * Personal evidence per category. A word the user has filed under one category
 * several times counts for more than a generic lexicon hit (weight up to 1.5).
 */
function personalScores(model, tokens) {
  const scores = {};
  let hits = 0;
  if (!model || !model.docs) return { scores, hits };
  for (const tok of tokens) {
    const counts = model.tokens.get(tok);
    if (!counts) continue;
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const strength = 1.5 * Math.min(1, total / 2);
    hits++;
    for (const [cat, n] of Object.entries(counts)) scores[cat] = (scores[cat] || 0) + strength * (n / total);
  }
  return { scores, hits };
}

const URGENT_RE = /\b(urgent|asap|immediately|critical|emergency|right away|top priority)\b/i;
const HIGH_RE = /\b(important|deadline|overdue|must|crucial|today|tonight|tomorrow|priority)\b/i;
const LOW_RE = /\b(someday|maybe|eventually|whenever|nice to have|low priority|optional|idea)\b/i;

function suggestPriority(text, dueDate, todayISO) {
  if (URGENT_RE.test(text)) return { priority: 'urgent', reason: 'contains urgency language' };
  if (dueDate && todayISO) {
    const days = daysBetween(todayISO, dueDate);
    if (days <= 0) return { priority: 'high', reason: 'due today' };
    if (days === 1) return { priority: 'high', reason: 'due tomorrow' };
  }
  if (HIGH_RE.test(text)) return { priority: 'high', reason: 'mentions a deadline or importance' };
  if (LOW_RE.test(text)) return { priority: 'low', reason: 'phrased as optional / someday' };
  return { priority: 'medium', reason: 'no strong urgency signals' };
}

/**
 * Classify a piece of text.
 * @param {string} text
 * @param {object} [opts]
 * @param {object} [opts.userModel] result of trainUserModel
 * @param {Date}   [opts.now]
 */
function classify(text, { userModel = null, now = new Date() } = {}) {
  const tokens = stems(text);
  const lex = lexiconScores(tokens);

  const personal = personalScores(userModel, tokens);
  const combined = { ...lex };
  for (const [c, v] of Object.entries(personal.scores)) combined[c] += v;
  const total = Object.values(combined).reduce((a, b) => a + b, 0);
  const method = personal.hits ? 'lexicon+personal' : 'lexicon';

  const dist = total > 0
    ? softmax(combined, 0.35)
    : Object.fromEntries(CATEGORIES.map((c) => [c, c === 'General' ? 1 : 0]));

  const ranked = Object.entries(dist).sort((a, b) => b[1] - a[1]);
  let [category, confidence] = ranked[0];
  if (confidence < 0.3) { category = 'General'; }

  const dueDate = extractDueDate(text, now);
  const pr = suggestPriority(text, dueDate, today(now));

  const keywords = [...new Set(tokenize(text))]
    .filter((w) => conceptsFor(stem(w), { fuzzy: false }).some((h) => CONCEPT_TO_CATEGORY[h.concept]))
    .slice(0, 5);

  return {
    category,
    confidence: Math.round(confidence * 100) / 100,
    alternatives: ranked.slice(1, 3).filter(([, p]) => p > 0.1).map(([c, p]) => ({ category: c, confidence: Math.round(p * 100) / 100 })),
    method,
    suggestedPriority: pr.priority,
    priorityReason: pr.reason,
    suggestedDueDate: dueDate,
    keywords,
  };
}

module.exports = { CATEGORIES, classify, trainUserModel };
