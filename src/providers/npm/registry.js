/** @file Use the same npm settings for search, documentation and verification. */
/** @import { ProviderContext } from '../../../index.js' */

import { redactLog } from '@npmcli/redact';
import Config from '@npmcli/config';
import settings from '@npmcli/config/lib/definitions/index.js';
import registry from 'npm-registry-fetch';
import { dirname, resolve } from 'node:path';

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
 * Locate npm's JavaScript entry point for the active Node installation.
 * @param {NodeJS.Platform} [platform] - Host operating system.
 * @param {string} [cli] - CLI path supplied by npm.
 */
export function npmCli(platform = process.platform, cli = process.env.npm_execpath) {
  if (cli?.endsWith('npm-cli.js')) return cli;
  const modules = platform === 'win32' ? 'node_modules' : '../lib/node_modules';
  return resolve(dirname(process.execPath), modules, 'npm/bin/npm-cli.js');
}

/**
 * Load project, user and global npm settings. Limit flattening to
 * registry settings so npm lifecycle defaults cannot change the host environment.
 */
async function registryOptions() {
  const npmPath = resolve(dirname(npmCli()), '..');
  const config = new Config({
    ...settings, npmPath, cwd: process.cwd(), env: { ...process.env }, argv: [],
    flatten(data, target) {
      const network = Object.entries(data).filter(([key]) =>
        key.startsWith('//') || key.endsWith(':registry') || registryKeys.has(key));
      settings.flatten(Object.fromEntries(network), target);
    },
  });
  await config.load();
  for (const { loadError } of config.data.values()) {
    if (loadError && /** @type {NodeJS.ErrnoException} */ (loadError).code !== 'ENOENT') throw loadError;
  }
  return config.flat;
}

/**
 * @param {Pick<ProviderContext, 'cache' | 'offline'>} context - Shared npm session.
 */
async function optionsFor({ cache, offline }) {
  if (!cache.has(configuration)) cache.set(configuration, registryOptions());
  const config = /** @type {Awaited<ReturnType<typeof registryOptions>>} */ (await cache.get(configuration));
  return {
    ...config, registry: String(config.registry), headers: { accept: 'application/json' },
    offline: offline || config.offline, fetchRetries: 0, timeout: 6000,
  };
}

/** @param {string} address - npm registry base URL, including any path prefix. */
function endpoint(address) {
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash) {
    throw new Error('Invalid npm registry URL.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  return url.href;
}

/**
 * Give each registry its own search pages and follow-up queries. Keep the
 * same cache and credentials for the entire npm session.
 * @param {ProviderContext} context - Shared npm session.
 */
export async function registryContexts(context) {
  const options = await optionsFor(context);
  const addresses = new Set([endpoint(options.registry)]);
  for (const [key, value] of Object.entries(options)) {
    if (key.startsWith('@') && key.endsWith(':registry')) {
      try {
        addresses.add(endpoint(String(value)));
      } catch {
        context.warn('Skipped an invalid scoped registry URL.');
      }
    }
  }
  return [...addresses].map(address => ({ ...context, address }));
}

/**
 * Use the npm search endpoint and its standard ranking weights. Accept a
 * release only from the registry npm would use to install that package.
 * @param {string} term - Search text or owner filter.
 * @param {ProviderContext & { address?: string, limit: number, from?: number }} context - Search page.
 */
export async function searchPage(term, context) {
  const options = await optionsFor(context);
  const address = context.address ?? endpoint(options.registry);
  const { limit, from = 0 } = context;
  /** @param {string} name - Package or scope probe. */
  function belongs(name) {
    try {
      return endpoint(registry.pickRegistry(name, options)) === address;
    } catch {
      return false;
    }
  }
  // Keep explicit scope and package lookups on their npm registry.
  if (/^@[\w.-]+(?:\/[\w.~-]+)?$/.test(term) && !belongs(term.includes('/') ? term : term + '/pkg')) {
    return { hits: [], full: false };
  }
  const query = { text: term.toLowerCase(), size: limit, from, quality: 0.65, popularity: 0.98, maintenance: 0.5 };
  const page = /** @type {{ objects: { package: RegistryHit }[] }} */ (await registry.json('-/v1/search', {
    ...options, registry: address, query,
  }));
  if (!Array.isArray(page.objects)) throw new Error('Invalid registry search response.');
  const hits = [];
  for (const record of page.objects.slice(0, limit)) {
    const pkg = record?.package;
    if (typeof pkg?.name !== 'string' || typeof pkg.version !== 'string') {
      context.warn('npm returned incomplete search data. Some packages may be missing.');
    } else if (belongs(pkg.name)) {
      if (typeof pkg.description === 'string') pkg.description = redactLog(pkg.description);
      hits.push(pkg);
    }
  }
  return { hits, full: page.objects.length >= limit };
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
  const options = { ...await optionsFor({ cache, offline }), spec: name, signal };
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
