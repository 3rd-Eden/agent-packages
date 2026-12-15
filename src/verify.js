/** @file Verify finalists with their original provider and apply result filters. */
/** @import { Exclusion, Inspection, SearchReport, SearchResult } from '../index.js' */
/** @import { Entry } from './rank.js' */
/** @import { ProviderSession, Collection } from './search.js' */

import { field } from './text.js';
import { search as npmSearch } from './providers/npm/index.js';

/** Recognized responses from the provider inspection hook. */
const statuses = new Set(['verified', 'unknown', 'deprecated', 'archived', 'disabled', 'unavailable']);

/**
 * Inspect a finalist without exposing provider exceptions in the report.
 *
 * @param {Entry} item - Ranked hit to verify.
 * @param {ProviderSession} session - Session that supplied the hit.
 * @returns {Promise<SearchResult | Exclusion>} Report entry or exclusion with a reason.
 */
async function check(item, { provider, context, stats, diagnostics, warn }) {
  const { id, name, version, preferred, source, sources, matches } = item;
  const identity = { provider: provider.id, id, name, version };
  /** @type {Inspection | null} */
  let info = { status: 'unknown' };
  if (provider.inspect) {
    try {
      stats.inspections++;
      info = await provider.inspect(item, context);
    } catch {
      info = null;
    }
  }
  if (!info || !statuses.has(info.status)) {
    diagnostics.push({ code: 'INSPECTION_FAILED', provider: provider.id, name, retryable: true });
    warn('Missing metadata for ' + name + '.');
    return { ...identity, status: 'metadata-unavailable' };
  }
  const { status } = info;
  if (info.reason === 'limited') {
    // One rate limit can affect hundreds of candidates in the same report.
    if (!diagnostics.some(issue => issue.provider === provider.id && issue.code === 'RATE_LIMITED')) {
      diagnostics.push({ code: 'RATE_LIMITED', provider: provider.id, retryable: true });
    }
  } else if (info.reason === 'unavailable') {
    diagnostics.push({ code: 'INSPECTION_FAILED', provider: provider.id, name, retryable: true });
  }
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
 * Fill the shortlist in rank order, subject to a separate inspection budget. Verified hits come first, preserving rank within each group.
 *
 * @param {Entry[]} ordered - Hits in final rank order.
 * @param {Collection} search - Active providers and counters.
 * @param {{ limit: number, verifyLimit?: number | 'all', verifiedOnly: boolean, offline: boolean, warnings: Set<string> }} options - Result filters.
 * @returns {Promise<Pick<SearchReport, 'results' | 'excluded'>>} Shortlist and inspection failures.
 */
export async function verify(ordered, { contexts, diagnostics, stats }, { limit, verifyLimit, verifiedOnly, offline, warnings }) {
  stats.candidates = ordered.length;
  const budget = typeof verifyLimit === 'number' ? Math.min(verifyLimit, ordered.length) : ordered.length;
  /** @type {SearchResult[]} */
  const verified = [];
  const unknown = [];
  /** @type {Exclusion[]} */
  const excluded = [];
  while (stats.checked < budget && verified.length < limit) {
    const end = Math.min(budget, stats.checked + limit - verified.length);
    const batch = ordered.slice(stats.checked, end);
    stats.checked = end;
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
  const filled = verified.length + (offline && !verifiedOnly ? unknown.length : 0) >= limit;
  if (!filled && stats.checked < ordered.length) {
    diagnostics.push({ code: 'VERIFY_LIMIT', retryable: false });
    warnings.add('Verification limit reached. Increase the verification limit to check more candidates.');
  }
  if (offline && verifiedOnly && unknown.some(item => contexts[item.provider].provider.search === npmSearch)) {
    diagnostics.push({ code: 'OFFLINE_VERIFICATION', provider: 'npm', retryable: false });
    warnings.add('Offline npm results have unknown status. Search online or allow unverified results.');
  }
  const pending = verifiedOnly ? unknown : unknown.slice(0, Math.max(0, limit - verified.length));
  if (verifiedOnly) {
    for (const { provider, id, name, version } of pending) {
      excluded.push({ provider, id, name, version, status: 'unknown' });
    }
  }
  if (pending.length && !offline) {
    if (!verifiedOnly) warnings.add('Check unverified results for ' + pending.map(item => item.name).join(', ') + '.');
    for (const item of pending) {
      const { provider, warn } = contexts[item.provider];
      if (item.reason === 'limited' && provider.rateLimitMessage) warn(provider.rateLimitMessage);
    }
  }
  return { results: verifiedOnly ? verified.slice(0, limit) : [...verified, ...pending].slice(0, limit), excluded };
}
