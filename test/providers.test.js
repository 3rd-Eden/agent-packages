/** @file Exercise the shared pipeline through the public provider and judge interfaces. */
/** @import { Inspection, JudgeInput, SearchProvider } from 'agent-packages' */

import './fixtures/no-ai.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { discover, npmProvider } from 'agent-packages';

/** @returns {Inspection} Confirmation from a provider with known local entries. */
const verified = () => ({ status: 'verified' });

test('rank versionless results across providers without merging unrelated IDs or double counting', async () => {
  const calls = [];
  const registry = {
    id: 'one',
    /** @type {SearchProvider['search']} */
    search(term, { keyword, limit }) {
      calls.push([term, keyword, limit]);
      return term === 'read'
        ? [{ id: '7', name: 'same' }, { id: '7', name: 'same' }, { name: 'repeat' }]
        : [{ name: 'repeat' }];
    },
    inspect: verified,
  };
  const directory = {
    id: 'two',
    /** @type {SearchProvider['search']} */
    search: term => term === 'read' ? [{ id: '7', name: 'same', url: 'https://example.org/item' }] : [],
    /** @type {SearchProvider['inspect']} */
    inspect(item) {
      return { status: item.provider === 'two' && item.id === '7' ? 'verified' : 'disabled' };
    },
  };
  const report = await discover(['read', 'keywords:reader'], { providers: [registry, directory] });
  assert.deepEqual(calls, [['read', false, 60], ['reader', true, 60]]);
  assert.deepEqual(report.results.map(r => [r.provider, r.id, r.matches]), [
    ['one', 'repeat', [0, 1]], ['one', '7', [0]], ['two', '7', [0]],
  ]);
  assert.equal(report.results[2].url, 'https://example.org/item');
  assert.equal(report.results[2].version, null);
  assert.deepEqual(report.warnings, []);
});

test('merge only declared sources with matching package and repository identities', async () => {
  const tool = { name: 'reader', repository: 'https://github.com/team/tools' };
  const inspected = [];
  /** @type {SearchProvider} */
  const registry = {
    id: 'releases', source: 'registry',
    /** Supply the published version and one hit with no known repository. */
    search: () => [{ ...tool, version: '2.0.0' }, { name: 'unknown' }],
    /** Record the provider responsible for the final inspection. */
    inspect(item) {
      inspected.push(item.name);
      return { status: 'verified' };
    },
  };
  /** @type {SearchProvider} */
  const mirror = {
    id: 'directory', source: 'directory', mergeWith: 'releases',
    /** Present the same package and a name-only collision. */
    search: () => [tool, { name: 'unknown' }],
    inspect: verified,
  };
  const other = { ...mirror, id: 'independent', mergeWith: undefined };
  const report = await discover(['read'], { providers: [mirror, registry, other] });
  assert.deepEqual(report.results.filter(hit => hit.name === 'reader').map(hit => hit.provider), ['releases', 'independent']);
  assert.equal(report.results[0].version, '2.0.0');
  assert.deepEqual(report.results[0].sources, ['directory', 'registry']);
  assert.deepEqual(report.results[0].matches, [0]);
  assert.equal(report.results.filter(hit => hit.name === 'unknown').length, 3);
  assert.deepEqual(inspected, ['reader', 'unknown']);
});

test('enrich each provider separately and count unique public candidates once', async () => {
  const calls = { alpha: [], beta: [] };
  const providers = Object.keys(calls).map(id => ({
    id,
    /** @type {SearchProvider['search']} */
    search(term, { keyword }) {
      calls[id].push(term);
      if (keyword) return [{ name: 'winner', keywords: ['another-round'] }];
      if (term !== 'read') return [{ name: 'repeat', keywords: ['single', 'single'] }];
      return [
        { name: 'first', keywords: [id, 'text', 'seen', 'maintainer:private'] },
        { name: 'second', keywords: ['text', 'seen', id.toUpperCase()] },
      ];
    },
    /** @type {SearchProvider['catalog']} */
    catalog: () => [{ name: 'owner', keywords: ['private'], owners: ['alice'] }],
    inspect: verified,
  }));
  const report = await discover(['one', 'two', 'three', 'read', 'keywords:seen'], { providers, prefer: ['alice'] });
  for (const id of Object.keys(calls)) {
    assert.deepEqual(calls[id], ['one', 'two', 'three', 'read', 'seen', id, 'text']);
  }
  assert.deepEqual(report.queries.slice(5), ['keywords:alpha', 'keywords:text', 'keywords:beta']);
  assert.deepEqual(report.results.find(r => r.provider === 'beta' && r.name === 'winner').matches, [4, 6, 7]);
  assert.deepEqual(report.warnings, []);
});

