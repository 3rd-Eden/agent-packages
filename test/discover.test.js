/** @file Exercise the npm registry client, CLI and discovery API against a local registry. */

import './fixtures/no-ai.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { view } from '../src/providers/npm/registry.js';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { discover, npmProvider } from 'agent-packages';
import { registry, searches } from './fixtures/registry.js';
import manifest from '../package.json' with { type: 'json' };

/** Run the CLI in a separate process with its own stdout and exit status. */
const run = promisify(execFile);
/** Workspace path to the executable shipped in the tarball. */
const cli = join(import.meta.dirname, '..', 'bin.js');

test('recover a tenth-place result with alternate terms before limiting the shortlist', async t => {
  const seen = await registry(t);
  /** Return the canonical repository after an organization rename. */
  const github = async (route, { owner, repo }) => {
    assert.equal(owner, 'Atomics-hub');
    assert.equal(repo, 'kill-tree');
    return { data: { full_name: 'A5omics/kill-tree', archived: false, disabled: false } };
  };
  const { results, warnings } = await discover([...searches.keys()], { providers: [npmProvider({ github })], limit: 1, verifiedOnly: true });
  assert.deepEqual(warnings, []);
  assert.deepEqual(results.map(item => item.name), ['@a5omic/kill-tree']);
  assert.deepEqual(results[0].matches, [0, 1, 2, 3]);
  assert.equal(results[0].repository, 'https://github.com/A5omics/kill-tree');
  assert.ok(seen.filter(url => url.pathname === '/-/v1/search').every(url => Number(url.searchParams.get('size')) >= 10));
});

test('combine queries, prefer an owner and verify the exact published repository once', async t => {
  const a = 'message handler';
  const b = 'event listener';
  const seen = await registry(t, new Map([
    [a, [
      { name: 'archived' }, { name: 'retired' }, { name: 'current' },
      { name: 'preferred', description: 'Message handler' }, { name: 'sibling' },
    ]],
    [b, [{ name: 'disabled' }, { name: 'current' }]],
  ]));
  const checked = [];
  /** Record repository requests to check that sibling packages share an inspection. */
  const github = async (route, { owner, repo }) => {
    checked.push(repo);
    assert.equal(route, 'GET /repos/{owner}/{repo}');
    assert.equal(owner, 'published');
    return { data: { full_name: 'moved/' + repo, archived: repo === 'archived', disabled: repo === 'disabled' } };
  };
  const { queries, results, excluded, warnings } = await discover([a, b, a], { providers: [npmProvider({ github })], prefer: ['alice'] });
  assert.deepEqual(queries, [a, b]);
  assert.deepEqual(seen.filter(u => u.pathname === '/-/v1/search').map(u => u.searchParams.get('text')).sort(),
    [a, b, 'maintainer:alice'].sort());
  assert.deepEqual(results.map(r => r.name), ['preferred', 'current', 'sibling']);
  assert.deepEqual(results[1].matches, [0, 1]);
  assert.equal(results[1].repository, 'https://github.com/moved/current');
  assert.equal(results[1].node, '>=18');
  assert.equal(results[1].version, '1.2.3');
  assert.equal(results[1].directory, 'packages/current');
  assert.equal(results[1].description, 'Helpful package');
  assert.ok(results.every(r => r.status === 'verified'));
  assert.deepEqual(checked.sort(), ['archived', 'current', 'disabled', 'preferred']);
  assert.deepEqual(excluded.map(r => r.status).sort(), ['archived', 'deprecated', 'disabled']);
  assert.deepEqual(warnings, []);
});

/**
 * Supply repository status without contacting GitHub.
 *
 * @param {string} route - Octokit operation.
 * @param {{ owner: string, repo: string }} location - Published repository location.
 * @returns {Promise<{data: {full_name: string, archived: boolean, disabled: boolean}}>} Repository flags.
 */
const github = async (route, { owner, repo }) => ({
  data: { full_name: owner + '/' + repo, archived: repo === 'archived', disabled: false },
});

