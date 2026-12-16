'use strict';
/**
 * Smart (semantic) search.
 *
 * A query is understood in three layers:
 *  1. Intent parsing: phrases such as "overdue", "due this week", "urgent",
 *     "completed", "notes about" become structured filters instead of keywords.
 *  2. Lexical relevance: BM25 over stemmed tokens with typo-tolerant matching
 *     (character trigrams), so "meetng" still finds "meeting".
 *  3. Semantic relevance: query and documents are projected into a concept
 *     space (finance, health, work, ...). "money stuff" finds "Pay the
 *     electricity bill" even though no word is shared.
 *
 * Each result carries a short explanation of *why* it matched.
 */
const { stems, stem, trigramSimilarity, conceptsFor, normalize } = require('./text');
const { today: todayISO, addDays, daysBetween } = require('./dates');

const CONCEPT_LABEL = {
  work: 'work', finance: 'money & finance', health: 'health & fitness', learning: 'learning',
  home: 'home', shopping: 'shopping & errands', social: 'friends & family', travel: 'travel',
  ideas: 'ideas', urgent: 'urgency', medical: 'medical', fitness: 'fitness', food: 'food & meals',
  bills: 'bills & payments', savings: 'saving & budgeting', communication: 'communication', reading: 'reading',
};

/** Pull structured intent out of a natural-language query. */
function parseQuery(raw, now = new Date()) {
  let q = ` ${normalize(raw).replace(/\s+/g, ' ').trim()} `;
  const filters = {};
  const understood = [];
  const t = todayISO(now);

  const take = (re, fn) => {
    const m = q.match(re);
    if (m) {
      fn(m);
      q = q.replace(re, ' ');
    }
  };

  take(/ (overdue|late|past due|missed) /, () => { filters.due = 'overdue'; understood.push('overdue'); });
  take(/ (due )?(today|tonight) /, () => { filters.due = 'today'; understood.push('due today'); });
  take(/ (due )?tomorrow /, () => { filters.due = 'tomorrow'; understood.push('due tomorrow'); });
  take(/ (due )?(this|next|within a|in a) week /, (m) => {
    filters.due = m[2] === 'next' ? 'next_week' : 'week';
    understood.push(m[2] === 'next' ? 'due next week' : 'due this week');
  });
  take(/ (high|top) priority | (urgent|important|critical) /, () => { filters.priority = ['urgent', 'high']; understood.push('high priority'); });
  take(/ low priority /, () => { filters.priority = ['low']; understood.push('low priority'); });
  take(/ (completed|finished|done|closed) /, () => { filters.status = 'done'; understood.push('completed'); });
  take(/ (open|pending|unfinished|incomplete|todo|to do|remaining|outstanding) /, () => { filters.status = 'todo'; understood.push('still open'); });
  take(/ (tasks?|todos?|to dos?) /, () => { filters.type = 'task'; understood.push('tasks only'); });
  take(/ (notes?|ideas? i wrote|journal|memos?) /, () => { filters.type = 'note'; understood.push('notes only'); });
  take(/ (about|related to|regarding|concerning|for|with|on) /g, () => {});

  const terms = [...new Set(stems(q))];
  return { terms, filters, understood, today: t };
}

function matchesFilters(doc, filters, t) {
  if (filters.type && doc.type !== filters.type) return false;
  if (filters.status) {
    if (doc.type !== 'task' || doc.status !== filters.status) return false;
  }
  if (filters.priority) {
    if (doc.type !== 'task' || !filters.priority.includes(doc.priority)) return false;
  }
  if (filters.due) {
    if (doc.type !== 'task' || !doc.due_date) return false;
    // "What's due" is about open work unless the user asked for completed items.
    if (!filters.status && doc.status === 'done') return false;
    const d = daysBetween(t, doc.due_date);
    if (filters.due === 'overdue' && !(d < 0 && doc.status !== 'done')) return false;
    if (filters.due === 'today' && d !== 0) return false;
    if (filters.due === 'tomorrow' && d !== 1) return false;
    if (filters.due === 'week' && !(d >= 0 && d <= 7)) return false;
    if (filters.due === 'next_week' && !(d >= 7 && d <= 14)) return false;
  }
  return true;
}

function docText(doc) {
  return {
    title: doc.title || '',
    body: doc.type === 'task' ? doc.description || '' : doc.content || '',
    extra: `${doc.tags || ''} ${doc.category || ''}`,
  };
}

/** Build per-document token stats and a concept vector. */
function analyse(doc) {
  const { title, body, extra } = docText(doc);
  const tf = new Map();
  const add = (toks, w) => toks.forEach((tok) => tf.set(tok, (tf.get(tok) || 0) + w));
  add(stems(title), 2.5);
  add(stems(body), 1);
  add(stems(extra), 1.5);
  let length = 0;
  for (const v of tf.values()) length += v;

  const concepts = new Map();
  for (const [tok, w] of tf) {
    for (const { concept, weight } of conceptsFor(tok, { fuzzy: false })) {
      concepts.set(concept, (concepts.get(concept) || 0) + w * weight);
    }
  }
  // The stored category is a strong concept signal too.
  const cat = (doc.category || '').toLowerCase();
  if (CONCEPT_LABEL[cat]) concepts.set(cat, (concepts.get(cat) || 0) + 2);
  return { tf, length, concepts };
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v * v; if (b.has(k)) dot += v * b.get(k); }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Search a user's documents.
 * @param {Array} docs tasks and notes, each with `type` = 'task' | 'note'
 * @param {string} query
 * @returns {{query, understood, filters, results: Array}}
 */
