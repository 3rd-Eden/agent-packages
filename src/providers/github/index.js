/** @file Discover npm-compatible packages in public GitHub repositories. */
/** @import { Candidate, DiscoverOptions, SearchContext, SearchProvider } from '../../../index.js' */

import { request } from '@octokit/request';
import { remember } from './workspaces.js';
import { readFile, readManifest, usableRoot } from './manifest.js';
import { inspectRepository, rateLimitMessage } from './repository.js';

/** Bound manifest traffic separately from the GitHub search quota. */
const pageSize = 4;

/**
 * Translate an npm tag to a GitHub topic or search public repository text.
 * Registry-specific filters have no equivalent on GitHub.
 *
 * @param {string} term - Public phrase or tag without its prefix.
 * @param {boolean} keyword - Whether the term is a tag.
 * @returns {string | undefined} Repository query, if applicable.
 */
function query(term, keyword) {
  if (term.includes(':')) return;
  const text = keyword && /^[a-z0-9][a-z0-9-]*$/i.test(term)
    ? 'topic:' + term.toLowerCase()
    : `"${term.replaceAll('"', '')}" in:name,description,readme`;
  return text + ' is:public archived:false language:JavaScript language:TypeScript';
}

/**
 * Read each root manifest once per discovery run. Ignore repositories without
 * a package and preserve other hits when a GitHub request fails.
 *
 * @param {typeof request} github - Octokit request function.
 * @param {string} term - Search phrase or tag.
 * @param {SearchContext} context - Search budget and provider cache.
 * @returns {Promise<Candidate[]>} Packages in GitHub relevance order.
 */
async function search(github, term, { keyword, limit, cache, warn }) {
  const q = query(term, keyword);
  if (!q || cache.has('limited')) return [];
  const signal = AbortSignal.timeout(6000);
  const items = [];
  try {
    const { data } = await github('GET /search/repositories', {
      q, per_page: Math.min(pageSize, limit), request: { signal },
    });
    if (data.incomplete_results) warn('GitHub returned a partial search page.');
    for (const repo of data.items) {
      if (cache.has('limited') || signal.aborted) break;
      if (repo.private || repo.archived || repo.disabled || repo.fork) continue;
      const slug = repo.full_name;
      if (!/^[\w-]+\/[\w.-]+$/.test(slug)) continue;
      const id = slug.toLowerCase();
      if (!cache.has(id)) {
        const manifest = readManifest(github, slug, signal).catch(error => {
          if (error?.status === 403 || error?.status === 429) throw error;
          if (error?.status !== 404 && !(error instanceof SyntaxError)) {
            warn('Some repository manifests could not be read.');
          }
        });
        cache.set(id, manifest);
      }
      const pkg = /** @type {Record<string, any> | undefined} */ (await cache.get(id));
      remember(cache, github, slug, pkg, keyword ? 'keywords:' + term : term);
      if (!pkg || !usableRoot(pkg)) continue;
      items.push({
        id, name: pkg.name, version: slug, repository: 'https://github.com/' + slug,
        description: pkg.description || repo.description,
        keywords: [...new Set([...(Array.isArray(pkg.keywords) ? pkg.keywords : []), ...(repo.topics ?? [])])],
      });
    }
  } catch (error) {
    const status = /** @type {{ status?: number }} */ (error)?.status;
    if (status !== 403 && status !== 429) throw error;
    warn(rateLimitMessage);
    cache.set('limited', true);
  }
  return items;
}

/**
 * Search GitHub for package roots that npm can address by owner and repository.
 *
 * @param {Pick<DiscoverOptions, 'github'>} [options] - Custom Octokit request function.
 * @returns {SearchProvider} An online provider for Git dependencies.
 * @example
 * const providers = [npmProvider(), githubProvider()];
 */
export function githubProvider({ github = request } = {}) {
  return {
    id: 'github', source: 'github', mergeWith: 'npm', rateLimitMessage,
    /** @type {SearchProvider['search']} */
    search: (term, context) => search(github, term, context),
    /** Read the package README from the same default branch as the package manifest. */
    async readme(item, { cache, offline, signal, warn }) {
      if (offline || cache.has('limited')) return;
      const [slug, directory] = item.id.split('#');
      const [owner, repo] = slug.split('/');
      try {
        if (directory) return await readFile(github, slug, directory + '/README.md', signal);
        const { data } = await github('GET /repos/{owner}/{repo}/readme', {
          owner, repo, request: { signal },
        });
        if (data.encoding === 'base64' && data.content) return Buffer.from(data.content, 'base64').toString('utf8');
      } catch (error) {
        const status = /** @type {{ status?: number }} */ (error)?.status;
        if (status === 404) return;
        if (status !== 403 && status !== 429) throw error;
        cache.set('limited', true);
        warn(rateLimitMessage);
      }
    },
    /** Recheck repository status before presenting a Git dependency. */
    async inspect(item, context) {
      const pkg = /** @type {Record<string, any>} */ (await context.cache.get(item.id));
      const status = await inspectRepository(/** @type {string} */ (item.repository), context, github);
      return { ...status, node: pkg.engines?.node };
    },
  };
}