test('default to twenty results across the CLI and API and honor explicit limits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'search-limit-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, 'catalog.mjs');
  await writeFile(path, `
    /** @file Supply more candidates than a single page can contain. */
    export default {
      id: 'catalog',
      /** Return a deterministic sequence of releases. */
      search: () => Array.from({ length: 65 }, (_, i) => ({ name: 'item-' + i })),
      /** Each release is available. */
      inspect: () => ({ status: 'verified' }),
    };
  `);
  const catalog = (await import(path)).default;
  const options = { providers: [catalog], ai: false };
  const report = await discover(['capability'], options);
  assert.equal(report.results.length, 20);
  assert.equal((await discover(['capability'], { ...options, limit: 60 })).results.length, 60);
  const args = [cli, 'capability', '--provider', path, '--no-ai', '--json'];
  const { stdout } = await run(process.execPath, args, { env: { ...process.env, AGENT_PACKAGES_AI: '' } });
  assert.deepEqual(JSON.parse(stdout), report);
  const small = await run(process.execPath, [...args, '--limit', '3']);
  assert.equal(JSON.parse(small.stdout).results.length, 3);
  await assert.rejects(run(process.execPath, [...args, '--limit', '61']), { code: 2 });
});

test('expand public intent by default and keep local ranking with --no-expand-intent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'search-intent-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, 'catalog.mjs');
  await writeFile(path, `
    export default {
      id: 'catalog',
      search: () => [{ name: 'memory' }, { name: 'disk', description: 'Store entries in SQLite' }],
      inspect: () => ({ status: 'verified' }),
    };
  `);
  const args = [cli, 'cache', '--intent', 'Store entries in SQLite', '--provider', path, '--no-ai', '--no-enrich', '--json'];
  for (const flags of [[], ['--expand-intent'], ['--no-expand-intent']]) {
    const { stdout } = await run(process.execPath, [...args, ...flags]);
    const report = JSON.parse(stdout);
    assert.deepEqual(report.queries, flags.includes('--no-expand-intent') ? ['cache'] : ['cache', 'sqlite cache']);
    assert.equal(report.results[0].name, 'disk');
  }
});

test('combine npm and an independent provider through both the API and CLI', async t => {
  const seen = await registry(t, new Map([['read data', [{ name: 'reader' }]]]));
  const module = join(process.env.npm_config_cache, 'local-provider.mjs');
  await writeFile(module, `
    /** @file Offline provider loaded by the CLI and the API. */
    export default {
      id: 'local', supportsOffline: true,
      /** @param {string} query - Phrase to match in the directory. */
      search(query) {
        return query === 'read data' ? [{ id: 'reader', name: 'reader', url: 'https://example.org/reader' }] : [];
      },
      /** @returns {{ status: 'verified' }} Local verification result. */
      inspect() { return { status: 'verified' }; }
    };
  `);
  const local = (await import(module)).default;
  const report = await discover(['read data'], { providers: [npmProvider({ github }), local], verifiedOnly: true });
  assert.deepEqual(report.results.map(r => [r.provider, r.id, r.version]), [
    ['npm', 'reader', '1.2.3'], ['local', 'reader', null],
  ]);
  assert.equal(seen.filter(u => u.pathname === '/reader').length, 1);
  const total = seen.length;
  const args = [cli, 'read data', '--provider', module];
  const custom = await run(process.execPath, args);
  assert.match(custom.stdout, /^local\treader\tverified\thttps:\/\/example.org\/reader/);
  const both = await run(process.execPath, [...args, '--provider', 'npm', '--offline', '--json']);
  const cached = JSON.parse(both.stdout);
  assert.deepEqual(cached.results.map(r => [r.provider, r.status]), [['local', 'verified'], ['npm', 'unknown']]);
  await assert.rejects(run(process.execPath, [cli, 'query', '--provider', './local-provider.mjs']), { code: 2 });
  assert.equal(seen.length, total);
});

