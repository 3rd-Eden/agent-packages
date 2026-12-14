/** @file Expand public search terms with programming abbreviations and local word completions. */
/** @import { Page } from './search.js' */

import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
/** @type {Record<string, string>} */
const dictionary = require('ts-js-slug-skill/skills/ts-js-slug-skill/dictionary/default.json');
/** @type {Map<string, string[]>} */
const expansions = new Map();
for (const [full, short] of Object.entries(dictionary)) {
  expansions.set(short, [...(expansions.get(short) ?? []), full]);
}

/**
 * Match dictionary expansions when measuring coverage of the caller's words.
 * @param {string} word - Lowercase query token.
 */
export function wordForms(word) {
  return [word, ...(expansions.get(word) ?? [])];
}

/**
 * Skip scoped names, punctuation, filters and long queries.
 * @param {string} term - Public query.
 */
function tokens(term) {
  return /^[a-z]+(?: +[a-z]+){0,3}$/i.test(term) ? term.toLowerCase().split(/ +/) : [];
}

/**
 * Batch partial words in one optional local process per search.
 * @param {string[]} original - Public caller terms.
 * @returns {Promise<Map<string, string[]>>} Suggestions in system order.
 */
export async function completions(original) {
  if (process.platform !== 'darwin') return new Map();
  const words = [...new Set(original.flatMap(tokens))].filter(word => word.length >= 3 && word.length <= 8);
  if (!words.length) return new Map();
  try {
    const script = fileURLToPath(new URL('./complete.jxa', import.meta.url));
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', script, ...words],
      { timeout: 1000, maxBuffer: 65536 });
    const suggestions = JSON.parse(stdout);
    return new Map(words.map((word, i) => [word, Array.isArray(suggestions[i]) ? suggestions[i] : []]));
  } catch {
    return new Map();
  }
}

/**
 * Learn words only from the public results for this phrase. Count one vote
 * per repository for each word that follows the subject.
 * @param {Page} page - The provider's first page for the original term.
 * @param {string} subject - First word in the query.
 * @param {string} prefix - Second word, if any.
 */
function vocabulary(page, subject, prefix) {
  const seen = new Set();
  /** @type {Map<string, Set<string>>} */
  const neighbors = new Map();
  for (const item of page.items) {
    const text = (item.description ?? '').toLowerCase();
    for (const word of text.match(/[a-z]+/g) ?? []) seen.add(word);
    if (!prefix) continue;
    for (const [, first, next] of text.matchAll(/\b([a-z]+)(?=[ -]+([a-z]{3,30})\b)/g)) {
      if (first !== subject || next.startsWith(prefix) || next === subject) continue;
      const votes = neighbors.get(next) ?? new Set();
      votes.add(item.repository || item.id);
      neighbors.set(next, votes);
    }
  }
  const context = [...neighbors].filter(([, votes]) => votes.size >= 2)
    .sort((a, b) => b[1].size - a[1].size)[0]?.[0];
  return { seen, context };
}

/**
 * Change one word at a time. Only send system completions that also occur
 * in public descriptions. Keep observed inflections on other platforms.
 * @param {Page[]} pages - Public pages in caller order.
 * @param {string[]} original - Caller queries before aliases and model phrases.
 * @param {string[]} terms - All phrases already searched.
 * @param {Map<string, string[]>} native - Local spelling suggestions.
 */
export function alternatives(pages, original, terms, native) {
  const used = new Set(terms.map(term => term.toLowerCase()));
  const phrases = [];
  for (const [i, term] of original.entries()) {
    const words = tokens(term);
    if (!words.length) continue;
    const { seen, context } = vocabulary(pages[i], words[0], words.length === 2 ? words[1] : '');
    for (const [index, word] of words.entries()) {
      const full = expansions.get(word) ?? [];
      const suggested = (native.get(word) ?? []).filter(value =>
        seen.has(value) && value.startsWith(word) && value.length >= word.length + 2 &&
        (!full.length || Object.hasOwn(dictionary, value)));
      const variants = index === words.length - 1
        ? full.flatMap(value => seen.has(value + 's') ? [value + 's'] : []) : [];
      const short = dictionary[word];
      const reverse = short && seen.has(short) ? [short] : [];
      const replacements = new Set([...variants, ...full, ...reverse, ...suggested]);
      const best = variants[0] ?? full[0] ?? suggested[0];
      if (index === 1 && context && best) phrases.push([words[0], context, best].join(' '));
      for (const replacement of replacements) phrases.push(words.with(index, replacement).join(' '));
    }
  }
  return [...new Set(phrases)].filter(phrase => phrase.length <= 180 && !used.has(phrase));
}
