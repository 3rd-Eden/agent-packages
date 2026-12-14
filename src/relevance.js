/** @file Compare candidate summaries and individual README passages with the requested operations. */
/** @import { Entry } from './rank.js' */

import MiniSearch from 'minisearch';
import { stemmer } from 'stemmer';
import { wordForms } from './expand.js';

/** @type {(text: string) => string[]} Split package names and prose on punctuation and spaces. */
const words = MiniSearch.getDefault('tokenize');

/**
 * Compare word forms and adjacent pairs. Keep query boundaries so that the
 * last word of one phrase cannot form a pair with the first word of the next.
 *
 * @param {string} text - A field or a comma-separated list of search phrases.
 * @returns {string[]} Normalized words and ordered word pairs.
 */
function tokenize(text) {
  return text.toLowerCase().split(',').flatMap(phrase => {
    const tokens = words(phrase).filter(Boolean).map(stemmer);
    return tokens.concat(tokens.slice(1).map((word, i) => tokens[i] + ' ' + word));
  });
}

/**
 * Use names and descriptions to select promising hits before reading documents.
 * Catalog tags can suggest a document to fetch. They cannot earn a promotion.
 *
 * @param {Entry[]} items - Public candidates or preferred owners' packages.
 * @param {string} query - Combined public phrases.
 * @param {boolean} [catalog] - Use tags to find candidates in a large owner catalog.
 * @returns {Entry[]} Candidates with relevant metadata.
 */
export function summaries(items, query, catalog = false) {
  if (!items.length || !query) return [];
  const fields = catalog ? ['name', 'description', 'keywords'] : ['name', 'description'];
  const index = new MiniSearch({ fields, tokenize });
  index.addAll(items.map((item, id) => ({ ...item, id })));
  return index.search(query).map(hit => items[hit.id]);
}

/**
 * Identify words shared by a majority of distinct phrases. They indicate
 * the subject of the search and help separate incidental mentions from it.
 *
 * @param {string[]} phrases - Requested phrases and aliases.
 * @returns {{ minimum: number, recurring: Set<string>, requested: Set<string> }} Required overlap and original terms.
 */
function focus(phrases) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const phrase of phrases) {
    for (const word of new Set(words(phrase.toLowerCase()).filter(Boolean).map(stemmer))) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  const recurring = new Set();
  for (const [word, count] of counts) {
    if (word.length > 2 && count > 1 && count > phrases.length / 2) recurring.add(word);
  }
  return { minimum: Math.min(2, counts.size), recurring, requested: new Set(counts.keys()) };
}

/**
 * Keep the most relevant part of a long paragraph within the judge's budget.
 *
 * @param {string} text - Plain README passage.
 * @param {string[]} terms - Matching words and word pairs.
 * @returns {string} A short extract from the original passage.
 */
function excerpt(text, terms) {
  if (text.length <= 200) return text;
  let best = '', score = -1;
  for (const part of text.match(/.{1,199}(?:\s|$)|.{200}/gu) ?? []) {
    const tokens = new Set(tokenize(part));
    const overlap = terms.filter(term => tokens.has(term)).length;
    if (overlap > score) {
      score = overlap;
      best = part.trim();
    }
  }
  return best;
}

/**
 * Require one matching passage. Then measure how much of the documentation
 * discusses the same subject, even when later examples use fewer words.
 * Repeating the description alone cannot earn a second vote.
 *
 * @param {Map<Entry, string[]>} documents - Clean paragraphs in candidate order.
 * @param {string[]} phrases - Public queries without filters or automatic tags.
 * @param {string[]} alternates - Suggested phrases that can support a caller term.
 * @param {Entry[]} stable - Metadata matches without model suggestions.
 * @returns {Entry[][]} Rankings for passage quality, breadth and metadata agreement.
 */