test('find branded packages on page two without a hit in any public search', async t => {
  const maintainers = [{ username: 'V1' }];
  const unrelated = Array.from({ length: 250 }, (_, i) => ({ name: 'other-' + i, maintainers }));
  const seen = await registry(t, new Map([
    ['maintainer:v1', [
      ...unrelated,
      { name: 'supply', maintainers, description: 'Manage middleware layers', keywords: ['stack', 'middleware'] },
      { name: 'finn', maintainers, description: 'CSS pre-processing', keywords: ['css', 'preprocess', 'transform'] },
      { name: 'wrong-owner', description: 'Plugin system', keywords: ['middleware'] },
    ]],
    ['plugin system', [{ name: 'third-party', description: 'Plugin system for build tools' }]],
    ['middleware stack', []], ['css processing framework', []], ['css preprocessor', []],
  ]), {
    supply: 'Run each layer of the middleware stack in order.',
    finn: 'Use Finn as a CSS preprocessor for your stylesheets.',
  });
  const options = { prefer: ['v1', 'V1'], providers: [npmProvider({ github })], limit: 2, verifiedOnly: true };
  const plugins = await discover(['plugin system', 'middleware stack'], options);
  assert.deepEqual(plugins.queries, ['plugin system', 'middleware stack']);
  assert.deepEqual(plugins.results.map(p => p.name), ['supply', 'third-party']);
  assert.deepEqual(plugins.results[0].matches, [1]);
  assert.equal(plugins.results[0].preferred, true);
  assert.equal(plugins.results[0].source, 'catalog');
  assert.match(plugins.results[0].evidence, /middleware stack/);
  assert.equal(plugins.results[1].source, 'registry');
  assert.deepEqual(plugins.warnings, []);
  const pages = seen.filter(u => u.searchParams.get('text') === 'maintainer:v1');
  assert.deepEqual(pages.map(u => u.searchParams.get('from')), ['0', '250']);
  assert.deepEqual(seen.filter(u => u.pathname !== '/-/v1/search').map(u => u.pathname).sort(), ['/supply', '/third-party']);
  const css = await discover(['CSS processing framework', 'CSS preprocessor'], options);
  assert.deepEqual(css.results.map(p => p.name), ['finn']);
  assert.deepEqual(css.queries, ['CSS processing framework', 'CSS preprocessor']);
  assert.deepEqual(css.warnings, []);
});

test('recover a package below the public cutoff through two terms observed on the first page', async t => {
  const broad = Array.from({ length: 60 }, (_, i) => ({ name: 'noise-' + i }));
  broad[0].keywords = ['cssom', 'source-map', 'tools'];
  broad[1].keywords = ['cssom', 'source-map'];
  const branded = { name: 'branded', keywords: ['cssom', 'source-map', 'do-not-recurse'] };
  broad.push(branded);
  const seen = await registry(t, new Map([
    ['stylesheet transform', broad], ['keywords:cssom', [branded]], ['keywords:source-map', [branded]],
  ]), { branded: 'Run a stylesheet transform on CSS source.' });
  const { results, queries } = await discover(['stylesheet transform'], { limit: 1, readmeLimit: 'all', providers: [npmProvider({ github })] });
  assert.deepEqual(queries, ['stylesheet transform', 'keywords:cssom', 'keywords:source-map']);
  assert.deepEqual(results[0].matches, [1, 2]);
  assert.deepEqual(seen.filter(u => u.pathname === '/-/v1/search').map(u => u.searchParams.get('size')), ['60', '60', '60']);
  assert.deepEqual(results.map(p => p.name), ['branded']);
  assert.equal(results[0].preferred, false);
  const lookups = seen.filter(u => u.pathname !== '/-/v1/search');
  assert.equal(lookups.filter(u => u.pathname === '/branded').length, 1);
  assert.equal(lookups.length, 61);
  assert.match(results[0].evidence, /stylesheet transform/);
});

test('do not promote a preferred logger for process-tree termination', async t => {
  const logger = { name: 'winston', description: 'A logger for just about everything.', maintainers: [{ username: 'alice' }] };
  const seen = await registry(t, new Map([
    ['process-tree termination', [{ name: 'supervisor', description: 'Process-tree termination' }, logger]],
    ['maintainer:alice', [logger]],
  ]));
  const { results } = await discover(['process-tree termination'], { providers: [npmProvider({ github })], limit: 1, prefer: ['alice'] });
  assert.deepEqual(results.map(p => p.name), ['supervisor']);
  assert.equal(seen.filter(u => u.pathname === '/winston').length, 1);
});

test('keep both a preferred registry and a middleware implementation alongside a public result', async t => {
  const maintainers = [{ username: 'alice' }];
  const seen = await registry(t, new Map([
    ['plugin system', [{ name: 'public', description: 'Plugin system for build tools' }]],
    ['plugin manager', []], ['middleware', []],
    ['maintainer:alice', [
      { name: 'shrubbery', maintainers, keywords: ['plugin', 'system', 'registry'] },
      { name: 'supply', maintainers, description: 'Middleware layers' },
    ]],
  ]), { shrubbery: 'A plugin system for registering and running hooks.' });
  const { queries, results } = await discover(['plugin system', 'plugin manager', 'middleware'], { providers: [npmProvider({ github })], prefer: ['alice'], limit: 3 });
  assert.deepEqual(queries, ['plugin system', 'plugin manager', 'middleware']);
  assert.equal(seen.filter(u => u.searchParams.get('text') === 'middleware').length, 1);
  assert.deepEqual(results.map(p => p.name), ['shrubbery', 'supply', 'public']);
});

