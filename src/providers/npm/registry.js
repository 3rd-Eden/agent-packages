/** @file Search with the npm CLI and read release data with the npm registry client. */
/** @import { ProviderContext } from '../../../index.js' */

import { execFile } from 'node:child_process';
import { redactLog } from '@npmcli/redact';
import Config from '@npmcli/config';
import settings from '@npmcli/config/lib/definitions/index.js';
import registry from 'npm-registry-fetch';
import { dirname, resolve } from 'node:path';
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
 * @property {string} version - Exact version from the registry.
 * @property {string} [description] - Published description.
 * @property {string[]} [keywords] - Release tags.
 * @property {{ username: string }[]} [maintainers] - Registry maintainers.
 * @property {{ node?: string }} [engines] - Runtime requirements.
 * @property {string} [readme] - Registry documentation for the package.
 * @property {boolean | string} [deprecated] - Deprecation marker or message.
 * @property {string | { url: string, directory?: string }} [repository] - Published source location.
 */

/** Run npm without a shell so each search term stays a single argument. */
const run = promisify(execFile);

/**
 * Run npm outside the project under review. Separate user input from CLI flags.
 *
 * @param {string[]} flags - Options controlled by the adapter.
 * @param {string} term - Public search term.
 * @param {boolean} offline - Restrict npm to the existing cache.
 * @returns {Promise<string>} Raw stdout for the operation's parser.
 */
async function npmSearch(flags, term, offline) {
  const options = ['search', '--json', '--ignore-scripts', '--no-update-notifier', '--fetch-retries=0', '--fetch-timeout=6000'];
  if (offline) options.push('--offline');
  const cli = process.env.npm_execpath;
  let executable = 'npm';
  if (cli?.endsWith('npm-cli.js')) {
    executable = process.execPath;
    options.unshift(cli);
  }
  const { stdout } = await run(executable, [...options, ...flags, '--', term], {
    cwd: tmpdir(), timeout: 10000, maxBuffer: 4 * 1024 * 1024,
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
  const stdout = await npmSearch(flags, term, offline);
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
 * @typedef {{
 *   name: string, versions: Record<string, Manifest>, 'dist-tags'?: { latest?: string },
 *   time?: { unpublished?: unknown }, readme?: string, maintainers?: Manifest['maintainers']
 * }} PackageDocument
 */

/** Store one configuration promise per provider session. */
const configuration = Symbol('npm configuration');

/** Registry options that npm can apply without setting lifecycle variables. */
const registryKeys = new Set([
  'registry', 'scope', 'cache', 'offline', 'prefer-offline', 'prefer-online',
  'proxy', 'https-proxy', 'noproxy', 'strict-ssl', 'ca', 'cafile', 'cert', 'key',
  'local-address', 'maxsockets',
]);

/**
 * Load user and global npm settings outside the project. Limit flattening to
 * registry settings so npm lifecycle defaults cannot change the host environment.
 */
async function registryOptions() {
  const cli = process.env.npm_execpath;
  const npmPath = cli?.endsWith('npm-cli.js') ? resolve(dirname(cli), '..')
    : resolve(dirname(process.execPath), process.platform === 'win32' ? 'node_modules/npm' : '../lib/node_modules/npm');
  const config = new Config({
    ...settings, npmPath, cwd: tmpdir(), env: { ...process.env }, argv: [],
    flatten(data, target) {
      const network = Object.entries(data).filter(([key]) =>
        key.startsWith('//') || key.endsWith(':registry') || registryKeys.has(key));
      settings.flatten(Object.fromEntries(network), target);
    },
  });
  await config.load();
  return config.flat;
}

/**
 * Read the full package document once. Keep only the selected release and
 * package README so other versions do not stay in memory during ranking.
 *
 * @param {string} name - Validated package name.
 * @param {string} version - Exact search version or latest for a workspace.
 * @param {ProviderContext} context - Registry cache and offline policy.
 * @param {AbortSignal} [signal] - Optional README deadline.
 * @returns {Promise<Manifest>} Metadata for the selected release.
 */
export async function view(name, version, { cache, offline }, signal) {
  const key = 'release:' + name + '@' + version;
  if (cache.has(key)) return /** @type {Manifest} */ (cache.get(key));
  if (!cache.has(configuration)) cache.set(configuration, registryOptions());
  const config = /** @type {Awaited<ReturnType<typeof registryOptions>>} */ (await cache.get(configuration));
  const options = {
    ...config, spec: name, headers: { accept: 'application/json' },
    offline: offline || config.offline, fetchRetries: 0, timeout: 6000, signal,
  };
  const doc = /** @type {PackageDocument} */ (await registry.json(name.replace('/', '%2f'), options));
  const exact = version === 'latest' ? doc['dist-tags']?.latest : version;
  const pkg = exact && doc.versions?.[exact];
  if (doc.name !== name || doc.time?.unpublished || !pkg || pkg.name !== name || pkg.version !== exact) {
    throw new Error('Inconsistent package metadata.');
  }
  const manifest = {
    name, version: pkg.version, deprecated: pkg.deprecated, engines: pkg.engines,
    repository: pkg.repository, description: pkg.description, keywords: pkg.keywords,
    maintainers: doc.maintainers ?? pkg.maintainers,
    readme: typeof doc.readme === 'string' ? redactLog(doc.readme) : undefined,
  };
  cache.set(key, manifest);
  return manifest;
}