function search(docs, query, { now = new Date(), limit = 20 } = {}) {
  const parsed = parseQuery(query, now);
  const { terms, filters, understood, today } = parsed;

  const pool = docs.filter((d) => matchesFilters(d, filters, today));
  const analysed = pool.map((d) => ({ doc: d, ...analyse(d) }));
  const N = analysed.length || 1;
  const avgLen = analysed.reduce((a, d) => a + d.length, 0) / N || 1;

  // Vocabulary for fuzzy expansion of each query term.
  const vocab = new Set();
  analysed.forEach((d) => d.tf.forEach((_, k) => vocab.add(k)));
  const expansions = terms.map((term) => {
    const variants = new Map([[term, 1]]);
    if (term.length >= 4) {
      for (const v of vocab) {
        if (v === term || Math.abs(v.length - term.length) > 2) continue;
        const sim = trigramSimilarity(term, v);
        if (sim >= 0.55) variants.set(v, sim * 0.85);
        else if (term.length >= 5 && v.startsWith(term)) variants.set(v, 0.7);
      }
    }
    return { term, variants };
  });

  const df = new Map();
  analysed.forEach((d) => d.tf.forEach((_, k) => df.set(k, (df.get(k) || 0) + 1)));
  const idf = (k) => Math.log(1 + (N - (df.get(k) || 0) + 0.5) / ((df.get(k) || 0) + 0.5));

  // Query concept vector (fuzzy so "finanse" still maps to finance).
  const qConcepts = new Map();
  const conceptHits = new Set();
  for (const term of terms) {
    for (const { concept, weight } of conceptsFor(term)) {
      qConcepts.set(concept, (qConcepts.get(concept) || 0) + weight);
      conceptHits.add(concept);
    }
  }

  const k1 = 1.4, b = 0.7;
  const results = [];
  for (const d of analysed) {
    let lexical = 0;
    const matched = new Set();
    const fuzzy = new Set();
    for (const { term, variants } of expansions) {
      let best = 0, bestTok = null;
      for (const [v, w] of variants) {
        const f = d.tf.get(v);
        if (!f) continue;
        const s = w * idf(v) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgLen)));
        if (s > best) { best = s; bestTok = v; }
      }
      if (best > 0) {
        lexical += best;
        (bestTok === term ? matched : fuzzy).add(bestTok === term ? term : `${term}≈${bestTok}`);
      }
    }
    const semantic = qConcepts.size ? cosine(qConcepts, d.concepts) : 0;

    // Normalise BM25 into 0..1 and blend with semantic similarity.
    const lexNorm = terms.length ? lexical / (lexical + 2.5) : 0;
    let score = terms.length ? 0.6 * lexNorm + 0.4 * semantic : 0.5;
    if (terms.length && lexNorm === 0 && semantic < 0.35) continue; // nothing in common
    if (!terms.length && !Object.keys(filters).length) continue;

    // Gentle boosts: open, important, and recently touched items first.
    if (d.doc.type === 'task') score += d.doc.status === 'done' ? -0.05 : 0.05;
    if (d.doc.priority === 'urgent') score += 0.03;
    if (d.doc.priority === 'high') score += 0.015;
    if (d.doc.pinned) score += 0.02;

    const why = [];
    if (matched.size) why.push(`keywords: ${[...matched].join(', ')}`);
    if (fuzzy.size) why.push(`similar spelling: ${[...fuzzy].join(', ')}`);
    if (semantic >= 0.35) {
      const shared = [...qConcepts.keys()].filter((c) => d.concepts.has(c)).map((c) => CONCEPT_LABEL[c]);
      if (shared.length) why.push(`related to ${shared.join(', ')}`);
    }
    if (understood.length) why.push(`matches: ${understood.join(', ')}`);

    results.push({
      type: d.doc.type,
      id: d.doc.id,
      title: d.doc.title,
      snippet: snippet(docText(d.doc).body, terms),
      category: d.doc.category,
      status: d.doc.status,
      priority: d.doc.priority,
      due_date: d.doc.due_date,
      score: Math.round(score * 1000) / 1000,
      semantic: Math.round(semantic * 100) / 100,
      why,
    });
  }

  results.sort((a, b2) => b2.score - a.score || String(a.due_date || '9').localeCompare(String(b2.due_date || '9')));
  return {
    query,
    understood,
    filters,
    terms,
    concepts: [...conceptHits].map((c) => CONCEPT_LABEL[c]),
    total: results.length,
    results: results.slice(0, limit),
  };
}

function snippet(text, terms, max = 140) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const lower = clean.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    pos = lower.indexOf(t.slice(0, Math.max(3, t.length - 1)));
    if (pos >= 0) break;
  }
  const start = Math.max(0, pos - 40);
  return `${start > 0 ? '…' : ''}${clean.slice(start, start + max)}${start + max < clean.length ? '…' : ''}`;
}

module.exports = { search, parseQuery, stem };