test('keep complete search records and reject inconsistent version metadata', async t => {
  await registry(t, new Map([['sample', [
    { name: 'broken', version: null, description: 'sanitized_name' },
    { name: 'valid' }, { name: 'invalid', version: '2.0.0' },
  ]]]), {}, { invalid: { version: '1.0.0' } });
  const { results, excluded, warnings } = await discover(['sample'], {
    providers: [npmProvider({ github })], enrich: false,
  });
  assert.deepEqual(results.map(p => p.name), ['valid']);
  assert.deepEqual(excluded, [{ provider: 'npm', id: 'invalid', name: 'invalid', version: '2.0.0', status: 'metadata-unavailable' }]);
  assert.ok(warnings.some(w => w.includes('incomplete search data')));
  assert.doesNotMatch(JSON.stringify(warnings), /sanitized_name/);
});

test('use scoped npm credentials and reuse the exact release offline', async t => {
  const requests = await registry(t);
  const seen = [];
  const server = createServer((req, res) => {
    seen.push([req.url, req.headers.authorization]);
    res.setHeader('cache-control', 'public, max-age=300');
    res.end(JSON.stringify({
      name: '@team/pkg', 'dist-tags': { latest: '2.0.0' },
      versions: { '1.0.0': { name: '@team/pkg', version: '1.0.0' } },
    }));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const path = '//127.0.0.1:' + server.address().port + '/custom/';
  process.env.npm_config_userconfig = join(process.env.npm_config_cache, 'user.npmrc');
  process.env.TEST_TOKEN = 'fixture-token';
  await writeFile(process.env.npm_config_userconfig, [
    '@team:registry=http:' + path, path + ':_authToken=${TEST_TOKEN}',
  ].join('\n'));
  const env = { ...process.env };
  const manifest = await view('@team/pkg', '1.0.0', { cache: new Map(), offline: false });
  assert.equal(manifest.version, '1.0.0');
  assert.deepEqual(await view('@team/pkg', '1.0.0', { cache: new Map(), offline: true }), manifest);
  assert.deepEqual(seen, [['/custom/@team%2fpkg', 'Bearer fixture-token']]);
  assert.deepEqual(requests, []);
  assert.deepEqual({ ...process.env }, env);
});

test('search each project registry once and isolate credentials, metadata and follow-up tags', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'registry-project-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const [, base, ...parts] = url.pathname.split('/');
    const path = decodeURIComponent(parts.join('/'));
    const term = url.searchParams.get('text');
    requests.push({ base, path, term, auth: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'public, max-age=300');
    if (base === 'down') return res.writeHead(503).end('{}');
    if (path === '-/v1/search') {
      const names = base === 'main'
        ? ['widget', '@team/widget', ...Array.from({ length: 58 }, (_, i) => 'noise-' + i)]
        : ['@team/widget', '@tools/widget', 'widget'];
      const objects = ['widget', '@team/widget', '@tools'].includes(term) ? names.map(name => ({
        package: { name, version: base === 'main' ? '1.0.0' : '2.0.0', keywords: [base + '-tag'] },
      })) : [];
      return res.end(JSON.stringify({ objects, total: objects.length }));
    }
    const version = base === 'main' ? '1.0.0' : '2.0.0';
    res.end(JSON.stringify({ name: path, versions: { [version]: { name: path, version } } }));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const host = '//127.0.0.1:' + server.address().port;
  await writeFile(join(cwd, 'package.json'), '{}');
  await writeFile(join(cwd, '.npmrc'), [
    'registry=http:' + host + '/main/', '@team:registry=http:' + host + '/private/',
    '@tools:registry=http:' + host + '/private', '@offline:registry=http:' + host + '/down/',
  ].join('\n'));
  const child = join(cwd, 'src');
  await mkdir(child);
  const env = {
    ...process.env, npm_config_cache: join(cwd, 'cache'), npm_config_userconfig: join(cwd, 'user.npmrc'),
    npm_config_globalconfig: join(cwd, 'global.npmrc'),
  };
  delete env.npm_config_registry;
  delete env.NPM_CONFIG_REGISTRY;
  await writeFile(env.npm_config_userconfig, [
    'registry=http:' + host + '/unused/', host + '/main/:_authToken=main-token',
    host + '/private/:_authToken=private-token',
  ].join('\n'));
  const args = [cli, 'widget', '--provider', 'npm', '--json', '--no-ai'];
  const { stdout } = await run(process.execPath, args, { cwd: child, env });
  const { results, warnings } = JSON.parse(stdout);
  assert.ok(warnings.some(w => w.includes('failed')));
  assert.doesNotMatch(stdout, /private-token|main-token|127\.0\.0\.1/);
  assert.equal(results.find(r => r.name === 'widget').version, '1.0.0');
  assert.equal(results.find(r => r.name === '@team/widget').version, '2.0.0');
  assert.equal(results.find(r => r.name === '@tools/widget').version, '2.0.0');
  assert.deepEqual(requests.filter(r => r.term === 'widget').map(r => r.base).sort(), ['down', 'main', 'private']);
  for (const { base, path, term, auth } of requests) {
    assert.equal(auth, base === 'down' ? undefined : 'Bearer ' + base + '-token');
    if (term?.startsWith('keywords:')) assert.equal(term, 'keywords:' + base + '-tag');
    if (!term) assert.equal(base, path.startsWith('@') ? 'private' : 'main');
  }
  assert.ok(requests.some(r => r.term === 'keywords:private-tag'));
  assert.ok(requests.some(r => r.term === 'keywords:main-tag'));
  const count = requests.length;
  const cached = await run(process.execPath, [...args, '--offline'], { cwd: child, env });
  assert.deepEqual(JSON.parse(cached.stdout).results, results);
  assert.equal(requests.length, count);
  await run(process.execPath, [
    cli, '@team/widget', '--prefer', '@tools', '--provider', 'npm', '--no-enrich', '--no-ai',
  ], { cwd: child, env });
  assert.deepEqual(requests.slice(count).filter(r => r.term).map(r => [r.base, r.term]).sort(),
    [['private', '@team/widget'], ['private', '@tools']]);
});

test('load owner preferences and aliases from the CLI, including offline', async t => {
  const seen = await registry(t, new Map([
    ['maintainer:bob', []],
    ['maintainer:alice', [{ name: 'retired', description: 'Retry queue', maintainers: [{ username: 'alice' }] }]],
    ['@team', [
      { name: '@team-extra/imposter', description: 'Job scheduler' },
      { name: '@team/clock', keywords: ['retry', 'queue'] },
      { name: '@team/color', description: 'Pick a color' },
    ]],
    ['job scheduler', []], ['retry queue', []],
  ]), { '@team/clock': 'Schedule a task in the retry queue.' });
  const profile = join(process.env.npm_config_cache, 'identities.yml');
  await writeFile(profile, 'maintainers:\n  - alice\ncontributors: [bob]\nscopes:\n  - team\naliases:\n  job scheduler: retry queue\n');
  const args = [cli, 'job scheduler', '--provider', 'npm', '--json'];
  const online = await run(process.execPath, [...args, '--profile', profile, '--prefer', '@team']);
  const report = JSON.parse(online.stdout);
  assert.deepEqual(report.queries, ['job scheduler', 'retry queue']);
  assert.deepEqual(report.results.map(p => p.name), ['@team/clock']);
  assert.equal(report.results[0].preferred, true);
  assert.deepEqual(report.excluded.map(p => p.status), ['deprecated']);
  assert.equal(seen.filter(u => u.searchParams.get('text') === '@team').length, 1);
  assert.ok(seen.some(u => u.searchParams.get('text') === 'maintainer:bob'));
  const count = seen.length;
  const cached = await run(process.execPath, [...args, '--offline'], {
    env: { ...process.env, AGENT_PACKAGES_PROFILE: profile },
  });
  assert.equal(JSON.parse(cached.stdout).results[0].name, '@team/clock');
  assert.equal(seen.length, count);
  await writeFile(profile, 'maintainers: not-a-list');
  await assert.rejects(run(process.execPath, [...args, '--profile', profile]), { code: 2 });
  assert.equal(seen.length, count);
});

test('respect filters and direct lookups, and keep valid results on a catalog failure', async t => {
  const owner = { maintainers: [{ username: 'alice' }] };
  const seen = await registry(t, new Map([
    ['maintainer:alice', [
      { ...owner, name: 'archived', keywords: ['middleware'] },
      { ...owner, name: 'mentions-only', description: 'middleware' },
      { ...owner, name: 'my-solution', keywords: ['middleware'] },
    ]],
    ['maintainer:missing', null],
    ['middleware', [{ name: 'middleware' }]],
    ['keywords:middleware', []],
  ]));
  const options = { providers: [npmProvider({ github })], prefer: ['alice', 'missing'] };
  const strict = await discover(['keywords:middleware'], options);
  assert.deepEqual(strict.results.map(p => p.name), ['my-solution']);
  assert.deepEqual(strict.excluded.map(p => p.status), ['archived']);
  assert.ok(seen.every(u => u.pathname !== '/mentions-only'));
  const direct = await discover(['middleware'], { ...options, limit: 1 });
  assert.deepEqual(direct.results.map(p => p.name), ['middleware']);
  assert.ok(direct.warnings.some(w => w.includes('missing')));
  assert.ok(seen.some(u => u.pathname === '/mentions-only'));
});

test('retry the next candidates, surface incomplete evidence and never promote unknowns', async t => {
  await registry(t);
  /** Represent throttled requests, incomplete replies and confirmed repositories. */
  const github = async (route, { repo }) => {
    if (repo === 'limited') throw Object.assign(new Error('private data'), { status: 429 });
    if (repo === 'incomplete') return { data: { full_name: 'x/y' } };
    return { data: { full_name: 'published/' + repo, archived: false, disabled: false } };
  };
  const queries = ['limited unknown removed incomplete current', 'unavailable'];
  const report = await discover(queries, { limit: 3, providers: [npmProvider({ github })] });
  assert.deepEqual(report.results.map(r => r.status), ['verified', 'unknown', 'unknown']);
  assert.equal(report.results[0].name, 'current');
  assert.ok(report.warnings.some(w => w.includes('GITHUB_TOKEN')));
  assert.ok(report.warnings.some(w => w.includes('Search 2 failed')));
  assert.doesNotMatch(JSON.stringify(report), /private data/);
  const strict = await discover(queries, { providers: [npmProvider({ github })], verifiedOnly: true });
  assert.deepEqual(strict.results.map(r => r.name), ['current']);
  assert.equal(strict.excluded.filter(x => x.status === 'unknown').length, 3);
  assert.ok(strict.excluded.some(x => x.status === 'metadata-unavailable'));
  const full = await discover(['limited current'], { limit: 1, providers: [npmProvider({ github })] });
  assert.deepEqual(full.results.map(r => r.name), ['current']);
  assert.deepEqual(full.warnings, []);
  const skip = await discover(['owner abandoned'], { providers: [npmProvider({ github })] });
  assert.equal(skip.results[0].status, 'unknown');
  assert.equal(skip.results[0].repository, null);
  assert.deepEqual(skip.excluded.map(r => r.status), ['deprecated']);
});

test('CLI uses cached npm results offline and distinguishes empty results from invalid usage', async t => {
  const seen = await registry(t);
  const version = await run(process.execPath, [cli, '--version']);
  assert.equal(version.stdout.trim(), manifest.version);
  assert.equal(seen.length, 0);
  await discover(['current'], { providers: [npmProvider({ github })] });
  const count = seen.length;
  const cwd = await mkdtemp(join(tmpdir(), 'review-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  await writeFile(join(cwd, '.npmrc'), 'cache=project-cache\nregistry=http://127.0.0.1:1/\n');
  const { stdout } = await run(process.execPath, [cli, 'current', '--offline', '--json'], { cwd });
  assert.deepEqual(await readdir(cwd), ['.npmrc']);
  assert.equal(JSON.parse(stdout).results[0].status, 'unknown');
  const text = await run(process.execPath, [cli, 'current', '--offline']);
  assert.match(text.stdout, /^current@1.2.3\tunknown\tNode >=18\t/);
  await assert.rejects(run(process.execPath, [cli, 'current', '--offline', '--verified-only']), { code: 1 });
  await assert.rejects(run(process.execPath, [cli, 'uncached', '--offline']), { code: 1 });
  await assert.rejects(run(process.execPath, [cli, 'current', '--limit', '0']), { code: 2 });
  await assert.rejects(run(process.execPath, [cli]), { code: 2 });
  assert.equal(seen.length, count);
});

test('reject invalid input before any search', async () => {
  for (const q of [[], 'query', ['  '], Array(9).fill('query'), ['bad\nterm']])
    await assert.rejects(discover(q), TypeError);
  for (const limit of [0, 1.5, 61]) await assert.rejects(discover(['x'], { limit }), RangeError);
  for (const prefer of [['alice plugin'], ['@'], ['scope:abc'], [42], ['a/b']])
    await assert.rejects(discover(['x'], { prefer }), TypeError);
  for (const aliases of [null, [], { query: ['x'] }, { query: 'bad\nterm' }, { query: '' }])
    await assert.rejects(discover(['x'], { aliases }), TypeError);
});
