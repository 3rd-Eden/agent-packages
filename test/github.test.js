/** @file Exercise GitHub and npm together through the public discovery API and CLI. */

import './fixtures/no-ai.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { discover, githubProvider, npmProvider } from 'agent-packages';
import { repositories } from './fixtures/github.js';
import { registry } from './fixtures/registry.js';

test('merge a GitHub hit with its npm release before ranking, judging and verification', async t => {
  const seen = await registry(t, new Map([
    ['read packets', [
      { name: 'first' },
      { name: 'decoder', links: { repository: 'git+https://github.com/Published/decoder.git' } },
    ]],
    ['extract data', []],
  ]));
  const { github, calls } = await repositories(t, {
    '"read packets"': ['published/decoder', 'published/decoder', 'team/network-tools'],
    '"extract data"': ['published/decoder'],
  }, {
    'published/decoder': { name: 'decoder', version: '2.0.0' },
    'team/network-tools': { name: '@team/reader', description: 'Read packet headers', engines: { node: '>=22' } },
  }, {
    'published/decoder': 'Read packets and extract data from network messages.',
    'team/network-tools': 'Read packet headers from a socket.',
  });
  const judged = [];
  const report = await discover(['read packets', 'extract data'], {
    github, enrich: false, verifiedOnly: true,
    /** Capture exactly the choices sent to the judge. */
    judge({ candidates }) {
      judged.push(...candidates.map(item => item.id));
      return [];
    },
  });
  assert.deepEqual(judged, ['npm:decoder', 'github:team/network-tools', 'npm:first']);
  const [published, git] = report.results;
  assert.equal(published.version, '1.2.3');
  assert.match(published.evidence, /extract data/);
  assert.deepEqual(published.sources, ['registry', 'github']);
  assert.deepEqual(published.matches, [0, 1]);
  assert.equal(git.name, '@team/reader');
  assert.equal(git.version, 'team/network-tools');
  assert.equal(git.repository, 'https://github.com/team/network-tools');
  assert.equal(git.node, '>=22');
  assert.match(git.evidence, /from a socket/);
  assert.deepEqual(git.sources, ['github']);
  assert.deepEqual(report.warnings, []);
  assert.equal(calls.filter(u => u.pathname === '/repos/published/decoder/contents/package.json').length, 1);
  assert.equal(calls.filter(u => u.pathname === '/repos/published/decoder/readme').length, 1);
  assert.equal(calls.filter(u => u.pathname === '/repos/published/decoder').length, 1);
  assert.equal(seen.filter(u => u.pathname === '/decoder').length, 1);
  assert.ok(seen.every(u => !u.pathname.includes('reader')));

  const reversed = await discover(['read packets'], {
    providers: [githubProvider({ github }), npmProvider({ github })], enrich: false,
  });
  const releases = reversed.results.filter(item => item.name === 'decoder');
  assert.equal(releases.length, 1);
  assert.equal(releases[0].provider, 'npm');
  assert.deepEqual(releases[0].matches, [0]);
  assert.deepEqual(releases[0].sources, ['github', 'registry']);
  assert.match(releases[0].evidence, /extract data/);
  assert.equal(reversed.results.length, 3);
});

test('separate same-name repositories and monorepo siblings, and honor npm deprecation after merging', async t => {
  await registry(t, new Map([['parse', [
    { name: 'reader', links: { repository: 'github:org/different' } },
    { name: 'sibling', links: { repository: 'git@github.com:org/shared.git' } },
    { name: 'retired', links: { repository: 'https://github.com/published/retired' } },
  ]]]));
  const { github } = await repositories(t, {
    '"parse"': ['org/shared', 'published/retired'],
  }, {
    'org/shared': { name: 'reader' },
    'published/retired': { name: 'retired' },
  });
  const report = await discover(['parse'], { github, enrich: false });
  assert.deepEqual(report.results.map(hit => [hit.provider, hit.name]), [
    ['npm', 'reader'], ['github', 'reader'], ['npm', 'sibling'],
  ]);
  assert.deepEqual(report.excluded.map(hit => [hit.provider, hit.name, hit.status]), [['npm', 'retired', 'deprecated']]);
});

test('read only compatible public package roots and translate observed keywords into GitHub topics', async t => {
  const { github, calls } = await repositories(t, {
    '"parse streams"': [
      { full_name: 'org/hidden', private: true }, { full_name: 'org/fork', fork: true },
      { full_name: 'org/old', archived: true }, { full_name: 'org/streams', topics: ['parsing'] },
    ],
    'topic:parsing': ['org/invalid', 'org/workspace', 'org/missing', 'org/extra'],
    '"bad metadata"': ['org/broken', 'org/named', 'org/deps', 'org/disabled'],
  }, {
    'org/streams': { name: 'streams', private: true, main: 'index.js', keywords: ['parsing'] },
    'org/invalid': { name: 'invalid', version: 'not-semver' },
    'org/workspace': { name: 'root', private: true, workspaces: ['packages/*'], main: 'index.js' },
    'org/extra': { name: 'extra', version: '1.2.0' },
    'org/broken': '{',
    'org/named': { name: 'bad name' },
    'org/deps': { name: 'deps', dependencies: { child: 'workspace:*' } },
    'org/disabled': { name: 'disabled' },
  });
  const report = await discover(['parse streams', 'bad metadata'], { providers: [githubProvider({ github })] });
  assert.deepEqual(report.queries, ['parse streams', 'bad metadata', 'keywords:parsing']);
  assert.deepEqual(report.results.map(hit => hit.name), ['streams', 'extra']);
  assert.deepEqual(report.excluded.map(hit => hit.status), ['disabled']);
  assert.deepEqual(report.warnings, []);
  assert.ok(calls.every(u => !/hidden|fork|old/.test(u.pathname)));
  const searches = calls.filter(u => u.pathname === '/search/repositories');
  assert.equal(searches.length, 3);
  assert.ok(searches.every(u => u.searchParams.get('per_page') === '4' && u.searchParams.get('q').includes('is:public')));
  assert.ok(searches.some(u => u.searchParams.get('q').includes('in:name,description,readme')));
});

