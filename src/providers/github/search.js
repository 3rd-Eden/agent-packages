/** @file Fetch public repositories and root manifests in one authenticated request. */
/** @import { request } from '@octokit/request' */
/** @import { SearchContext } from '../../../index.js' */

import { parseManifest } from './manifest.js';

const query = `query PackageRoots($q: String!, $first: Int!) {
  search(query: $q, type: REPOSITORY, first: $first) {
    nodes {
      ... on Repository {
        nameWithOwner isPrivate isArchived isDisabled isFork description
        repositoryTopics(first: 20) { nodes { topic { name } } }
        object(expression: "HEAD:package.json") { ... on Blob { text isTruncated } }
      }
    }
  }
}`;

/**
 * @typedef {object} Repository
 * @property {string} nameWithOwner
 * @property {boolean} isPrivate
 * @property {boolean} isArchived
 * @property {boolean} isDisabled
 * @property {boolean} isFork
 * @property {string | null} description
 * @property {{nodes: {topic: {name: string}}[]}} repositoryTopics
 * @property {{text?: string, isTruncated?: boolean} | null} object
 */

/**
 * Use REST for anonymous clients or after the GraphQL primary quota runs out.
 * Never retry a secondary limit or an access denial on another endpoint.
 *
 * @param {typeof request} github - Configured Octokit client.
 * @param {string} q - Public repository query.
 * @param {number} first - Maximum number of repositories.
 * @param {SearchContext} context - Per-search cache and diagnostics.
 * @param {AbortSignal} signal - Shared deadline for this page.
 */
export async function repositories(github, q, first, { cache, warn }, signal) {
  if (github.endpoint?.DEFAULTS?.headers?.authorization && !cache.has('graphqlExhausted')) {
    const { data, headers } = await github('POST /graphql', {
      query, variables: { q, first }, request: { signal },
    });
    const exhausted = headers['x-ratelimit-remaining'] === '0';
    if (exhausted) cache.set('graphqlExhausted', true);
    /** @type {{type?: string}[]} */
    const errors = data.errors ?? [];
    const limited = errors.some(error => error.type === 'RATE_LIMITED');
    if (errors.some(error => error.type === 'FORBIDDEN')) throw Object.assign(new Error(), { status: 403 });
    if (headers['retry-after'] || (limited && !exhausted)) throw Object.assign(new Error(), { status: 429 });
    if (data.data?.search?.nodes) {
      if (errors.length) warn('GitHub returned a partial search page.');
      /** @type {(Repository | null)[]} */
      const nodes = data.data.search.nodes;
      return nodes.flatMap(repo => {
        if (!repo?.nameWithOwner || repo.isPrivate !== false || repo.isArchived || repo.isDisabled || repo.isFork) return [];
        const id = repo.nameWithOwner.toLowerCase();
        if (!cache.has(id) && typeof repo.object?.text === 'string' && !repo.object.isTruncated) {
          try {
            cache.set(id, parseManifest(repo.object.text));
          } catch {
            cache.set(id, undefined);
          }
        } else if (!cache.has(id) && repo.object === null && !errors.length) {
          cache.set(id, undefined);
        }
        return [{
          full_name: repo.nameWithOwner, description: repo.description,
          topics: repo.repositoryTopics?.nodes?.flatMap(entry => entry?.topic?.name ?? []) ?? [],
        }];
      });
    }
    if (!limited) throw new Error('GitHub returned no repository page.');
  }

  const { data } = await github('GET /search/repositories', {
    q, per_page: first, request: { signal },
  });
  if (data.incomplete_results) warn('GitHub returned a partial search page.');
  return data.items.filter(repo => !repo.private && !repo.archived && !repo.disabled && !repo.fork);
}
