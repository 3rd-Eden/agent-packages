/** @file Loopback npm registry shared by the package and GitHub integration tests. */
/** @import { TestContext } from 'node:test' */

import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A useful result starts below the cutoff and appears in several other searches. */
export const searches = new Map([
  ['kill-tree', 'tree-kill @apify/ps-tree @types/kill-port kill-port fkill quiet-kill-tree tinyps @magda/tree-kill start-server-and-test @a5omic/kill-tree'],
  ['process-tree termination', '@robota-sdk/agent-os @webpresso/app-core @shion-lab/dsh-plugin-windows @a5omic/kill-tree'],
  ['keywords:orphan-process', '@a5omic/kill-tree mcp-reap'],
  ['keywords:tree-kill', 'tinyps kill-sync endtree tree-kill-sync quiet-kill-tree @a5omic/kill-tree kproc felltree'],
]);

/**
 * Serve search pages and version metadata from a loopback npm registry.
 * Restore the process environment and remove the isolated cache after the test.
 *
 * @param {TestContext} t - Test that owns the server and cache.
 * @param {Map<string, object[] | null>} [fixtures] - Records per term. Null returns a registry error.
 * @param {Record<string, string>} [readmes] - Registry README by package name.
 * @param {Record<string, object>} [releases] - Optional latest releases for workspace lookups.
 * @returns {Promise<URL[]>} Live request log in arrival order.
 */
export async function registry(t, fixtures = new Map(), readmes = {}, releases = {}) {
  const cache = await mkdtemp(join(tmpdir(), 'agent-packages-test-'));
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push(url);
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'max-age=300');
    if (url.pathname === '/-/v1/search') {
      const term = url.searchParams.get('text');
      if (term === 'unavailable' || fixtures.get(term) === null) return res.writeHead(503).end('{}');
      const names = term === 'nothing' ? [] : (searches.get(term) ?? term).split(' ');
      const records = fixtures.get(term) ?? names.map(name => ({ name }));
      const from = Number(url.searchParams.get('from'));
      const size = Number(url.searchParams.get('size'));
      const objects = records.slice(from, from + size).map(record => ({
        package: {
          version: '1.2.3', description: 'Helpful\npackage', date: '2026-01-02T00:00:00Z',
          maintainers: [{ username: record.name === 'preferred' ? 'alice' : 'bob' }],
          links: { repository: 'https://github.com/old/archived' },
          ...record,
        },
      }));
      return res.end(JSON.stringify({ objects, total: records.length }));
    }
    const name = decodeURIComponent(url.pathname.slice(1));
    if (name === 'removed') return res.writeHead(404).end('{}');
    const manifest = {
      name, version: '1.2.3', engines: { node: '>=18' },
      repository: name === 'unknown' || name === '@team/clock' ? null : {
        url: `git+https://github.com/published/${name === 'sibling' ? 'current' : name}.git`,
        directory: 'packages/' + name,
      },
      deprecated: name === 'retired' ? 'retired' : name === 'abandoned' || undefined,
    };
    if (name === 'owner') manifest.repository = 'https://github.com/published';
    if (name === '@a5omic/kill-tree') manifest.repository = 'git+https://github.com/Atomics-hub/kill-tree.git';
    res.end(JSON.stringify({
      name, readme: readmes[name], 'dist-tags': { latest: '2.0.0' },
      versions: { '1.2.3': manifest, '2.0.0': { name, version: '2.0.0', ...(releases[name] ?? { deprecated: true }) } },
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = process.env;
  process.env = {
    ...env, npm_config_cache: cache, npm_config_registry: `http://127.0.0.1:${server.address().port}/`,
    npm_config_userconfig: join(cache, 'user.npmrc'), npm_config_globalconfig: join(cache, 'global.npmrc'),
  };
  delete process.env.AGENT_PACKAGES_PROFILE;
  t.after(async () => {
    process.env = env;
    server.close();
    await rm(cache, { force: true, recursive: true });
  });
  return requests;
}
