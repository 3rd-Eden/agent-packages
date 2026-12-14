/** @file Resolve selected GitHub workspaces through the active npm provider. */
/** @import { request } from '@octokit/request' */
/** @import { ProviderContext } from '../../../index.js' */
/** @import { ProviderSession } from '../../search.js' */

import { posix } from 'node:path';
import { parse } from 'yaml';
import { stemmer } from 'stemmer';
import validate from 'validate-npm-package-name';
import { search as npmSearch, workspaceRelease } from '../npm/index.js';
import { readFile, readManifest } from './manifest.js';
import { rateLimitMessage } from './repository.js';

/**
 * @typedef {object} Repository
 * @property {typeof request} github - Configured client.
 * @property {string} slug - Owner and repository.
 * @property {Set<string>} terms - Queries that found this repository.
 * @property {unknown} patterns - Workspace declarations from package.json.
 */

const repositories = Symbol('repositories');

/**
 * Remember the queries that found each root, including private workspace roots.
 *
 * @param {ProviderContext['cache']} cache - GitHub cache for this search.
 * @param {typeof request} github - Configured client.
 * @param {string} slug - Owner and repository.
 * @param {Record<string, any> | undefined} pkg - Root manifest, if present.
 * @param {string} term - Public query.
 */
export function remember(cache, github, slug, pkg, term) {
  if (!cache.has(repositories)) cache.set(repositories, new Map());
  const repos = /** @type {Map<string, Repository>} */ (cache.get(repositories));
  const key = slug.toLowerCase();
  if (!repos.has(key)) {
    const patterns = pkg?.workspaces?.packages ?? pkg?.workspaces;
    if (!patterns && !pkg?.private && !pkg?.devDependencies?.lerna && !pkg?.pnpm &&
        !/^pnpm@/.test(pkg?.packageManager) && !pkg?.dependencies?.lerna) return;
    repos.set(key, { github, slug, terms: new Set(), patterns });
  }
  repos.get(key)?.terms.add(term);
}

/**
 * Match package directories to bounded workspace patterns. Do not expand
 * arbitrary nested brace expressions from public repository files.
 *
 * @param {string[]} files - Repository paths.
 * @param {unknown} patterns - Workspace declarations.
 * @returns {string[]} Directories containing declared workspaces.
 */
