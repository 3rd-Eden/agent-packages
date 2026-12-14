/** @file Verify finalists with their original provider and apply result filters. */
/** @import { Exclusion, Inspection, SearchReport, SearchResult } from '../index.js' */
/** @import { Entry } from './rank.js' */
/** @import { ProviderSession } from './search.js' */

import { field } from './text.js';

/** Recognized responses from the provider inspection hook. */
const statuses = new Set(['verified', 'unknown', 'deprecated', 'archived', 'disabled', 'unavailable']);

/**
 * Inspect a finalist without exposing provider exceptions in the report.
 *
 * @param {Entry} item - Ranked hit to verify.
 * @param {ProviderSession} session - Session that supplied the hit.
 * @returns {Promise<SearchResult | Exclusion>} Report entry or exclusion with a reason.
 */
async function check(item, { provider, context }) {
  const { id, name, version, preferred, source, sources, matches } = item;
  const identity = { provider: provider.id, id, name, version };
  /** @type {Inspection | null} */
  let info = { status: 'unknown' };
  if (provider.inspect) {
    try {
      info = await provider.inspect(item, context);
    } catch {
      info = null;
    }
  }
  if (!info || !statuses.has(info.status)) {
    context.warn('Missing metadata for ' + name + '.');
    return { ...identity, status: 'metadata-unavailable' };
  }
  const { status } = info;
  if (status !== 'verified' && status !== 'unknown') return { ...identity, status };
  return {
    ...identity, preferred, source, sources, matches, status, description: field(item.description, 100),
    ...(item.evidence && { evidence: item.evidence }),
    url: field(info.url ?? item.url, 1000),
    repository: field(info.repository === undefined ? item.repository : info.repository, 500),
    node: field(info.node, 100), directory: field(info.directory, 160),
    ...(info.reason && { reason: field(info.reason, 60) }),
  };
}

/**
 * A repository redirect can reveal a shared release only after inspection.
 * Preserve its first position and prefer the declared release provider.
 *
 * @param {SearchResult[]} results - Verified candidates in rank order.
 * @param {SearchResult} hit - Newly verified candidate.
 * @param {Record<string, ProviderSession>} contexts - Provider merge preferences.
 * @returns {void} Updates the verified shortlist.
 */
function addVerified(results, hit, contexts) {
  const target = contexts[hit.provider].provider.mergeWith;
  const index = results.findIndex(item => item.name === hit.name && item.repository &&
    item.repository.toLowerCase() === hit.repository?.toLowerCase() &&
    (item.provider === target || contexts[item.provider].provider.mergeWith === hit.provider));
  if (index < 0) {
    results.push(hit);
    return;
  }
  const previous = results[index];
  const release = previous.provider === target ? previous : hit;
  results[index] = {
    ...release,
    sources: [...new Set([...previous.sources, ...hit.sources])],
    matches: [...new Set([...previous.matches, ...hit.matches])].sort((a, b) => a - b),
    evidence: release.evidence ?? previous.evidence ?? hit.evidence,
  };
}

/**
 * Check at most two batches. Verified hits come first, preserving rank within each group.
 *
 * @param {Entry[]} ordered - Hits in final rank order.
 * @param {Record<string, ProviderSession>} contexts - Sessions keyed by provider ID.
 * @param {{ limit: number, verifiedOnly: boolean, offline: boolean, warnings: Set<string> }} options - Result filters.
 * @returns {Promise<Pick<SearchReport, 'results' | 'excluded'>>} Shortlist and inspection failures.
 */
export async function verify(ordered, contexts, { limit, verifiedOnly, offline, warnings }) {
  /** @type {SearchResult[]} */
  const verified = [];
  const unknown = [];
  /** @type {Exclusion[]} */
  const excluded = [];
  for (let i = 0; i < Math.min(ordered.length, limit * 2) && verified.length < limit; i += limit) {
    const batch = ordered.slice(i, i + limit);
    const results = await Promise.all(batch.map(item => {
      const session = contexts[item.provider];
      return session.schedule(() => check(item, session));
    }));
    for (const result of results) {
      if (!('matches' in result)) excluded.push(result);
      else if (result.status === 'verified') addVerified(verified, result, contexts);
      else unknown.push(result);
    }
    if (offline && !verifiedOnly && verified.length + unknown.length >= limit) break;
  }
  const pending = verifiedOnly ? unknown : unknown.slice(0, Math.max(0, limit - verified.length));
  if (verifiedOnly) {
    for (const { provider, id, name, version } of pending) {
      excluded.push({ provider, id, name, version, status: 'unknown' });
    }
  }
  if (pending.length && !offline) {
    warnings.add('Check unverified results for ' + pending.map(item => item.name).join(', ') + '.');
    for (const item of pending) {
      const { provider, context } = contexts[item.provider];
      if (item.reason === 'limited' && provider.rateLimitMessage) context.warn(provider.rateLimitMessage);
    }
  }
  return { results: verifiedOnly ? verified.slice(0, limit) : [...verified, ...pending].slice(0, limit), excluded };
}
