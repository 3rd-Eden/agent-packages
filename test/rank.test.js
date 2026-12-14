/** @file Check how the shared ranker combines independent searches and local evidence. */
/** @import { SearchProvider } from 'agent-packages' */

import './fixtures/no-ai.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { discover } from 'agent-packages';

test('use the best position per query across providers and keep votes from other queries', async () => {
  const shared = { name: 'shared', repository: 'https://github.com/team/shared' };
  const repeated = { name: 'repeated' };
  /** @type {SearchProvider} */
  const registry = {
    id: 'registry', source: 'registry',
    /** Return one candidate for both queries. */
    search: term => term === 'read'
      ? [{ name: 'first' }, shared, repeated]
      : [{ name: 'second' }, repeated],
  };
  /** @type {SearchProvider} */
  const mirror = {
    id: 'mirror', source: 'mirror', mergeWith: 'registry',
    /** Give the shared release a better position for just one query. */
    search: term => term === 'read' ? [shared] : [],
  };

  const { results } = await discover(['read', 'decode'], { providers: [registry, mirror] });
  assert.deepEqual(results.map(item => item.name), ['repeated', 'first', 'shared', 'second']);
  assert.deepEqual(results[0].matches, [0, 1]);
  assert.deepEqual(results[2].matches, [0]);
  assert.deepEqual(results[2].sources, ['registry', 'mirror']);
});

test('prefer documented operations over matching keywords and an incidental mention', async () => {
  /** @type {SearchProvider} */
  const provider = {
    id: 'directory',
    /** Only one query finds these packages. The second query supplies more context. */
    search: term => term === 'color filters' ? [
      {
        name: 'gallery', description: 'Photo gallery using color filters and image processing',
        keywords: ['color', 'filters', 'image', 'processing'], readme: 'Browse your albums.',
      },
      { name: 'prism', readme: 'Apply color filters to pixels.\n\nCompose an image processing pipeline.' },
    ] : [],
  };

  const { results } = await discover(['color filters', 'image processing'], { providers: [provider], enrich: false });
  assert.deepEqual(results.map(item => item.name), ['prism', 'gallery']);
  assert.deepEqual(results.map(item => item.matches), [[0], [0]]);
  assert.match(results[0].evidence, /color filters|image processing/);
  assert.equal(results[1].evidence, undefined);
});

test('use word order to distinguish conversion directions when providers tie', async () => {
  /** @type {SearchProvider[]} */
  const providers = [
    {
      id: 'first',
      /** Supply the encoder first for both queries. */
      search: () => [{ name: 'text-to-morse' }],
    },
    {
      id: 'second',
      /** Supply the decoder second for both queries. */
      search: () => [{ name: 'morse-to-text' }],
    },
  ];
  const forward = await discover(['morse to text'], { providers });
  const reverse = await discover(['text to morse'], { providers });
  assert.equal(forward.results[0].name, 'morse-to-text');
  assert.equal(reverse.results[0].name, 'text-to-morse');
});

test('use a matching repository README without changing the release or its owner', async () => {
  const pkg = { name: 'prism', repository: 'https://github.com/team/prism' };
  /** @type {SearchProvider} */
  const registry = {
    id: 'registry',
    /** Supply the version and one keyword. */
    search: () => [{ name: 'viewer' }, { ...pkg, version: '1.2.3', keywords: ['color'] }],
  };
  /** @type {SearchProvider} */
  const directory = {
    id: 'directory', mergeWith: 'registry',
    /** Only the repository supplies the documentation. */
    search: () => [{ name: 'camera' }, { ...pkg, owners: ['alice'], readme: 'Apply color filters to a photo.' }],
  };
  for (const providers of [[registry, directory], [directory, registry]]) {
    const report = await discover(['color filters'], { providers, prefer: ['alice'], enrich: false });
    const [first] = report.results;
    assert.equal(first.name, 'prism');
    assert.equal(first.provider, 'registry');
    assert.equal(first.version, '1.2.3');
    assert.equal(first.preferred, false);
    assert.match(first.evidence, /color filters/);
  }
});
