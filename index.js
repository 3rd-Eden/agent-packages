/** @file Public entry point for package discovery. */
/** @import { DiscoverOptions, SearchReport } from './index.js' */

import { defaultLimit, intentQuery, plan } from './src/queries.js';
import { hasFM, suggest } from './src/ai.js';
import { collect } from './src/search.js';
import { rank } from './src/rank.js';
import { rerank } from './src/judge.js';
import { verify } from './src/verify.js';
import { npmProvider } from './src/providers/npm/index.js';
import { githubProvider } from './src/providers/github/index.js';

export { githubProvider, npmProvider };
export { fmJudge } from './src/judge.js';

/**
 * Search all providers, combine their rankings and ask each source to inspect its hits.
 *
 * @param {readonly string[]} queries - One to eight public terms of up to 180 characters each.
 * @param {DiscoverOptions} [options] - Providers, preferences, judging and result filters.
 * @returns {Promise<SearchReport>} Ranked results, exclusions and public warnings.
 * @throws {TypeError} For invalid search terms, options or providers.
 * @throws {RangeError} For an invalid result limit or too many preferred owners.
 * @example
 * const report = await discover(['task queue', 'limit concurrency'], { limit: 3 });
 */
export async function discover(queries, options = {}) {
  const {
    github, providers = [npmProvider({ github }), githubProvider({ github })],
    limit = defaultLimit, enrich = true, readmeLimit = 'all',
    intent, verifiedOnly = false, offline = process.env.npm_config_offline === 'true',
  } = options;
  const input = plan(queries, options);
  const warnings = new Set();
  if (offline) warnings.add('Offline mode. Verification may be incomplete.');
  const enabled = options.ai !== false && process.env.AGENT_PACKAGES_AI !== 'off';
  const local = enabled && hasFM();
  const inactive = enabled ? 'unavailable' : 'off';
  const judge = options.judge ?? (local ? 'fm' : undefined);
  /** @type {Pick<SearchReport['ai'], 'expansion' | 'phrases'>} */
  const expansion = local && enrich && !offline
    ? await suggest(input, warnings)
    : { expansion: local ? 'skipped' : inactive, phrases: [] };
  const terms = [...input.terms, ...expansion.phrases];
  if (intent && options.expandIntent !== false && !offline) {
    terms.push(...intentQuery({ ...input, terms }, intent));
  }
  const search = await collect(providers, { ...input, terms }, { offline, enrich, warnings });
  const ranked = await rank(search, input, limit, readmeLimit, expansion.phrases, intent);
  const { ordered, status } = await rerank(ranked, { judge, intent: intent ?? input.original.join(' '), warnings });
  const report = await verify(ordered, search.contexts, { limit, verifiedOnly, offline, warnings });
  const outcome = typeof judge === 'function' ? 'custom' : judge ? status : inactive;
  return { queries: search.queries, ai: { ...expansion, judge: outcome }, ...report, warnings: [...warnings] };
}