function directories(files, patterns) {
  if (!Array.isArray(patterns)) return [];
  const globs = patterns.filter(p => typeof p === 'string' && /^!?[\w@./*?~-]{1,160}$/.test(p));
  if (globs.length !== patterns.length || globs.length > 64) return [];
  const include = globs.filter(p => !p.startsWith('!'));
  const exclude = globs.filter(p => p.startsWith('!')).map(p => p.slice(1));
  return files.filter(file => file.endsWith('/package.json')).map(file => posix.dirname(file)).filter(dir => {
    if (!/^[\w@./~-]{1,256}$/.test(dir) || dir.split('/').some(s => !s || ['.', '..', 'node_modules'].includes(s))) return false;
    /** @param {string} pattern - Relative directory glob. */
    const matches = pattern => posix.matchesGlob(dir, pattern.replace(/^\.\//, '').replace(/\/$/, ''));
    return include.some(matches) && !exclude.some(matches);
  });
}

/**
 * Read one tree per repository. Only fetch configuration files in the tree.
 *
 * @param {Repository} repo - Repository found by GitHub.
 * @param {AbortSignal} signal - Shared deadline.
 * @param {ProviderContext} context - GitHub warning and rate limit state.
 * @returns {Promise<string[]>} Workspace directories.
 */
async function tree(repo, signal, context) {
  const { github, slug } = repo;
  const [owner, name] = slug.split('/');
  const { data } = await github('GET /repos/{owner}/{repo}/git/trees/{tree_sha}', {
    owner, repo: name, tree_sha: 'HEAD', recursive: '1', request: { signal },
  });
  if (data.truncated) context.warn('GitHub returned a partial workspace tree.');
  const files = data.tree.flatMap(item => item.type === 'blob' && item.mode !== '120000' && item.path ? [item.path] : []);
  let patterns = repo.patterns;
  if (files.includes('pnpm-workspace.yaml')) {
    const text = await readFile(github, slug, 'pnpm-workspace.yaml', signal);
    const config = text && parse(text, { maxAliasCount: 0 });
    patterns = config?.packages ?? patterns ?? ['**'];
  } else if (!patterns && files.includes('lerna.json')) {
    const text = await readFile(github, slug, 'lerna.json', signal);
    if (text) patterns = JSON.parse(text)?.packages ?? ['packages/*'];
  }
  return directories(files, patterns);
}

/**
 * Isolate failed GitHub requests and stop further lookups after a rate limit.
 *
 * @param {unknown} error - Failed lookup.
 * @param {ProviderContext} context - GitHub session.
 */
function failed(error, { cache, warn }) {
  const status = /** @type {{status?: number}} */ (error)?.status;
  if (status === 403 || status === 429) {
    cache.set('limited', true);
    warn(rateLimitMessage);
  } else if (status !== 404) warn('Some repository workspaces could not be read.');
}

/**
 * Require the child to support each query word. A shared scope can supply
 * context, but at least one word must describe the individual package.
 *
 * @param {Set<string>} terms - Queries that found the repository.
 * @param {Record<string, any>} pkg - Child manifest.
 * @returns {Set<string>} Queries that also match this package.
 */
function matchingTerms(terms, pkg) {
  const [name, scope = ''] = pkg.name.split('/').reverse();
  const tags = Array.isArray(pkg.keywords) ? pkg.keywords.filter(tag => typeof tag === 'string') : [];
  /** @param {string} text - Public metadata or a search phrase. */
  const words = text => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stemmer);
  const local = words([name, typeof pkg.description === 'string' ? pkg.description : '', ...tags].join(' '));
  const shared = new Set(words(scope));
  /** @param {string} word - Normalized query word. */
  const match = word => local.some(token => token === word || (word.length >= 4 && token.startsWith(word)));
  return new Set([...terms].filter(term => {
    if (term.startsWith('keywords:')) return tags.some(tag => tag.toLowerCase() === term.slice(9).toLowerCase());
    const query = words(term);
    return query.some(match) && query.every(word => shared.has(word) || match(word));
  }));
}

/**
 * Share a deadline and the request queue across all workspace probes.
 * Prioritize paths matching the search terms.
 *
 * @param {Record<string, ProviderSession>} contexts - Active providers.
 */
export async function workspaceHits({ github, npm }) {
  const repos = /** @type {Map<string, Repository> | undefined} */ (github?.context.cache.get(repositories));
  if (!repos || github.provider.mergeWith !== 'npm' || npm?.provider.search !== npmSearch || github.context.cache.has('limited')) return [];
  const { context, schedule } = github;
  const signal = AbortSignal.timeout(6000);
  const roots = [...repos.values()].slice(0, 4);
  const paths = await Promise.all(roots.map(repo => schedule(async () => {
    if (signal.aborted || context.cache.has('limited')) return [];
    const dirs = await tree(repo, signal, context).catch(error => {
      failed(error, context);
      return [];
    });
    const words = new Set([...repo.terms].join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    return dirs.map(directory => {
      const score = directory.toLowerCase().split(/[^a-z0-9]+/).filter(word => words.has(word)).length;
      return { repo, directory, score };
    }).sort((a, b) => b.score - a.score).slice(0, 6);
  })));
  const selected = paths.flat().sort((a, b) => b.score - a.score).slice(0, 12);
  const results = await Promise.all(selected.map(({ repo, directory }) => schedule(async () => {
    if (signal.aborted || context.cache.has('limited')) return;
    const { slug } = repo;
    const pkg = await readManifest(repo.github, slug, signal, directory + '/package.json')
      .catch(error => failed(error, context));
    if (!pkg || pkg.private || !validate(pkg.name).validForNewPackages || !/^(?:@[\w.-]+\/)?[\w~-][\w.~-]*$/.test(pkg.name)) return;
    const terms = matchingTerms(repo.terms, pkg);
    if (!terms.size) return;
    const item = await workspaceRelease(pkg.name, slug, directory, npm.context, signal).catch(() => undefined);
    if (item) return { slug, directory, terms, item: { ...item, description: item.description || pkg.description } };
  })));
  return results.filter(hit => hit !== undefined);
}
