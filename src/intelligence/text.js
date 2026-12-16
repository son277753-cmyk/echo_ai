'use strict';
/**
 * Lightweight, dependency-free NLP primitives shared by the intelligence layer:
 * tokenisation, stop-word removal, a compact suffix stemmer, character trigrams
 * for typo tolerance, and a hand-curated concept lexicon that links words with
 * related meanings ("dentist" ~ "health", "invoice" ~ "finance").
 */

const STOP_WORDS = new Set(`a an the and or but if then else of to in on at by for with from up down out
over under again further once here there when where why how all any both each few more most other some
such no nor not only own same so than too very can will just should now is are was were be been being
have has had having do does did doing i me my myself we our ours you your yours he him his she her it
its they them their what which who whom this that these those am about into through during before after
above below between off also need needs want wants get got make please thing things stuff something
anything everything show find give list my mine all any`.split(/\s+/));

/** Words that look like stop words but carry search intent; kept by the query parser. */
const INTENT_WORDS = new Set(['due', 'overdue', 'today', 'tomorrow', 'week', 'done', 'open', 'urgent']);

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .replace(/['-]/g, ' ');
}

/**
 * A small suffix-stripping stemmer (a pragmatic subset of Porter). Good enough
 * to conflate "meetings"/"meeting", "paid"/"pay", "running"/"run".
 */
const IRREGULAR = {
  paid: 'pay', bought: 'buy', went: 'go', ran: 'run', wrote: 'write', written: 'write',
  met: 'meet', taught: 'teach', thought: 'think', children: 'child', people: 'person', mice: 'mouse',
  men: 'man', women: 'woman', feet: 'foot', teeth: 'tooth', ate: 'eat', eaten: 'eat', sent: 'send',
  spent: 'spend', built: 'build', made: 'make', did: 'do', done: 'do', taken: 'take', took: 'take',
};

function stem(word) {
  let w = word;
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);

  const strip = (suffix, min = 3) => {
    if (w.endsWith(suffix) && w.length - suffix.length >= min) {
      w = w.slice(0, -suffix.length);
      return true;
    }
    return false;
  };
  if (strip('ational')) w += 'ate';
  else if (strip('ization')) w += 'ize';
  else if (strip('fulness') || strip('iveness') || strip('ousness')) { /* stripped */ }
  else if (strip('ments') || strip('ment', 4)) { /* stripped */ }
  else if (strip('ingly') || strip('edly')) { /* stripped */ }
  else if (strip('ing') || strip('ed')) {
    // runn -> run, plann -> plan
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
    else if (/[^aeiou][aeiou][bcdgkmptvz]$/.test(w) && w.length <= 4) w += 'e'; // writ -> write, mak -> make
  } else if (strip('ly', 4)) { /* stripped */ }
  else if (strip('ness')) { /* stripped */ }
  else if (strip('tion')) w += 't';
  else if (strip('er', 4)) {
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss)$/.test(w)) w = w.slice(0, -1);
  }
  if (w.endsWith('y') && w.length > 3 && !/[aeiou]y$/.test(w)) w = w.slice(0, -1) + 'i';
  return w;
}

function tokenize(text, { keepStopWords = false } = {}) {
  return normalize(text)
    .split(/\s+/)
    .filter((t) => t && (keepStopWords || !STOP_WORDS.has(t)) && !/^\d+$/.test(t))
    .filter((t) => t.length > 1);
}

function stems(text, opts) {
  return tokenize(text, opts).map(stem);
}

