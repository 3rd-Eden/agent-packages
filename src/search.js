/** @file Collect search results without sharing terms or caches between providers. */
/** @import { LimitFunction } from 'p-limit' */
/** @import { Candidate, InspectionCandidate, ProviderContext, SearchProvider, SearchDiagnostic, SearchStats } from '../index.js' */
/** @import { SearchPlan } from './queries.js' */

import pLimit from 'p-limit';
import { search as npmSearch } from './providers/npm/index.js';
import { registryContexts } from './providers/npm/registry.js';
import { workspaceHits } from './providers/github/workspaces.js';
import { alternatives, completions } from './expand.js';
import { field } from './text.js';
import { maxLimit, popularTags, queryLimit } from './queries.js';

/**
 * @typedef {object} ProviderSession
 * @property {ProviderContext['warn']} warn - Public warning for an issue already in diagnostics.
 * @property {SearchStats} stats
 * @property {SearchDiagnostic[]} diagnostics
 * @property {SearchProvider} provider - Adapter responsible for these results.
 * @property {ProviderContext} context - State shared by that provider's hooks.
 * @property {LimitFunction} scheduleReadme - Separate queue for direct registry reads.
 * @property {LimitFunction} schedule - Request queue shared by all providers.
 */

/**
 * @typedef {object} Page
 * @property {string} source - Original source before merging equivalent hits.
 * @property {string} [term] - Public search term. Owner catalogs omit this field.
 * @property {InspectionCandidate[]} items - Hits in provider order.
 */

/**
 * @typedef {object} Collection
 * @property {SearchStats} stats
 * @property {SearchDiagnostic[]} diagnostics
 * @property {string[]} queries - Distinct public queries across providers.
 * @property {Page[]} lists - Ordered pages for rank fusion.
 * @property {Record<string, ProviderSession>} contexts - Sessions for the inspection step.
 */

/**
 * Drop non-string entries from an external list.
 *
 * @param {unknown} values - Tags or owners from a provider.
 * @returns {string[]} Usable entries in provider order.
 */
function strings(values) {
  return Array.isArray(values) ? values.filter(value => typeof value === 'string') : [];
}

/**
 * Normalize a provider hit without changing the identity or version to inspect.
 *
 * @param {Candidate} record - Raw provider hit.
 * @param {string} provider - Provider ID.
 * @param {string} source - Public search or catalog label.
 * @returns {InspectionCandidate | undefined} A usable candidate, if the identity is valid.
 */
function candidate(record, provider, source) {
  const name = field(record?.name, 214);
  const id = record?.id ?? record?.name;
  if (!name || typeof id !== 'string' || !id.trim() || id.length > 512 || /[\p{Cc}\p{Cf}]/u.test(id)) return;
  const version = field(record.version, 512);
  if (record.version != null && (!version || version !== record.version)) return;
  return {
    id, name, provider, source, version,
    readme: typeof record.readme === 'string' ? record.readme : null,
    description: field(record.description, 500), url: field(record.url, 1000),
    repository: field(record.repository, 500),
    keywords: strings(record.keywords), owners: strings(record.owners).map(s => s.toLowerCase()),
  };
}

/**
 * Run one provider hook and keep failures local to its page.
 *
 * @param {ProviderSession} session - Provider and request queue.
 * @param {string} term - Public term or preferred identity.
 * @param {number} [index] - Query position. Omit for an owner catalog.
 * @returns {Promise<Page>} Normalized hits or an empty page on failure.
 */
async function read({ provider, context, schedule, diagnostics, stats, warn: notify }, term, index) {
  const catalog = index === undefined;
  const label = catalog ? 'Catalog for ' + term : 'Search ' + (index + 1);
  const source = catalog ? 'catalog' : provider.source ?? 'search';
  /** @type {Page} */
  const page = { source, term: catalog ? undefined : term, items: [] };
  const keyword = /^keywords:([^\s:]+)$/i.exec(term);
  const target = { provider: provider.id, ...(catalog ? { owner: term } : { query: term }) };
  if (catalog) stats.catalogs++;
  else stats.searches++;
  // A provider can report a partial page without rejecting the search.
  /** @param {string} message */
  function warn(message) {
    diagnostics.push({ ...target, code: 'PROVIDER_WARNING', retryable: true });
    notify(message);
  }
  const records = await schedule(() => catalog
    ? provider.catalog?.(term, { ...context, warn })
    : provider.search(keyword?.[1] ?? term, { ...context, warn, keyword: !!keyword, limit: maxLimit })
  ).catch(() => null);

  if (!Array.isArray(records)) {
    diagnostics.push({ ...target, code: catalog ? 'CATALOG_FAILED' : 'SEARCH_FAILED', retryable: true });
    notify(label + ' failed. Results may be incomplete.');
    return page;
  }
  let invalid = false;
  for (const record of catalog ? records : records.slice(0, maxLimit)) {
    const item = candidate(record, provider.id, source);
    if (!item) invalid = true;
    else if (!catalog || item.owners.includes(term)) page.items.push(item);
  }
  if (invalid) {
    notify(label + ' returned invalid records.');
    diagnostics.push({ ...target, code: 'INVALID_RECORD', retryable: false });
  }
  return page;
}

