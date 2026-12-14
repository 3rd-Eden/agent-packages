/** @file Query planning and keyword selection for each provider. */
/** @import { DiscoverOptions, InspectionCandidate } from '../index.js' */

/**
 * @typedef {object} SearchPlan
 * @property {string[]} original - Distinct terms supplied by the caller.
 * @property {string[]} terms - Original terms followed by explicit aliases.
 * @property {string[]} prefer - Lowercase owner identities without duplicates.
 */

/** Maximum number of terms per provider, including aliases and automatic tags. */
export const queryLimit = 8;

/** Maximum combined number of preferred maintainers and scopes. */
export const ownerLimit = 12;

/** Allowed npm username or scope name without the @ prefix. */
export const ownerName = /^[\w~-][\w.~-]{0,213}$/;

/** Match the default number of results from npm search. */
export const defaultLimit = 20;

/** Maximum results in a single provider page and in the final report. */
export const maxLimit = 60;

/**
 * Check both user queries and profile aliases before sending them to providers.
 *
 * @param {unknown} value - Proposed search term.
 * @returns {boolean} Whether the term is printable and within the length limit.
 */
function validTerm(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 180 && !/\p{Cc}/u.test(value);
}

/**
 * Expand the longest matching suffix once. Original queries take priority over aliases.
 *
 * @param {string[]} original - Distinct queries in input order.
 * @param {Record<string, string>} aliases - Caller-supplied phrase replacements.
 * @returns {string[]} Public searches within the provider budget.
 */
function expand(original, aliases) {
  const terms = [...original];
  const rules = Object.entries(aliases)
    .map(([key, value]) => [key.trim().toLowerCase(), value.trim().toLowerCase()])
    .sort(([a], [b]) => b.length - a.length);

  for (const query of original) {
    if (terms.length === queryLimit) break;
    if (query.includes(':') || query.startsWith('@')) continue;
    const text = query.toLowerCase();
    const rule = rules.find(([key]) => text === key || text.endsWith(' ' + key));
    if (!rule) continue;
    const [key, value] = rule;
    const alternate = text.slice(0, -key.length) + value;
    if (alternate.length <= 180 && !terms.some(t => t.toLowerCase() === alternate)) terms.push(alternate);
  }
  return terms;
}

/**
 * Validate the public search options before starting any provider requests.
 *
 * @param {readonly string[]} queries - Public search terms.
 * @param {DiscoverOptions} options - Discovery options for this call.
 * @returns {SearchPlan} Terms and owner identities in input order.
 * @throws {TypeError} For malformed terms, preferences or judge options.
 * @throws {RangeError} For an invalid result limit or too many preferred owners.
 */
