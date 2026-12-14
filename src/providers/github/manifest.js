/** @file Identify a Git dependency from the root package.json of a public repository. */
/** @import { request } from '@octokit/request' */

import validate from 'validate-npm-package-name';
import valid from 'semver/functions/valid.js';

/**
 * @typedef {object} GitPackage
 * @property {string} name - Dependency name declared by the repository.
 * @property {string} [description] - Package summary.
 * @property {string[]} [keywords] - Package tags.
 * @property {string} [node] - Node.js version range from the manifest.
 */

/**
 * Read the root manifest on the default branch. The repository slug is the Git
 * dependency specifier, so a registry release and a version field are optional.
 *
 * @param {typeof request} github - Octokit request function.
 * @param {string} slug - GitHub owner and repository separated by a slash.
 * @param {AbortSignal} signal - Deadline shared with the repository search.
 * @returns {Promise<GitPackage | undefined>} Package metadata when the root is usable by npm.
 */
export async function readManifest(github, slug, signal) {
  const [owner, repo] = slug.split('/');
  const { data } = await github('GET /repos/{owner}/{repo}/contents/{path}', {
    owner, repo, path: 'package.json', request: { signal },
  });
  if (Array.isArray(data) || data.type !== 'file' || data.encoding !== 'base64') return;

  const text = Buffer.from(data.content, 'base64').toString('utf8');
  const pkg = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!validate(pkg?.name).validForOldPackages || (pkg.version !== undefined && !valid(pkg.version))) return;
  if (pkg.workspaces && (pkg.private || !(pkg.main || pkg.exports || pkg.bin || pkg.module))) return;
  const dependencies = { ...pkg.dependencies, ...pkg.optionalDependencies };
  if (Object.values(dependencies).some(spec => typeof spec === 'string' && spec.startsWith('workspace:'))) return;

  return {
    name: pkg.name,
    description: pkg.description,
    keywords: Array.isArray(pkg.keywords) ? pkg.keywords : [],
    node: pkg.engines?.node,
  };
}