/**
 * Derive follow-up terms only from this provider's first public pages.
 *
 * @param {ProviderSession} session - Provider and request queue.
 * @param {SearchPlan} plan - Terms and preferred identities.
 * @param {boolean} enrich - Whether to search related phrases and tags.
 * @param {Promise<Map<string, string[]>>} native - Shared system completions.
 * @returns {Promise<Page[]>} Public pages followed by owner catalogs.
 */
async function searchProvider(session, { original, terms, prefer }, enrich, native) {
  const { provider, context } = session;
  if (context.offline && !provider.supportsOffline) {
    session.diagnostics.push({ code: 'PROVIDER_SKIPPED', provider: provider.id, retryable: false });
    session.warn('Skipped in offline mode.');
    return [];
  }
  const [pages, catalogs] = await Promise.all([
    Promise.all(terms.map((term, i) => read(session, term, i))),
    provider.catalog ? Promise.all(prefer.map(owner => read(session, owner))) : [],
  ]);
  const remaining = queryLimit - terms.length;
  if (enrich && remaining && original.some(q => !q.includes(':'))) {
    const phrases = alternatives(pages, original, terms, await native).slice(0, 3);
    const tags = popularTags(pages.flatMap(page => page.items), terms).slice(0, 2).map(tag => 'keywords:' + tag);
    const followups = [...phrases, ...tags].slice(0, remaining);
    const extra = await Promise.all(followups.map((term, i) => read(session, term, terms.length + i)));
    pages.push(...extra);
  }
  return [...pages, ...catalogs];
}

/**
 * Validate all providers before sending a query. Preserve input order across concurrent calls.
 *
 * @param {readonly SearchProvider[]} providers - Providers in tie-breaking order.
 * @param {SearchPlan} plan - Validated search terms and owners.
 * @param {{ offline: boolean, enrich: boolean, warnings: Set<string> }} options - Shared search controls.
 * @returns {Promise<Collection>} Results and provider sessions for this search.
 * @throws {TypeError} For missing, duplicate or invalid providers.
 */
export async function collect(providers, plan, { offline, enrich, warnings }) {
  if (!Array.isArray(providers) || !providers.length) throw new TypeError('Supply at least one search provider.');
  /** @type {Record<string, ProviderSession>} */
  const contexts = Object.create(null);
  /** @type {SearchDiagnostic[]} */
  const diagnostics = [];
  const stats = { searches: 0, catalogs: 0, documentRequests: 0, candidates: 0, checked: 0, inspections: 0 };
  const schedule = pLimit(4);
  for (const provider of providers) {
    const id = provider?.id;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || contexts[id] ||
        typeof provider.search !== 'function' ||
        ['catalog', 'readme', 'inspect'].some(hook => provider[hook] !== undefined && typeof provider[hook] !== 'function')) {
      throw new TypeError('Each provider needs a unique lowercase id, search() and valid optional hooks.');
    }
    /** @param {string} message - Public warning from this provider. */
    function warn(message) {
      warnings.add(id + ': ' + field(message, 400));
    }
    const context = {
      offline,
      cache: new Map(),
      /**
       * Record partial work outside individual searches, including workspace and README lookups.
       * @param {string} message - Warning from the provider.
       * @returns {void}
       */
      warn(message) {
        const code = message === provider.rateLimitMessage ? 'RATE_LIMITED' : 'PROVIDER_WARNING';
        if (!diagnostics.some(issue => issue.provider === id && issue.code === code && !issue.query && !issue.owner)) {
          diagnostics.push({ code, provider: id, retryable: true });
        }
        warn(message);
      },
    };
    const scheduleReadme = provider.search === npmSearch ? pLimit(12) : schedule;
    contexts[id] = { provider, context, schedule, scheduleReadme, diagnostics, stats, warn };
  }
  const native = enrich && !offline && plan.terms.length < queryLimit
    ? completions(plan.original) : Promise.resolve(new Map());
  const batches = await Promise.all(Object.values(contexts).map(async session => {
    if (session.provider.search !== npmSearch) return searchProvider(session, plan, enrich, native);
    const registries = await registryContexts(session.context).catch(() => {
      diagnostics.push({ code: 'REGISTRY_CONFIG', provider: session.provider.id, retryable: false });
      session.warn('Could not load npm registry settings. Check your npm configuration.');
      return [];
    });
    const pages = await Promise.all(registries.map(context =>
      searchProvider({ ...session, context }, plan, enrich, native)));
    return pages.flat();
  }));
  // A workspace contributes one GitHub vote per matching query. The npm
  // release supplies metadata and verification without an extra vote.
  const github = batches[providers.findIndex(provider => provider.id === 'github')];
  const npm = batches[providers.findIndex(provider => provider.id === 'npm')];
  /** @type {Page} */
  const releases = { source: 'registry', items: [] };
  for (const { slug, directory, terms, item } of await workspaceHits(contexts)) {
    const release = candidate(item, 'npm', 'registry');
    const child = candidate({ ...item, id: slug + '#' + directory }, 'github', 'github');
    if (!release || !child) continue;
    releases.items.push(release);
    for (const page of github) {
      if (page.term && terms.has(page.term)) page.items.push(child);
    }
  }
  if (releases.items.length) npm.unshift(releases);
  const lists = batches.flat();
  const queries = [...new Set([...plan.terms, ...lists.map(page => page.term).filter(term => term !== undefined)])];
  return { queries, lists, contexts, diagnostics, stats };
}
