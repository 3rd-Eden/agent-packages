/** @file Combine provider rankings and apply owner preferences. */
/** @import { InspectionCandidate } from '../index.js' */
/** @import { Collection } from './search.js' */
/** @import { SearchPlan } from './queries.js' */

import MiniSearch from 'minisearch';
import { merge } from './merge.js';
import { readmes } from './readme.js';
import { evidence, rankIntent, summaries } from './relevance.js';

/**
 * Require every query word and keep short identifiers exact.
 * @type {import('minisearch').SearchOptions}
 */
const phraseOptions = {
  combineWith: 'AND',
  /** Match longer words against prefixes such as "process" in "processor". */
  prefix: word => word.length >= 5,
  /** Allow one edit per five characters in longer words. */
  fuzzy: word => word.length >= 5 ? 0.2 : false,
};

/**
 * @typedef {InspectionCandidate & { key: string, preferred: boolean, matches: number[], sources: string[], evidence?: string | null }} Entry
 * A candidate with a provider-qualified key and the indexes of its matching queries.
 */

/** @typedef {{ index: number, items: Entry[] }} Vote Ranked entries for one query. */

/**
 * @typedef {object} Ranking
 * @property {Entry[]} pinned - Exact names and top preferred phrase matches.
 * @property {Entry[]} ordered - All eligible entries, including the pinned entries first.
 */

/**
 * Keep each candidate's best reciprocal rank for each query across providers.
 * Sum the contributions from distinct queries. Ties keep the first hit first.
 *
 * @param {Vote[]} lists - Ranked lists by query index.
 * @returns {Entry[]} Entries in descending order of total score.
 */
function fuse(lists) {
  /** @type {Map<Entry, number[]>} */
  const votes = new Map();
  for (const { index, items } of lists) {
    for (const [i, entry] of items.entries()) {
      const scores = votes.get(entry) ?? [];
      scores[index] = Math.max(scores[index] ?? 0, 1 / (4 + i));
      votes.set(entry, scores);
    }
  }
  const totals = Array.from(votes, ([entry, scores]) => ({
    entry, score: scores.reduce((sum, score) => sum + score, 0),
  }));
  return totals.sort((a, b) => b.score - a.score).map(hit => hit.entry);
}

/**
 * Search engines can match documentation that we have not read yet. Sample
 * hits from alternate phrases that have no lexical match in their metadata.
 * Give each repository one place so a monorepo cannot fill the sample.
 *
 * @param {Vote[]} pages - Search pages for alternate phrases.
 * @param {Entry[]} skip - Candidates already selected or matched by their metadata.
 * @param {number} limit - Number of documentation slots for these hits.
 * @returns {Entry[]} Candidates to read, without any change to their scores.
 */
function explore(pages, skip, limit) {
  const known = new Set(skip);
  const repositories = new Map();
  const alternatives = pages.map(({ index, items }) => ({
    index,
    items: items.filter(item => {
      if (known.has(item)) return false;
      if (!item.repository) return true;
      if (!repositories.has(item.repository)) repositories.set(item.repository, item);
      return repositories.get(item.repository) === item;
    }),
  }));
  return fuse(alternatives).slice(0, limit);
}

/**
 * Require a match on every word before promoting an owner's package.
 * Explicit tag-only searches can admit catalog hits but cannot promote them.
 *
 * @param {Map<string, Entry>} candidates - Distinct public and catalog hits.
 * @param {string[]} terms - Caller queries and aliases, excluding automatic tags.
 * @param {Map<Entry, string[]>} documents - Available README passages.
 * @returns {{ preferred: Entry[], filtered: Entry[] }} Promotions and eligible tag matches.
 */
function matchOwners(candidates, terms, documents) {
  /** @type {Entry[]} */
  const filtered = [];
  if (terms.every(term => /^keywords:/i.test(term))) {
    for (const [i, term] of terms.entries()) {
      const tag = term.slice('keywords:'.length).toLowerCase();
      for (const item of candidates.values()) {
        if (item.source === 'catalog' && !item.matches.includes(i) && item.keywords.some(k => k.toLowerCase() === tag)) {
          item.matches.push(i);
          filtered.push(item);
        }
      }
    }
    return { preferred: [], filtered };
  }

  const search = new MiniSearch({ fields: ['text'] });
  const records = [];
  for (const item of candidates.values()) {
    if (!item.preferred) continue;
    records.push({ id: records.length, item, text: [item.name, item.description].join(' ') });
    for (const text of documents.get(item) ?? []) records.push({ id: records.length, item, text });
  }
  search.addAll(records);
  const matches = [];
  for (const [i, term] of terms.entries()) {
    if (term.includes(':')) continue;
    const hits = search.search(term, phraseOptions);
    const owners = new Set();
    for (const hit of hits) {
      const { item } = records[hit.id];
      if (term.startsWith('@') && item.name.toLowerCase() !== term.toLowerCase()) continue;
      if (!item.matches.includes(i)) item.matches.push(i);
      owners.add(item);
    }
    matches.push({ index: i, items: [...owners] });
  }
  return { preferred: fuse(matches), filtered };
}