function trigrams(word) {
  const padded = `  ${word} `;
  const out = new Set();
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function trigramSimilarity(a, b) {
  if (a === b) return 1;
  const A = trigrams(a);
  const B = trigrams(b);
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/**
 * Concept lexicon. Each concept is a cluster of related words; the first-class
 * categories used by the classifier are a subset of these. Words are stemmed at
 * load time so lookups work for any inflection.
 */
const CONCEPT_WORDS = {
  work: `work job office meeting meet standup colleague boss manager client customer project deadline report
    presentation slide deck email inbox proposal review sprint team deliverable stakeholder quarterly kpi okr
    roadmap spec specification interview hire hiring onboarding contract business sales pitch conference call
    agenda memo career promotion workshop jira ticket release deploy code bug feature pr merge`,
  finance: `money finance financial budget invoice bill pay payment rent mortgage tax taxes bank account
    salary expense expenses cost price insurance loan debt credit card subscription refund savings save invest
    investment stock retirement pension accountant receipt fee fund wallet transfer cash payroll reimburse
    reimbursement utilities purchase spending`,
  health: `health healthy doctor dentist dental appointment checkup clinic hospital medicine medication
    prescription pharmacy pill vitamin therapy therapist sleep exercise workout gym run running jog yoga stretch
    fitness diet nutrition weight meditate meditation mental wellbeing wellness physio vaccine blood test symptom
    sick illness steps walk hike swim bike cycling calorie`,
  learning: `learn learning study studying course class lesson lecture tutorial book read reading research
    paper article exam test quiz homework assignment school university college degree certificate certification
    skill practice language programming notes knowledge thesis essay library podcast documentary training
    chapter textbook flashcards revise revision python javascript typescript java rust golang sql algorithm
    generics mooc udemy coursera duolingo`,
  home: `home house apartment clean cleaning tidy laundry dishes vacuum chore chores repair fix plumber
    electrician garden gardening plant plants furniture decorate kitchen bathroom bedroom garage maintenance
    renovate renovation landlord move moving lease trash recycling mow lawn paint cook cooking recipe meal
    bake baking meal-prep`,
  shopping: `buy shop shopping groceries grocery store supermarket order amazon purchase pick pickup errand
    errands market milk bread eggs gift gifts return package delivery mall list`,
  social: `friend friends family mom dad mother father sister brother parent parents kid kids child children
    partner wife husband birthday party dinner lunch coffee date wedding anniversary visit call text catch
    celebrate invite invitation guest reunion holiday christmas thanksgiving relationship`,
  travel: `travel trip flight flights hotel booking book vacation holiday passport visa airport luggage pack
    packing itinerary train ticket tickets journey tour destination beach rental car abroad`,
  ideas: `idea ideas brainstorm thought thoughts inspiration concept dream plan someday maybe vision journal
    reflect reflection creative write writing draft blog story`,
  // Finer-grained sub-concepts sharpen semantic similarity (not used as categories).
  medical: `doctor dentist dental appointment checkup clinic hospital medicine medication prescription pharmacy
    pill vaccine blood test symptom sick illness physio therapist therapy gp nurse surgery teeth tooth health`,
  fitness: `exercise workout gym run running jog yoga stretch fitness weight steps walk hike swim bike cycling
    calorie training sport marathon 5k 10k lift`,
  food: `food cook cooking recipe meal dinner lunch breakfast groceries grocery restaurant bake eat diet
    nutrition snack`,
  bills: `bill bills invoice pay payment rent mortgage utilities electricity water gas internet phone
    subscription fee insurance tax due`,
  savings: `save savings budget invest investment stock retirement pension fund spending expense wallet`,
  communication: `email call phone message reply respond text slack meeting meet zoom chat follow followup`,
  reading: `read reading book books article paper chapter novel blog`,
  urgent: `urgent asap immediately critical emergency important now deadline overdue priority crucial
    must vital pressing today tonight`,
};

const STEMMED_CONCEPTS = {};
const WORD_TO_CONCEPTS = new Map();
for (const [concept, words] of Object.entries(CONCEPT_WORDS)) {
  const set = new Set(words.split(/\s+/).filter(Boolean).map(stem));
  set.add(stem(concept));
  STEMMED_CONCEPTS[concept] = set;
  for (const s of set) {
    if (!WORD_TO_CONCEPTS.has(s)) WORD_TO_CONCEPTS.set(s, []);
    WORD_TO_CONCEPTS.get(s).push(concept);
  }
}

/** Return the concepts a stem belongs to (exact match, then fuzzy fallback). */
function conceptsFor(stemmed, { fuzzy = true, minSimilarity = 0.6 } = {}) {
  const direct = WORD_TO_CONCEPTS.get(stemmed);
  if (direct) return direct.map((c) => ({ concept: c, weight: 1 }));
  if (!fuzzy || stemmed.length < 4) return [];
  let best = null;
  for (const [word, concepts] of WORD_TO_CONCEPTS) {
    if (Math.abs(word.length - stemmed.length) > 2) continue;
    const sim = trigramSimilarity(word, stemmed);
    if (sim >= minSimilarity && (!best || sim > best.sim)) best = { sim, concepts };
  }
  return best ? best.concepts.map((c) => ({ concept: c, weight: best.sim * 0.8 })) : [];
}

module.exports = {
  STOP_WORDS,
  INTENT_WORDS,
  STEMMED_CONCEPTS,
  CONCEPT_WORDS,
  normalize,
  stem,
  tokenize,
  stems,
  trigramSimilarity,
  conceptsFor,
};