export function evidence(documents, phrases, alternates, stable) {
  const segments = [];
  for (const [item, paragraphs] of documents) {
    const summary = new Set(tokenize([item.name, item.description, ...paragraphs.slice(0, 2)].join(',')));
    for (const text of paragraphs) {
      if (text !== item.name) segments.push({ id: segments.length, item, text, summary, total: paragraphs.length });
    }
  }
  if (!segments.length) return [];

  const { minimum, recurring, requested } = focus(phrases);
  // A suggested verb and a generic noun can match a different subject.
  // Prefer passages that cover two distinct words from the caller.
  const forms = [...new Set(phrases.flatMap(phrase => words(phrase.toLowerCase()).filter(Boolean)))]
    .map(word => wordForms(word).map(stemmer));
  const index = new MiniSearch({ fields: ['text'], tokenize });
  index.addAll(segments);
  /** @type {Map<Entry, { item: Entry, count: number, total: number, score: number, covered: boolean }>} */
  const matches = new Map();
  for (const hit of index.search([...phrases, ...alternates].join(','))) {
    const matched = hit.terms.filter(term => !term.includes(' '));
    const original = matched.filter(word => requested.has(word));
    if (!original.length) continue;
    const { item, text, summary, total } = segments[hit.id];
    if (text.toLowerCase() === item.description?.toLowerCase()) continue;
    const match = matches.get(item) ?? { item, count: 0, total, score: 0, covered: false };
    if (original.some(word => summary.has(word) && (!recurring.size || recurring.has(word)))) match.count++;
    const covered = original.length >= minimum || forms.some(group =>
      !original.includes(group[0]) && group.some(word => matched.includes(word)));
    if (matched.length >= minimum && (!item.evidence || (covered && !match.covered))) {
      match.covered = covered;
      item.evidence = excerpt(text, hit.terms);
      match.score = hit.score;
    }
    matches.set(item, match);
  }

  const primary = [...matches.values()].filter(match => match.item.evidence);
  primary.sort((a, b) => Number(b.covered) - Number(a.covered) ||
    Number(b.count > 0) - Number(a.count > 0) || b.score - a.score);
  const breadth = primary.filter(match => match.count > 1);
  breadth.sort((a, b) => Number(b.covered) - Number(a.covered) || b.count / b.total - a.count / a.total);
  // Do not reward agreement on a suggested word alone.
  const confirmed = alternates.length ? stable.filter(item => matches.get(item)?.covered) : [];
  return [primary.map(match => match.item), breadth.map(match => match.item), confirmed];
}

/** Words that usually connect the task to its requirements. */
const connectors = new Set('a an the in on at for to with from by of and or using use into through across like'.split(' '));

/**
 * Keep conversion order in a single field or passage. Treat "B from A" as "A to B".
 * @param {string} text - Task or package text.
 * @returns {string[]} Normalized words and conversion pairs.
 */
function taskTerms(text) {
  const tokens = words(text.toLowerCase()).filter(Boolean);
  const terms = tokens.filter(word => !connectors.has(word)).map(stemmer);
  for (let i = 1; i < tokens.length - 1; i++) {
    const link = tokens[i];
    if (link !== 'to' && link !== 'into' && link !== 'from') continue;
    // Allow two-word formats such as "JSON Schema" on either side.
    for (const left of tokens.slice(Math.max(0, i - 2), i)) {
      for (const right of tokens.slice(i + 1, i + 3)) {
        if (connectors.has(left) || connectors.has(right)) continue;
        const [source, target] = link === 'from' ? [right, left] : [left, right];
        terms.push(stemmer(source) + ' to ' + stemmer(target));
      }
    }
  }
  return terms;
}

/**
 * Compare extra requirements with each passage. Count each term once and
 * keep the original ranking for ties. Never add candidates or change evidence.
 * @param {Entry[]} ranked - Eligible hits in public search order.
 * @param {Map<Entry, string[]>} documents - Passages already read for ranking.
 * @param {string[]} phrases - Public queries and aliases.
 * @param {string} intent - Task supplied by the caller.
 */
export function rankIntent(ranked, documents, phrases, intent) {
  const wanted = new Set(taskTerms(intent));
  for (const phrase of phrases) for (const term of taskTerms(phrase)) wanted.delete(term);
  if (!wanted.size) return;
  /** @type {Map<Entry, number>} */
  const scores = new Map();
  for (const item of ranked) {
    const matched = new Set();
    for (const text of [item.name, item.description, ...(documents.get(item) ?? [])]) {
      if (!text) continue;
      // A limitation in a README can repeat every word of the task.
      const positive = text.replace(/\b(?:no support for|does not support|unsupported)\b[^.!?]*/gi, '');
      for (const term of taskTerms(positive)) {
        if (wanted.has(term)) matched.add(term);
      }
    }
    scores.set(item, matched.size);
  }
  ranked.sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
}