export function plan(queries, options) {
  const { limit = defaultLimit, readmeLimit, prefer = [], aliases = {}, intent, judge, ai } = options;
  if (options.searchMode !== undefined && !['auto', 'explicit'].includes(options.searchMode)) {
    throw new TypeError('Use auto or explicit for searchMode.');
  }
  if (options.searchMode === 'explicit' && (options.expandIntent || judge !== undefined)) {
    throw new TypeError('Explicit search cannot expand intent or use a judge.');
  }
  const budget = options.verifyLimit;
  if (budget !== undefined && budget !== 'all' && (!Number.isSafeInteger(budget) || budget < 1)) {
    throw new RangeError('Use a positive integer or all for the verification limit.');
  }
  if (!Array.isArray(queries) || !queries.length || queries.length > queryLimit || !queries.every(validTerm)) {
    throw new TypeError('Supply 1 to 8 search terms of 1 to 180 characters each.');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw new RangeError(`Use a limit from 1 to ${maxLimit}.`);
  }
  if (readmeLimit !== undefined && readmeLimit !== 'all' && (!Number.isSafeInteger(readmeLimit) || readmeLimit < 0)) {
    throw new RangeError('Use a nonnegative integer or all for the README limit.');
  }
  if (!Array.isArray(prefer) || prefer.some(p => typeof p !== 'string' || !ownerName.test(p.replace(/^@/, '')))) {
    throw new TypeError('Use usernames or @scopes for prefer.');
  }
  const owners = [...new Set(prefer.map(p => p.toLowerCase()))];
  if (owners.length > ownerLimit) throw new RangeError(`Use up to ${ownerLimit} preferred identities.`);
  if (intent !== undefined && (typeof intent !== 'string' || !intent.trim() || intent.length > 1000)) {
    throw new TypeError('Supply a short description of the task for intent.');
  }
  if (options.expandIntent !== undefined && typeof options.expandIntent !== 'boolean') {
    throw new TypeError('Use a boolean for expandIntent.');
  }
  if (options.expandIntent && !intent) throw new TypeError('Supply intent to expand the task.');
  if (judge !== undefined && judge !== 'fm' && typeof judge !== 'function') {
    throw new TypeError('Use fm or a function for judge.');
  }
  if (ai !== undefined && typeof ai !== 'boolean') throw new TypeError('Use a boolean for ai.');
  if (ai === false && judge === 'fm') throw new TypeError('Cannot request the fm judge with AI disabled.');
  if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases) || !Object.entries(aliases).flat().every(validTerm)) {
    throw new TypeError('Map each search phrase to one public alternate term in aliases.');
  }
  /** @type {string[]} */
  const original = [];
  for (const raw of queries) {
    const term = raw.trim();
    if (!original.some(q => q.toLowerCase() === term.toLowerCase())) original.push(term);
  }
  return { original, terms: options.searchMode === 'explicit' ? original : expand(original, aliases), prefer: owners };
}

/**
 * Give each distinct public candidate one vote per tag.
 *
 * @param {InspectionCandidate[]} items - Initial public hits from one provider.
 * @param {string[]} queries - Terms already sent to that provider.
 * @returns {string[]} Unused tags in order of frequency, with ties in first-seen order.
 */
export function popularTags(items, queries) {
  const distinct = new Map(items.map(item => [item.id, item.keywords]));
  const counts = new Map();
  const used = new Set(queries.map(q => q.toLowerCase()));
  for (const keywords of distinct.values()) {
    for (const word of new Set(keywords.map(s => s.toLowerCase()))) {
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(word) || used.has('keywords:' + word)) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
}

/**
 * Build one provider query from the public task and a short search phrase.
 * @param {SearchPlan} plan - Public terms including aliases and model phrases.
 * @param {string} intent - Task approved for public search.
 * @returns {string[]} At most one extra provider query.
 */
export function intentQuery({ original, terms }, intent) {
  if (terms.length >= queryLimit) return [];
  const subject = original.find(term => /^[a-z][a-z0-9-]*(?: +[a-z0-9-]+){0,3}$/i.test(term));
  if (!subject) return [];
  // Preserve both endpoints when the caller describes a format conversion.
  const conversion = /^convert ([a-z][a-z0-9]{1,31}) (?:to|into) ([a-z][a-z0-9]{1,31})[.!?]?$/i.exec(intent.trim());
  if (conversion) {
    const phrase = (conversion[1] + ' to ' + conversion[2]).toLowerCase();
    return terms.some(term => term.toLowerCase() === phrase) ? [] : [phrase];
  }
  const known = new Set(terms.join(' ').toLowerCase().split(/\s+/));
  const parts = intent.trim().replace(/[.!?]$/, '').split(/\s+/);
  // Prefer a named technology. Also accept a lowercase requirement at the end.
  for (const [i, word] of parts.entries()) {
    if (!/^[a-z][a-z0-9]{1,31}$/i.test(word) || known.has(word.toLowerCase())) continue;
    const named = /[A-Z]/.test(word.slice(1));
    const requirement = i > 0 && /^(?:to|with|in|via|using|on|through)$/i.test(parts[i - 1]);
    if (!named && !(requirement && (i === parts.length - 1 || /^[A-Z]/.test(word)))) continue;
    const phrase = word.toLowerCase() + ' ' + subject.toLowerCase();
    if (validTerm(phrase)) return [phrase];
  }
  return [];
}
