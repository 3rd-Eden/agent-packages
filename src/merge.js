/** @file Reconcile equivalent packages from providers that opt into a shared release source. */
/** @import { InspectionCandidate } from '../index.js' */
/** @import { Entry, Vote } from './rank.js' */
/** @import { Collection } from './search.js' */

/**
 * Match the declared package name and canonical repository together. A single
 * repository may contain many packages and many repositories can use one name.
 *
 * @param {string} provider - Provider responsible for the release.
 * @param {InspectionCandidate} item - Normalized hit with a repository URL.
 * @returns {string} Identity within this provider's package collection.
 */
function identity(provider, item) {
  return JSON.stringify([provider, item.name, item.repository?.toLowerCase()]);
}

/**
 * Keep the release identity, owners and inspection hook. Retain the original
 * hits so another provider can supply a README when the release lacks one.
 *
 * @param {Collection} collection - Search pages in provider order.
 * @returns {Map<InspectionCandidate, InspectionCandidate>} Shared hits mapped to their releases.
 */
function sharedReleases({ lists, contexts }) {
  const targets = new Set();
  for (const { provider } of Object.values(contexts)) {
    if (provider.mergeWith && contexts[provider.mergeWith]) targets.add(provider.mergeWith);
  }
  const shared = new Map();
  if (!targets.size) return shared;

  /** @type {Map<string, InspectionCandidate>} */
  const releases = new Map();
  for (const { items } of lists) {
    for (const item of items) {
      if (!item.repository || !targets.has(item.provider)) continue;
      const key = identity(item.provider, item);
      if (!releases.has(key)) releases.set(key, item);
    }
  }

  for (const { items } of lists) {
    for (const hit of items) {
      const target = contexts[hit.provider].provider.mergeWith;
      if (!target || !hit.repository) continue;
      const release = releases.get(identity(target, hit));
      if (release) shared.set(hit, release);
    }
  }
  return shared;
}

/**
 * Group hits by release while retaining their original positions and sources.
 * Keep independent providers separate even when their local IDs coincide.
 *
 * @param {Collection} collection - Candidate pages in provider order.
 * @param {string[]} prefer - Owner identities that can earn a promotion.
 * @returns {{candidates: Map<string, Entry>, sources: Map<Entry, InspectionCandidate[]>, votes: Vote[]}} Merged candidates and their public rankings.
 */
export function merge(collection, prefer) {
  const { queries, lists } = collection;
  const shared = sharedReleases(collection);
  /** @type {Map<Entry, InspectionCandidate[]>} */
  const sources = new Map();
  /** @type {Map<string, Entry>} */
  const candidates = new Map();
  const votes = [];
  for (const { term, items, source } of lists) {
    const index = term === undefined ? -1 : queries.indexOf(term);
    const page = new Set();
    for (const hit of items) {
      const item = shared.get(hit) ?? hit;
      const key = item.provider + ':' + item.id;
      let entry = candidates.get(key);
      if (!entry) {
        entry = { ...item, key, preferred: false, matches: [], sources: [] };
        candidates.set(key, entry);
        sources.set(entry, [item]);
      }
      const origins = /** @type {InspectionCandidate[]} */ (sources.get(entry));
      if (item !== hit && !origins.some(origin => origin.provider === hit.provider)) origins.push(hit);
      if (!entry.sources.includes(source)) entry.sources.push(source);
      entry.preferred ||= item.owners.some(owner => prefer.includes(owner));
      if (index >= 0) {
        if (!entry.matches.includes(index)) entry.matches.push(index);
        page.add(entry);
      }
    }
    if (index >= 0) votes.push({ index, items: [...page] });
  }
  return { candidates, sources, votes };
}
