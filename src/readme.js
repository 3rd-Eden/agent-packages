/** @file Read a bounded set of package documents for one search. */
/** @import { InspectionCandidate } from '../index.js' */
/** @import { Entry } from './rank.js' */
/** @import { ProviderSession } from './search.js' */

import { marked } from 'marked';
import { field } from './text.js';

/** Bound the default review phase or each individual request in full mode. */
const timeout = 6000;

/** Use the plain text renderer. Never render HTML or include badge labels. */
const parser = new marked.Parser();
/** Drop inline HTML tags from evidence sent to the judge. */
parser.textRenderer.html = () => '';
/** Ignore images and their alternative text. */
parser.textRenderer.image = () => '';

/**
 * Keep distinct paragraphs and examples. Discard link destinations, badges
 * and terminal controls before indexing or sending excerpts to the judge.
 *
 * @param {string} markdown - Untrusted package README.
 * @returns {string[]} Up to 100 passages from the first 32,768 characters.
 */
function passages(markdown) {
  const paragraphs = new Set();
  const blocks = marked.lexer(markdown.slice(0, 32768));
  marked.walkTokens(blocks, token => {
    if (paragraphs.size >= 100) return;
    let text;
    if (token.type === 'code') {
      text = token.text;
    } else if ((token.type === 'paragraph' || token.type === 'text') && token.tokens) {
      if (token.tokens.every(part => part.type === 'link' || !part.raw.trim())) return;
      text = parser.parseInline(token.tokens, parser.textRenderer);
    } else return;
    const plain = field(text.replace(/https?:\/\/\S+/gi, ''), 32768);
    if (!plain || /^(?:[$>]\s*)?(?:npm|yarn|pnpm|bun)\s+(?:i|install|add)\b/i.test(plain)) return;
    for (const part of plain.match(/.{1,799}(?:\s|$)|.{800}/gu) ?? []) {
      paragraphs.add(part.trim());
      if (paragraphs.size === 100) break;
    }
  });
  return [...paragraphs];
}

/**
 * Prefer inline documentation. Try the release provider first and then any
 * matching repositories. A missing README must never exclude a candidate.
 *
 * @param {InspectionCandidate[]} sources - Distinct sources for one release.
 * @param {Record<string, ProviderSession>} contexts - Provider sessions for this search.
 * @param {AbortSignal | undefined} deadline - Shared deadline, omitted for full review.
 * @returns {Promise<string[]>} Clean passages from the first usable document.
 */
async function load(sources, contexts, deadline) {
  for (const item of sources) {
    if (!item.readme) continue;
    try {
      const parts = passages(item.readme);
      if (parts.length) return parts;
    } catch {
      contexts[item.provider].context.warn('Could not parse a README.');
    }
  }
  for (const item of sources) {
    const { provider, context, schedule } = contexts[item.provider];
    if (!provider.readme || deadline?.aborted) continue;
    try {
      const text = await schedule(() => {
        if (deadline?.aborted) return;
        const signal = deadline ?? AbortSignal.timeout(timeout);
        return provider.readme?.(item, { ...context, signal });
      });
      if (typeof text !== 'string' || !text.trim()) continue;
      const parts = passages(text);
      if (parts.length) return parts;
    } catch {
      context.warn(deadline?.aborted
        ? 'README review timed out. Use --readme-limit all to wait for each lookup.'
        : 'Some READMEs could not be read. Ranking may be incomplete.');
    }
  }
  return [];
}

/**
 * Use the shared request queue. A merged release uses one place in the budget,
 * regardless of the number of providers or queries that returned it.
 *
 * @param {Entry[]} pool - Unique candidates in review order.
 * @param {Map<Entry, InspectionCandidate[]>} sources - Release and alternative providers.
 * @param {Record<string, ProviderSession>} contexts - Active provider sessions.
 * @param {number | 'all' | undefined} limit - Optional cap or full review.
 * @returns {Promise<Map<Entry, string[]>>} Passages keyed by the original candidate.
 */
export async function readmes(pool, sources, contexts, limit) {
  const deadline = limit === 'all' ? undefined : AbortSignal.timeout(timeout);
  const selected = pool.filter(entry => sources.get(entry)?.some(item =>
    item.readme || contexts[item.provider].provider.readme
  )).slice(0, typeof limit === 'number' ? limit : undefined);
  const pages = await Promise.all(selected.map(entry =>
    load(/** @type {InspectionCandidate[]} */ (sources.get(entry)), contexts, deadline)
  ));
  return new Map(selected.map((entry, i) => [entry, pages[i]]));
}
