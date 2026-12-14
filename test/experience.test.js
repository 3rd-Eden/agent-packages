/** @file Public CLI and API regression tests from the developer trials. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { discover, npmProvider } from 'agent-packages';
import { registry } from './fixtures/registry.js';
import { repositories } from './fixtures/github.js';
import catalog from './fixtures/catalog.js';

const cli = join(import.meta.dirname, '..', 'bin.js');
const fixture = join(import.meta.dirname, 'fixtures', 'catalog.js');
const options = { providers: [catalog], searchMode: 'explicit' };

function run(...args) {
  const env = { ...process.env };
  delete env.AGENT_PACKAGES_PROFILE;
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, timeout: 10000 });
  assert.ifError(result.error);
  return result;
}

test('return one verified hit even when the first two inspections fail', async () => {
  const config = { ...options, verifiedOnly: true, limit: 1 };
  const full = await discover(['compress'], config);
  assert.deepEqual(full.results.map(x => x.name), ['sail']);
  assert.equal(full.complete, true);
  assert.deepEqual(full.stats, { searches: 1, catalogs: 0, documentRequests: 0, candidates: 4, checked: 3, inspections: 3 });
  const limited = await discover(['compress'], { ...config, verifyLimit: 2 });
  assert.equal(limited.complete, false);
  assert.deepEqual(limited.results, []);
  assert.equal(limited.stats.checked, 2);
  assert.equal(limited.diagnostics[0].code, 'VERIFY_LIMIT');
  const end = await discover(['compress'], { ...config, limit: 4, verifyLimit: 4 });
  assert.equal(end.complete, true);
  assert.equal(end.results.length, 2);
});

test('explicit search keeps the original provider and excludes generated queries, aliases and owner lookups', async () => {
  const seen = [];
  const source = {
    ...catalog,
    search(term, ctx) {
      seen.push(term);
      return [{ name: 'file', description: 'logger' }, { name: 'slack', description: 'Slack logger' }];
    },
    catalog() { seen.push('catalog'); return []; },
  };
  const result = await discover(['logger'], {
    providers: [source], prefer: ['owner'], intent: 'Send logs to Slack',
    aliases: { logger: 'tracker' }, searchMode: 'explicit',
  });
  assert.deepEqual(seen, ['logger']);
  assert.equal(result.results[0].name, 'slack');
  assert.equal(result.results[0].status, 'verified');
  assert.deepEqual(result.ai, { expansion: 'off', judge: 'off', phrases: [] });
  assert.deepEqual(result.queries, ['logger']);
  for (const bad of [{ searchMode: 'other' }, { verifyLimit: 0 }, { verifyLimit: 1.5 },
    { expandIntent: true }, { judge: () => [] }]) {
    await assert.rejects(discover(['logger'], { providers: [source], searchMode: 'explicit', ...bad }));
  }
  assert.deepEqual(seen, ['logger']);
});

test('report the failed query even when two providers generate different second searches', async () => {
  const providers = ['wave', 'ripple'].map(id => ({
    id,
    search(term, { keyword }) {
      if (keyword && id === 'ripple') throw Error('private');
      if (keyword) return [];
      return [1, 2].map(n => ({ name: id + n, keywords: [id] }));
    },
    inspect: () => ({ status: 'verified' }),
  }));
  const r = await discover(['stream'], { providers, ai: false });
  assert.deepEqual(r.queries, ['stream', 'keywords:wave', 'keywords:ripple']);
  assert.deepEqual(r.diagnostics, [{ provider: 'ripple', query: 'keywords:ripple', code: 'SEARCH_FAILED', retryable: true }]);
  assert.equal(r.stats.searches, 4);
  assert.equal(r.complete, false);
  assert.doesNotMatch(JSON.stringify(r), /private/);
});

test('distinguish empty, failed, excluded and partial CLI searches without parsing prose', () => {
  for (const [terms, code, complete, excluded] of [
    [['abyss'], 1, true, 0], [['socket'], 1, false, 0],
    [['sunset'], 1, true, 1], [['socket', 'compress'], 0, false, 2],
  ]) {
    const result = run(...terms, '--provider', fixture, '--verified-only', '--explicit', '--json');
    assert.equal(result.status, code, result.stderr);
    assert.equal(result.stderr, '');
    const report = JSON.parse(result.stdout);
    assert.equal(report.complete, complete);
    assert.equal(report.excluded.length, excluded);
    assert.deepEqual(report.diagnostics.map(d => d.query), complete ? [] : ['socket']);
  }
});

test('CLI limits, explicit mode, JSON errors and help', () => {
  const args = ['compress', '--provider', fixture, '--verified-only', '--limit', '1', '--explicit'];
  const first = run(...args);
  assert.equal(first.status, 0);
  assert.match(first.stdout, /^harbor\tsail\tverified/);
  const capped = run(...args, '--verify-limit', '2');
  assert.equal(capped.status, 1);
  assert.match(capped.stderr, /verification limit/i);
  const task = run(...args, '--intent', 'Send logs to Slack', '--json');
  assert.deepEqual(JSON.parse(task.stdout).queries, ['compress']);
  for (const flags of [[], ['--bad'], ['one', '--limit', '61'], ['one', '--verify-limit', '0'],
    ['one', '--provider', './relative'], ['one', '--readme-limit', ''], ['one', '--profile', 'missing.yml']]) {
    const invalid = run(...flags, '--json');
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stderr, '');
    assert.equal(JSON.parse(invalid.stdout).error.code, 'INVALID_INPUT');
  }
  const help = run('--help');
  assert.equal(help.status, 0);
  for (const phrase of ['1 to 8', 'keywords:', 'Exit 0', '--explicit', '--verify-limit']) assert.ok(help.stdout.includes(phrase));
});

test('count document requests separately and explain why offline npm hits fail verification', async t => {
  await registry(t, new Map([['compress', [{ name: 'zipper' }, { name: 'zip' }]]]));
  const { github } = await repositories(t, {});
  const config = { providers: [npmProvider({ github })], limit: 1, searchMode: 'explicit' };
  const full = await discover(['compress'], config);
  assert.equal(full.stats.documentRequests, 2);
  const capped = await discover(['compress'], { ...config, readmeLimit: 1 });
  assert.equal(capped.stats.documentRequests, 1);
  const offline = await discover(['compress'], { ...config, offline: true, verifiedOnly: true });
  assert.equal(offline.results.length, 0);
  assert.ok(offline.diagnostics.some(x => x.code === 'OFFLINE_VERIFICATION'));
  const empty = run('compress', '--provider', 'npm', '--explicit', '--offline', '--verified-only');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Offline npm/);
  assert.doesNotMatch(empty.stderr, /alternate terms/);
});


test('keep provider warnings and quota exhaustion visible without repeating a diagnostic per hit', async t => {
  const warned = await discover(['compress'], { providers: [{
    ...catalog, readme(item, context) { context.warn('Partial coverage.'); },
  }], searchMode: 'explicit' });
  assert.equal(warned.complete, false);
  assert.deepEqual(warned.diagnostics, [{ code: 'PROVIDER_WARNING', provider: 'harbor', retryable: true }]);

  await registry(t);
  let calls = 0;
  const github = async () => {
    calls++;
    throw Object.assign(new Error(), { status: 403, response: { headers: { 'x-ratelimit-remaining': '0' } } });
  };
  const report = await discover(['one two three'], { providers: [npmProvider({ github })], limit: 1, searchMode: 'explicit' });
  assert.equal(calls, 1);
  assert.equal(report.complete, false);
  assert.equal(report.results[0].status, 'unknown');
  assert.deepEqual(report.diagnostics, [{ code: 'RATE_LIMITED', provider: 'npm', retryable: true }]);
});
