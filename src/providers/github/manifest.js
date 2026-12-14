/** @file Read manifests and identify installable Git dependencies. */
/** @import { request } from '@octokit/request' */

import validate from 'validate-npm-package-name';
import valid from 'semver/functions/valid.js';

/**
 * Read a file on the default branch. Skip directories and large files.
 *
 * @param {typeof request} github - Octokit request function.
 * @param {string} slug - Owner and repository.
 * @param {string} path - Repository-relative path.
 * @param {AbortSignal} signal - Shared deadline.
 * @returns {Promise<string | undefined>} Decoded file contents.
 */
export async function readFile(github, slug, path, signal) {
  const [owner, repo] = slug.split('/');
  const { data } = await github('GET /repos/{owner}/{repo}/contents/{path}', {
    owner, repo, path, request: { signal },
  });
  if (Array.isArray(data) || data.type !== 'file' || data.encoding !== 'base64') return;
  return Buffer.from(data.content, 'base64').toString('utf8').replace(/^\uFEFF/, '');
}

/**
 * Accept the same root and workspace manifests from both GitHub APIs.
 * @param {string} text - UTF-8 manifest contents.
 * @returns {Record<string, any> | undefined} A package object.
 */
export function parseManifest(text) {
  const pkg = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (pkg && typeof pkg === 'object' && !Array.isArray(pkg)) return pkg;
}

/**
 * Read a package manifest even when the root cannot be a Git dependency.
 *
 * @param {typeof request} github - Octokit request function.
 * @param {string} slug - Owner and repository.
 * @param {AbortSignal} signal - Shared deadline.
 * @param {string} [path] - Relative path of the manifest.
 * @returns {Promise<Record<string, any> | undefined>} Parsed manifest.
 */
export async function readManifest(github, slug, signal, path = 'package.json') {
  const text = await readFile(github, slug, path, signal);
  if (text) return parseManifest(text);
}

/**
 * A Git dependency requires a usable root and no local runtime links.
 *
 * @param {Record<string, any>} pkg - Root manifest.
 * @returns {boolean} Whether npm can use this root as a Git dependency.
 */
export function usableRoot(pkg) {
  if (!validate(pkg.name).validForOldPackages || (pkg.version !== undefined && !valid(pkg.version))) return false;
  const entry = pkg.main || pkg.exports || pkg.bin || pkg.module;
  if ((pkg.workspaces && (pkg.private || !entry)) || (pkg.private && !entry)) return false;
  const dependencies = { ...pkg.dependencies, ...pkg.optionalDependencies };
  return !Object.values(dependencies).some(spec => typeof spec === 'string' && spec.startsWith('workspace:'));
}
