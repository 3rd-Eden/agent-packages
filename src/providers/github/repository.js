/** @file Canonical repository URLs and GitHub status checks for both package sources. */
/** @import { Inspection, ProviderContext } from '../../../index.js' */
/** @import { request } from '@octokit/request' */

import parseGit from 'git-url-parse';

// A repository denial alone does not mean that the whole API quota is empty.
const exhausted = Symbol('repository quota exhausted');

/** Guidance for a rate-limited inspection or search. */
export const rateLimitMessage = 'GitHub denied or limited requests. Check GITHUB_TOKEN or retry after the rate limit resets.';

/**
 * Resolve npm repository shorthand, SSH and HTTPS links to comparable URLs.
 *
 * @param {unknown} value - Repository link from a search hit or published manifest.
 * @returns {string | null} Repository URL without credentials, branch or package path.
 */
export function repositoryUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const { resource, owner, name } = parseGit(value.replace(/^github:/i, ''));
    return resource && owner && name ? `https://${resource}/${owner}/${name}` : null;
  } catch {
    return null;
  }
}

/**
 * Check the canonical repository flags once per provider and search. A redirected
 * repository may have a different owner from the published manifest.
 *
 * @param {string} repository - Normalized GitHub URL.
 * @param {ProviderContext} context - Cache for concurrent requests.
 * @param {typeof request} github - Octokit request function.
 * @returns {Promise<Inspection>} Repository status and any redirect or failure reason.
 */
export async function inspectRepository(repository, { cache }, github) {
  const [, , , owner, repo] = repository.split('/');
  const key = repository.toLowerCase();
  try {
    if (!cache.has(key)) {
      if (cache.has(exhausted)) return { status: 'unknown', reason: 'limited' };
      cache.set(key, github('GET /repos/{owner}/{repo}', {
        owner, repo, request: { signal: AbortSignal.timeout(6000) },
      }));
    }
    const response = /** @type {ReturnType<typeof request>} */ (cache.get(key));
    const { data } = await response;
    if (data.archived === true) return { status: 'archived' };
    if (data.disabled === true) return { status: 'disabled' };
    if (data.archived === false && data.disabled === false && data.full_name) {
      return { status: 'verified', repository: `https://github.com/${data.full_name}` };
    }
    return { status: 'unknown' };
  } catch (error) {
    const { status, response } = /** @type {{ status?: number, response?: { headers?: Record<string, string> } }} */ (error ?? {});
    if ((status === 403 || status === 429) && response?.headers?.['x-ratelimit-remaining'] === '0') {
      cache.set(exhausted, true);
    }
    return { status: 'unknown', reason: status === 403 || status === 429 ? 'limited' : 'unavailable' };
  }
}
