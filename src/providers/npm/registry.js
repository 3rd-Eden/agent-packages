/** @file Query the installed npm client with its registry, credentials and cache. */
/** @import { ProviderContext } from '../../../index.js' */

import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

/**
 * @typedef {object} RegistryHit
 * @property {string} name - Published package name.
 * @property {string} version - Version from the search index.
 * @property {{repository?: string}} [links] - Public links from the search index.
 * @property {string} [description] - Short package summary.
 * @property {string | string[]} [keywords] - Tags from npm search.
 * @property {{ username: string }[]} [maintainers] - Published maintainer accounts.
 */

/**
 * @typedef {object} Manifest
 * @property {string} name - Published package name.
 * @property {string} version - Exact version returned by npm view.
 * @property {string} [description] - Published description.
 * @property {string[]} [keywords] - Release tags.
 * @property {string[]} [maintainers] - Maintainer identities from npm view.
 * @property {string} [readme] - Registry documentation for the package.
 * @property {boolean | string} [deprecated] - Deprecation marker or message.
 * @property {string | { url: string, directory?: string }} [repository] - Published source location.
 */

/** Run npm without a shell so each search term stays a single argument. */
const run = promisify(execFile);

/**
 * Run npm outside the project under review. Separate user input from CLI flags.
 *
 * @param {'search' | 'view'} command - Registry operation.
 * @param {string[]} flags - Options controlled by the adapter.
 * @param {string[]} args - Search terms or package and manifest fields.
 * @param {boolean} offline - Restrict npm to the existing cache.
 * @param {AbortSignal} [signal] - Deadline for optional documentation.
 * @returns {Promise<string>} Raw stdout for the operation's parser.
 */
async function npm(command, flags, args, offline, signal) {
  const options = [command, '--json', '--ignore-scripts', '--no-update-notifier', '--fetch-retries=0', '--fetch-timeout=6000'];
  if (offline) options.push('--offline');
  const cli = process.env.npm_execpath;
  let executable = 'npm';
  if (cli?.endsWith('npm-cli.js')) {
    executable = process.execPath;
    options.unshift(cli);
  }
  const { stdout } = await run(executable, [...options, ...flags, '--', ...args], {
    cwd: tmpdir(), signal, timeout: 10000, maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

/**
 * Read a search page. If npm redacts part of the JSON, keep only complete records.
 *
 * @param {string} term - Public term in npm search syntax.
 * @param {ProviderContext & { limit: number, from?: number }} options - Search page and warning handler.
 * @returns {Promise<RegistryHit[]>} Search records in registry order.
 * @throws {SyntaxError} If no complete records can be recovered.
 */
export async function searchPage(term, { offline, from, limit, warn }) {
  const flags = [`--searchlimit=${limit}`];
  if (from) flags.push(`--searchopts=from=${from}`);
  const stdout = await npm('search', flags, [term], offline);
  try {
    return JSON.parse(stdout);
  } catch (error) {
    if (!stdout.trim().startsWith('[') || !stdout.trim().endsWith(']')) throw error;
    const records = [];
    for (const line of stdout.split('\n')) {
      if (!line.startsWith('{')) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        // A redacted record has no reliable identity.
      }
    }
    if (!records.length) throw error;
    warn('npm returned incomplete search data. Some packages may be missing.');
    return records;
  }
}

/**
 * Reuse the exact release from a README lookup during verification. Cache only
 * complete replies so inspection can retry without a large or missing README.
 *
 * @param {string} name - Package name from npm search.
 * @param {string} version - Published version to inspect.
 * @param {ProviderContext} context - Registry cache and offline policy.
 * @param {AbortSignal} [signal] - Include the package README within this deadline.
 * @returns {Promise<Manifest & { 'engines.node'?: string }>} Selected manifest fields.
 * @throws {Error} If npm returns metadata for a different release.
 */
export async function view(name, version, { cache, offline }, signal) {
  const key = 'release:' + name + '@' + version;
  if (cache.has(key)) return /** @type {Manifest} */ (cache.get(key));
  const fields = ['name', 'version', 'deprecated', 'engines.node', 'repository'];
  if (version === 'latest') fields.push('description', 'keywords', 'maintainers');
  if (signal) fields.push('readme');
  const stdout = await npm('view', [], [`${name}@${version}`, ...fields], offline, signal);
  const manifest = JSON.parse(stdout);
  if (manifest.name !== name || (version !== 'latest' && manifest.version !== version)) {
    throw new Error('Inconsistent package metadata.');
  }
  cache.set(key, manifest);
  return manifest;
}
