/** @file Adapt npm search and maintainer catalogs to the shared provider contract. */
/** @import { Candidate, DiscoverOptions, ProviderContext, SearchContext, SearchProvider } from '../../../index.js' */
/** @import { RegistryHit } from './registry.js' */

import { request } from '@octokit/request';
import { rateLimitMessage, repositoryUrl } from '../github/repository.js';
import { searchPage, view } from './registry.js';
import { inspect } from './inspect.js';

/** @typedef {Candidate & { id: string, version: string, owners: string[] }} Release A concrete npm release. */

/** Maximum records per owner search page. */
const pageSize = 250;

/**
 * Convert an npm hit into a candidate with a concrete release for npm view.
 *
 * @param {RegistryHit} pkg - Untrusted record from npm search.
 * @returns {Release | undefined} Candidate with owners, or undefined for an invalid release.
 */
function release(pkg) {
  if (typeof pkg?.name !== 'string' || !/^(?:@[\w.-]+\/)?[\w~-][\w.~-]*$/.test(pkg.name) ||
      typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(pkg.version)) return;
  const { name, version, description, keywords, maintainers } = pkg;
  const owners = Array.isArray(maintainers)
    ? maintainers.flatMap(m => typeof m?.username === 'string' ? [m.username.toLowerCase()] : [])
    : [];
  if (name.startsWith('@')) owners.push(name.split('/')[0].toLowerCase());
  return {
    id: name, name, version, description, owners, repository: repositoryUrl(pkg.links?.repository),
    keywords: typeof keywords === 'string' ? [keywords] : keywords,
  };
}

/**
 * Translate tag searches to npm syntax and preserve the registry order.
 *
 * @param {string} term - Plain phrase or tag.
 * @param {SearchContext} context - Page size, tag flag and provider state.
 * @returns {Promise<Candidate[]>} Matching npm releases.
 */
export async function search(term, context) {
  const query = context.keyword ? 'keywords:' + term : term;
  const page = await searchPage(query, context);
  return page.map(release).filter(pkg => pkg !== undefined);
}

/**
 * Check ownership on every hit. A scope search can also match unrelated packages.
 *
 * @param {string} identity - Lowercase maintainer name or scope such as "@team".
 * @param {ProviderContext} context - Provider state and warning handler.
 * @returns {Promise<Candidate[]>} Unique releases from up to four maintainer pages or one scope page.
 */
async function catalog(identity, context) {
  const scope = identity.startsWith('@');
  const term = scope ? identity : 'maintainer:' + identity;
  const packages = new Map();
  const pages = scope ? 1 : 4;
  for (let i = 0; i < pages; i++) {
    const page = await searchPage(term, { ...context, limit: pageSize, from: i * pageSize }).catch(() => null);
    if (!Array.isArray(page)) {
      context.warn('Incomplete package search for ' + identity + '. Check registry access or the offline cache.');
      break;
    }
    const previous = packages.size;
    for (const raw of page) {
      const pkg = release(raw);
      if (pkg?.owners.includes(identity)) packages.set(pkg.id, pkg);
    }
    if (page.length < pageSize) break;
    if (previous === packages.size || i + 1 === pages) {
      context.warn('The search limit may omit packages from ' + identity + '.');
      break;
    }
  }
  return [...packages.values()];
}

/**
 * Create an npm provider with GitHub repository checks.
 *
 * @param {Pick<DiscoverOptions, 'github'>} [options] - Custom Octokit request function.
 * @returns {SearchProvider} An adapter for the installed npm client.
 * @example
 * const providers = [npmProvider(), localDirectory];
 */
export function npmProvider({ github = request } = {}) {
  return {
    id: 'npm', source: 'registry', supportsOffline: true, search, catalog,
    rateLimitMessage,
    /** Request the registry README together with the fields needed for inspection. */
    async readme(item, context) {
      const release = await view(item.name, /** @type {string} */ (item.version), context, context.signal);
      return release.readme;
    },
    /** @type {SearchProvider['inspect']} */
    inspect: (item, context) => inspect(item, context, github),
  };
}

/**
 * Resolve a workspace name against npm. A public repository can declare
 * someone else's package, so check the release before associating the two.
 *
 * @param {string} name - Validated package name.
 * @param {string} slug - Owner and repository from GitHub.
 * @param {string} directory - Directory in the GitHub tree.
 * @param {ProviderContext} context - Registry cache for this search.
 * @param {AbortSignal} signal - Deadline for workspace lookups.
 * @returns {Promise<Release | undefined>} Release from the same repository.
 */
export async function workspaceRelease(name, slug, directory, context, signal) {
  const pkg = await view(name, 'latest', context, signal);
  const repo = typeof pkg.repository === 'string' ? { url: pkg.repository } : pkg.repository;
  if (repositoryUrl(repo?.url)?.toLowerCase() !== 'https://github.com/' + slug.toLowerCase()) return;
  if (repo?.directory && repo.directory.replace(/^\.\//, '').replace(/\/$/, '') !== directory) return;
  const maintainers = Array.isArray(pkg.maintainers)
    ? pkg.maintainers.flatMap(value => typeof value === 'string' ? [{ username: value.split(' ')[0] }] : [])
    : [];
  const item = release({ ...pkg, maintainers, links: { repository: repo?.url } });
  if (!item) return;
  context.cache.set('release:' + name + '@' + item.version, { ...pkg, repository: { ...repo, directory } });
  return item;
}