test('use intent to rank README evidence without AI or extra provider queries', async () => {
  const calls = [];
  /** @type {SearchProvider} */
  const provider = {
    id: 'local',
    search(term) {
      calls.push(term);
      return [
        { name: 'alpha', readme: 'Parse CSV from local files.' },
        { name: 'bravo', readme: 'Parse CSV from network streams.' },
        { name: 'parse csv' },
      ];
    },
    inspect: verified,
  };
  const options = { providers: [provider], ai: false, enrich: false };
  const baseline = await discover(['parse csv'], options);
  const report = await discover(['parse csv'], { ...options, intent: 'Read network streams' });
  assert.deepEqual(baseline.results.map(item => item.name), ['parse csv', 'alpha', 'bravo']);
  assert.deepEqual(report.results.map(item => item.name), ['parse csv', 'bravo', 'alpha']);
  assert.deepEqual(calls, ['parse csv', 'parse csv']);
  assert.deepEqual(report.queries, ['parse csv']);
  assert.deepEqual(report.results[1].matches, [0]);
});

test('find intent outside the public excerpt and respect the README budget', async () => {
  const readme = 'Run a background task queue.';
  const provider = {
    id: 'local',
    search: () => [
      { name: 'first', readme: readme + '\n\nNo support for Redis.' },
      { name: 'second', readme: readme + '\n\nStore jobs in Redis.' },
    ],
    inspect: verified,
  };
  const options = { providers: [provider], enrich: false, intent: 'Use Redis', expandIntent: false };
  const report = await discover(['task queue'], options);
  assert.equal(report.results[0].name, 'second');
  assert.equal(report.results[0].evidence, readme);
  const limited = await discover(['task queue'], { ...options, readmeLimit: 0 });
  assert.equal(limited.results[0].name, 'first');
});

test('match conversion direction in metadata and preserve ties for repeated query words', async () => {
  const provider = {
    id: 'local',
    search: () => [
      { name: 'alpha', description: 'Convert TypeScript types to JSON Schema' },
      { name: 'bravo', description: 'Convert JSON Schema to TypeScript types' },
    ],
    inspect: verified,
  };
  const options = { providers: [provider], enrich: false };
  const terms = ['json schema'];
  const baseline = await discover(terms, options);
  assert.equal(baseline.results[0].name, 'alpha');
  assert.deepEqual(await discover(terms, { ...options, intent: 'JSON Schema' }), baseline);
  for (const intent of ['Generate TypeScript types from JSON Schema', 'Convert JSON Schema into TypeScript types']) {
    const report = await discover(terms, { ...options, intent });
    assert.equal(report.results[0].name, 'bravo');
  }
});

test('keep exact and preferred phrase matches ahead of the judge and ignore tag-only owners', async () => {
  const provider = {
    id: 'public',
    /** @type {SearchProvider['search']} */
    search: () => [{ name: 'first' }, { name: 'other' }, { name: 'exact' }],
    /** @type {SearchProvider['catalog']} */
    catalog: () => [
      { name: 'ours', owners: ['alice'], description: 'Render score sheets' },
      { name: 'irrelevant', owners: ['alice'], keywords: ['music'] },
      { name: 'impostor', owners: ['bob'], description: 'Render score sheets' },
    ],
    inspect: verified,
  };
  let input;
  const report = await discover(['exact', 'render score sheets', 'keywords:music'], {
    intent: 'Draw the notes', providers: [provider], prefer: ['Alice'],
    /** @param {JudgeInput} payload - Actual task and ranked choices. */
    judge(payload) { input = payload; return ['public:other']; },
  });
  assert.equal(input.intent, 'Draw the notes');
  assert.deepEqual(report.results.map(r => r.name), ['exact', 'ours', 'other', 'first']);
  assert.equal(report.results[1].source, 'catalog');
  assert.deepEqual(report.results[1].matches, [1]);
  assert.deepEqual(report.warnings, []);
});

