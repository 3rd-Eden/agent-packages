/** @file Verify the published npm release and resolve its current GitHub repository. */
/** @import { Inspection, InspectionCandidate, ProviderContext } from '../../../index.js' */
/** @import { request } from '@octokit/request' */

import { inspectRepository, repositoryUrl } from '../github/repository.js';
import { field } from '../../text.js';
import { view } from './registry.js';

/**
 * Check the exact release before trusting its repository. Reuse an in-flight
 * GitHub request when several packages share the same repository.
 *
 * @param {InspectionCandidate} item - Release selected from npm search.
 * @param {ProviderContext} context - Offline flag and repository cache.
 * @param {typeof request} github - Octokit request function.
 * @returns {Promise<Inspection>} Release status, source location and Node.js requirements.
 */
export async function inspect(item, context, github) {
  // The npm adapter accepts only hits with a concrete version.
  const manifest = await view(item.name, /** @type {string} */ (item.version), context);
  if (manifest.deprecated) return { status: 'deprecated' };

  const repository = typeof manifest.repository === 'string' ? { url: manifest.repository } : manifest.repository;
  const url = repositoryUrl(repository?.url);
  const metadata = {
    node: field(manifest['engines.node'], 100),
    directory: field(repository?.directory, 160),
    repository: url,
  };
  if (context.offline || !url || !/^https:\/\/github\.com\//i.test(url)) {
    return { ...metadata, status: 'unknown' };
  }
  return { ...metadata, ...await inspectRepository(url, context, github) };
}