test('keep usable hits on rate limits and registry failures, and skip GitHub offline', async t => {
  const npm = await registry(t, new Map([['jobs', [{ name: 'queue' }]], ['failed', null]]));
  const { github, calls } = await repositories(t, {
    '"jobs"': 429, '"failed"': ['org/worker', 'org/limited'], '"down"': 503,
  }, { 'org/worker': { name: 'worker' }, 'org/limited': 403 });
  const limited = await discover(['jobs'], { github });
  assert.deepEqual(limited.results.map(item => item.name), ['queue']);
  assert.match(limited.warnings.join(), /github: .*GITHUB_TOKEN/);
  const partial = await discover(['failed'], { github });
  assert.deepEqual(partial.results.map(item => item.name), ['worker']);
  assert.match(partial.warnings.join(), /npm: Search 1 failed/);
  assert.match(partial.warnings.join(), /github: .*GITHUB_TOKEN/);
  const failed = await discover(['down'], { github });
  assert.match(failed.warnings.join(), /github: Search 1 failed/);
  assert.doesNotMatch(JSON.stringify([limited, partial, failed]), /private failure/);
  const counts = [npm.length, calls.length];
  const offline = await discover(['jobs'], { offline: true, github });
  assert.equal(offline.results[0].name, 'queue');
  assert.deepEqual([npm.length, calls.length], counts);
  const cli = join(import.meta.dirname, '..', 'bin.js');
  const { stdout } = await promisify(execFile)(process.execPath, [
    cli, 'jobs', '--provider', 'github', '--provider', 'npm', '--offline', '--json',
  ]);
  const report = JSON.parse(stdout);
  assert.equal(report.results[0].provider, 'npm');
  assert.match(report.warnings.join(), /github: Skipped/);
});

test('use one authenticated GraphQL search for root manifests and REST for verification', async () => {
  const calls = [];
  const node = {
    nameWithOwner: 'team/one', isPrivate: false, description: 'Read data',
    object: { text: JSON.stringify({ name: 'reader' }) },
    repositoryTopics: { nodes: [{ topic: { name: 'data' } }] },
  };
  const github = async (route, options) => {
    calls.push(route);
    if (route === 'POST /graphql') {
      assert.equal(options.variables.first, 4);
      assert.match(options.variables.q, /^"read data" .*is:public/);
      const nodes = [node, { ...node, nameWithOwner: 'team/private', isPrivate: true },
        { ...node, nameWithOwner: 'team/invalid', object: { text: '{' } },
        { ...node, nameWithOwner: 'team/two', object: { isTruncated: true } }];
      return { data: { data: { search: { nodes } } }, headers: {} };
    }
    if (route.includes('/contents/')) {
      assert.equal(options.repo, 'two');
      return { data: { type: 'file', encoding: 'base64', content: Buffer.from('{"name":"second"}').toString('base64') } };
    }
    return { data: { full_name: 'team/' + options.repo, archived: false, disabled: false } };
  };
  github.endpoint = { DEFAULTS: { headers: { authorization: 'test' } } };
  const report = await discover(['read data'], { providers: [githubProvider({ github })], enrich: false, readmeLimit: 0 });
  assert.deepEqual(report.results.map(hit => hit.name), ['reader', 'second']);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(calls, ['POST /graphql', 'GET /repos/{owner}/{repo}/contents/{path}',
    'GET /repos/{owner}/{repo}', 'GET /repos/{owner}/{repo}']);
});

test('use REST after GraphQL primary exhaustion and stop on secondary throttling', async () => {
  for (const reason of ['secondary', 'forbidden', 'primary']) {
    const calls = [];
    const github = async route => {
      calls.push(route);
      if (route === 'POST /graphql') return {
        headers: reason === 'secondary' ? { 'retry-after': '60' } : { 'x-ratelimit-remaining': '0' },
        data: { errors: [{ type: reason === 'forbidden' ? 'FORBIDDEN' : 'RATE_LIMITED' }] },
      };
      return { data: { items: [] } };
    };
    github.endpoint = { DEFAULTS: { headers: { authorization: 'test' } } };
    const report = await discover(['read'], { providers: [githubProvider({ github })] });
    assert.deepEqual(calls, reason === 'primary' ? ['POST /graphql', 'GET /search/repositories'] : ['POST /graphql']);
    assert.equal(report.warnings.length, reason === 'primary' ? 0 : 1);
  }
});