test('use only observed tags, cap the search budget and never expand a filter by itself', async () => {
  const provider = {
    id: 'docs', inspect: verified,
    /** @type {SearchProvider['search']} */
    search: () => [{ name: 'guide', keywords: ['label', 'extra'] }],
  };
  const providers = [provider];
  const seed = ['first', 'two', 'three', 'four', 'five', 'six', 'seven'];
  const report = await discover([...seed, 'FIRST'], { providers });
  assert.deepEqual(report.queries, [...seed, 'keywords:label']);
  const strict = await discover(['keywords:specific'], { providers });
  assert.deepEqual(strict.queries, ['keywords:specific']);
  const aliases = { first: 'alpha', two: 'beta', alpha: 'recursive' };
  const full = await discover(seed, { providers, aliases });
  assert.deepEqual(full.queries, [...seed, 'alpha']);
  const expanded = await discover(['first'], { providers, aliases });
  assert.deepEqual(expanded.queries, ['first', 'alpha', 'keywords:label', 'keywords:extra']);
  const empty = await discover(['plugin system'], { providers: [{
    id: 'empty',
    /** @type {SearchProvider['search']} */
    search: () => [],
  }] });
  assert.deepEqual(empty.queries, ['plugin system']);
});

test('use the shared request limit for verification and preserve rank across responses', async () => {
  let active = 0, busiest = 0;
  const items = Array.from({ length: 10 }, (_, i) => ({ name: 'item-' + i }));
  /** @type {SearchProvider[]} */
  const providers = ['one', 'two'].map(id => ({
    id,
    /** Supply a full shortlist across the two providers. */
    search: () => items,
    /** Keep each request pending while the queue schedules the next one. */
    async inspect() {
      busiest = Math.max(busiest, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return verified();
    },
  }));
  const report = await discover(['task'], { providers });
  assert.equal(busiest, 4);
  assert.deepEqual(report.results.map(hit => hit.name), items.flatMap(item => [item.name, item.name]));
});

test('limit judging to twenty, reject unknown IDs and verify only the final candidates', async () => {
  const checked = [];
  const provider = {
    id: 'plugins',
    /** @type {SearchProvider['search']} */
    search: () => Array.from({ length: 60 }, (_, i) => ({ name: 'item-' + i })),
    /** @type {SearchProvider['inspect']} */
    inspect({ name }) {
      checked.push(name);
      return { status: name === 'item-19' ? 'archived' : 'verified' };
    },
  };
  const options = { providers: [provider], limit: 1 };
  let size;
  const report = await discover(['operation'], {
    ...options,
    /** @param {JudgeInput} input - Pool limited to the top 20 entries. */
    judge({ candidates }) {
      size = candidates.length;
      return [candidates[19].id, candidates[17].id];
    },
  });
  assert.equal(size, 20);
  assert.deepEqual(checked, ['item-19', 'item-17']);
  assert.equal(report.results[0].name, 'item-17');
  assert.equal(report.excluded[0].status, 'archived');
  for (const judge of [() => ['plugins:item-20'], () => { throw Error('private data'); }, () => null]) {
    const fallback = await discover(['operation'], { ...options, judge });
    assert.equal(fallback.results[0].name, 'item-0');
    assert.match(fallback.warnings.join(), /Judge/);
    assert.doesNotMatch(JSON.stringify(fallback), /private data/);
  }
});

test('isolate provider errors and do not infer verification from a search result', async () => {
  const broken = {
    id: 'broken',
    /** A failing search must keep private details out of the report. */
    search() { throw Error('sensitive failure'); },
    /** Simulate a malformed response from a catalog. */
    catalog: () => null,
  };
  const partial = {
    id: 'partial',
    /** A public hit cannot assert its own verification status. */
    search: () => [null, {}, { name: 'bad', status: 'verified' }],
  };
  const working = {
    id: 'working',
    /** @type {SearchProvider['search']} */
    search: () => [{ name: 'ok' }],
    inspect: verified,
  };
  const invalid = {
    id: 'invalid',
    /** @type {SearchProvider['search']} */
    search: () => [{ name: 'unconfirmed' }],
    /** An unrecognized response cannot confirm the candidate. */
    inspect: () => ({ status: 'probably' }),
  };
  const report = await discover(['task'], { providers: [broken, partial, working, invalid], prefer: ['a'], verifiedOnly: true });
  assert.deepEqual(report.results.map(r => r.name), ['ok']);
  assert.deepEqual(report.excluded.map(item => [item.provider, item.status]), [
    ['invalid', 'metadata-unavailable'], ['partial', 'unknown'],
  ]);
  assert.match(report.warnings.join(), /broken: Search 1 failed/);
  assert.match(report.warnings.join(), /partial: Search 1 returned invalid/);
  assert.doesNotMatch(JSON.stringify(report), /sensitive failure/);
});

test('offline searches skip network providers and share no cache across calls', async () => {
  const requests = [];
  const network = {
    id: 'network',
    /** @type {SearchProvider['search']} */
    search(term) {
      requests.push(term);
      return [];
    },
  };
  const caches = [];
  const local = {
    id: 'local', supportsOffline: true,
    /** @type {SearchProvider['search']} */
    search(term, { cache }) {
      caches.push(cache);
      return [{ name: 'tool', keywords: ['cached'] }];
    },
  };
  for (let i = 0; i < 2; i++) {
    const report = await discover(['query'], { providers: [network, local], offline: true, enrich: false });
    assert.equal(report.results[0].status, 'unknown');
    assert.match(report.warnings.join(), /network: Skipped/);
  }
  assert.deepEqual(requests, []);
  assert.equal(caches.length, 2);
  assert.notEqual(caches[0], caches[1]);
});

test('stop with a full offline shortlist unless verification is required', async () => {
  const checks = [];
  const local = {
    id: 'local', supportsOffline: true,
    /** @type {SearchProvider['search']} */
    search: () => [{ name: 'cached' }, { name: 'confirmed' }],
    /** @type {SearchProvider['inspect']} */
    inspect({ name }) {
      checks.push(name);
      return { status: name === 'cached' ? 'unknown' : 'verified' };
    },
  };
  const options = { providers: [local], offline: true, limit: 1 };
  const ordinary = await discover(['query'], options);
  assert.deepEqual(checks, ['cached']);
  assert.equal(ordinary.results[0].name, 'cached');
  const verified = await discover(['query'], { ...options, verifiedOnly: true });
  assert.equal(verified.results[0].name, 'confirmed');
});

test('reject invalid configurations before any provider starts', async () => {
  const requests = [];
  const provider = {
    id: 'test',
    /** @type {SearchProvider['search']} */
    search(term) {
      requests.push(term);
      return [];
    },
  };
  for (const providers of [[], [provider, provider], [provider, {}], [provider, { id: 'bad', search: 3 }]]) {
    await assert.rejects(discover(['task'], { providers }), TypeError);
  }
  for (const option of [{ judge: 'cloud' }, { intent: '' }]) {
    await assert.rejects(discover(['task'], { providers: [provider], ...option }), TypeError);
  }
  assert.deepEqual(requests, []);
  assert.equal(npmProvider().id, 'npm');
});

test('expand a public task once and keep the original query and exact match first', async () => {
  const calls = [];
  /** @type {SearchProvider} */
  const provider = {
    id: 'public',
    search(term) {
      calls.push(term);
      return term === 'logger'
        ? [{ name: 'generic' }, { name: 'logger' }]
        : [{ name: 'transport', readme: 'A logger for Slack webhooks.' }];
    },
    inspect: verified,
  };
  const options = { providers: [provider], enrich: false, ai: false, intent: 'Send logs to Slack using Redis' };
  const local = await discover(['logger'], { ...options, expandIntent: false });
  assert.deepEqual(local.queries, ['logger']);
  assert.deepEqual(calls, ['logger']);
  const report = await discover(['logger'], options);
  assert.deepEqual(calls, ['logger', 'logger', 'slack logger']);
  assert.deepEqual(report.queries, ['logger', 'slack logger']);
  assert.deepEqual(report.results.map(hit => hit.name), ['logger', 'transport', 'generic']);
  assert.deepEqual(report.results[1].matches, [1]);
  assert.deepEqual(report.ai.phrases, []);
  assert.ok(!JSON.stringify(report).includes('Redis'));
});

test('respect intent expansion limits, offline mode and filters', async () => {
  const provider = { id: 'public', supportsOffline: true, search: () => [] };
  const options = { providers: [provider], enrich: false, intent: 'Store in SQLite' };
  for (const terms of [['keywords:cache'], ['@team/cache'], ['cache', 'sqlite cache'],
    ['cache', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']]) {
    assert.deepEqual((await discover(terms, options)).queries, terms);
  }
  assert.deepEqual((await discover(['cache'], { ...options, offline: true })).queries, ['cache']);
  for (const intent of ['Use https://example.org', 'Use token=ABC', 'Use @private/cache', 'Use keywords:private']) {
    assert.deepEqual((await discover(['cache'], { ...options, intent })).queries, ['cache']);
  }
  const expanded = await discover(['cache'], { ...options, intent: 'Store in sqlite.' });
  assert.deepEqual(expanded.queries, ['cache', 'sqlite cache']);
  const conversion = { ...options, intent: 'Convert WAV into MP3' };
  const formats = ['audio converter', 'wav to mp3'];
  assert.deepEqual((await discover(['audio converter'], conversion)).queries, formats);
  assert.deepEqual((await discover(formats, conversion)).queries, formats);
  await assert.rejects(discover(['cache'], { expandIntent: true }), /intent/);
  await assert.rejects(discover(['cache'], { expandIntent: 'false' }), /boolean/);
});