/**
 * Merge hits by provider and stable ID. A catalog entry needs independent query evidence.
 *
 * @param {Collection} collection - Ordered provider pages and their public terms.
 * @param {SearchPlan} plan - Terms eligible for exact and preferred matches.
 * @param {number} limit - Shortlist size used to cap preferred matches.
 * @param {number | 'all' | undefined} readmeLimit - Optional cap or full review.
 * @param {string[]} [model] - Model suggestions to exclude from the protected review slots.
 * @param {string} [intent] - Task used only after retrieval.
 * @returns {Promise<Ranking>} Candidate order before judging and inspection.
 */
export async function rank(collection, { original, terms, prefer }, limit, readmeLimit, model = [], intent) {
  const { queries, contexts } = collection;
  const { candidates, sources, votes } = merge(collection, prefer);
  const entries = [...candidates.values()];
  const exact = new Set(original.map(q => q.toLowerCase()));
  const direct = entries.filter(item => exact.has(item.name.toLowerCase()));
  const phrases = terms.filter(term => !term.includes(':'));
  const alternates = queries.slice(terms.length).filter(term => !term.includes(':'));
  const query = phrases.join(',');
  const publicHits = entries.filter(item => item.matches.length);
  const catalog = entries.filter(item => !item.matches.length && item.preferred);
  const seeds = catalog.length <= 6 ? catalog : summaries(catalog, query, true).slice(0, 6);
  const metadata = summaries(publicHits, [...phrases, ...alternates].join(','));
  const caller = votes.filter(page => page.index < terms.length);
  const automatic = votes.filter(page => page.index >= terms.length);
  const retrieved = fuse([...votes, { index: queries.length, items: metadata }]);

  // Keep the strongest caller hits and metadata matches ahead of exploratory
  // reads. Model queries must not change the order within these two groups.
  // Scale priority groups with the shortlist without limiting the queue.
  const priority = typeof readmeLimit === 'number' ? readmeLimit : limit * 2;
  const share = Math.ceil(priority / 4);
  const requested = new Set(caller.flatMap(page => page.items));
  const primary = summaries([...requested], query);
  const stable = model.length
    ? summaries(publicHits.filter(item => item.matches.some(i => !model.includes(queries[i]))),
      [...phrases, ...alternates.filter(term => !model.includes(term))].join(','))
    : metadata;
  const selected = [
    ...direct, ...seeds, ...caller.flatMap(page => page.items.slice(0, 1)),
    ...primary.slice(0, share), ...stable.slice(0, share),
    ...automatic.flatMap(page => page.items.slice(0, 1)),
  ];
  const extra = automatic.filter(page => alternates.includes(queries[page.index]));
  const sample = explore(extra, [...selected, ...metadata], Math.floor(priority / 3));
  const pool = [...new Set([...selected, ...sample, ...retrieved])];
  const documents = query && readmeLimit !== 0 && (direct.length < limit || readmeLimit === 'all')
    ? await readmes(pool, sources, contexts, readmeLimit)
    : new Map();
  const passages = evidence(documents, phrases, alternates, stable);
  // A candidate found only by automatic searches needs documentation
  // before it can compete with the original search results.
  const signals = votes.map(page => page.index < terms.length ? page : {
    index: page.index, items: page.items.filter(item => item.evidence && !requested.has(item)),
  });
  // A description alone cannot add another vote if the README fails to support it.
  signals.push({
    index: queries.length,
    items: metadata.filter(item => item.evidence || (requested.has(item) && !documents.get(item)?.length)),
  });
  const supported = fuse(signals);
  const ranked = fuse([supported, ...passages.map(list => list.filter(item => item.matches.length))]
    .map((items, index) => ({ index, items })));
  if (intent) rankIntent(ranked, documents, phrases, intent);
  const { preferred, filtered } = prefer.length && candidates.size
    ? matchOwners(candidates, terms, documents)
    : { preferred: [], filtered: [] };

  for (const entry of candidates.values()) entry.matches.sort((a, b) => a - b);
  const pinned = [...new Set([...direct, ...preferred.slice(0, Math.min(2, Math.ceil(limit / 2)))])];
  return { pinned, ordered: [...new Set([...pinned, ...ranked, ...retrieved, ...filtered])] };
}
