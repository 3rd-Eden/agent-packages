/** @file Exercise model suggestions and documentation ranking without an installed model. */
/** @import { SearchProvider } from 'agent-packages' */

import assert from 'node:assert/strict';
import test from 'node:test';
import { discover } from 'agent-packages';
import { hasFM, suggest } from '../src/ai.js';
import { plan } from '../src/queries.js';
import { rank } from '../src/rank.js';
import { collect } from '../src/search.js';

test('default to automatic model detection and skip unnecessary work', async t => {
  const setting = process.env.AGENT_PACKAGES_AI;
  delete process.env.AGENT_PACKAGES_AI;
  t.after(() => {
    if (setting !== undefined) process.env.AGENT_PACKAGES_AI = setting;
  });
  const providers = [{
    id: 'local',
    /** A single result needs no judge. */
    search: () => [{ name: 'reader' }],
  }];
  const expected = hasFM() ? 'skipped' : 'unavailable';
  const report = await discover(['keywords:file'], { providers });
  assert.deepEqual(report.ai, { expansion: expected, phrases: [], judge: expected });
  assert.deepEqual(report.queries, ['keywords:file']);
});

test('expand only public phrases and keep one search for observed tags', async () => {
  const warnings = new Set();
  const input = plan(['read bytes', 'keywords:file', '@group', 'decode records', 'parse stream'], {
    intent: 'private task', aliases: { 'read bytes': 'read buffer' }, prefer: ['alice'],
  });
  let prompt;
  const result = await suggest(input, warnings, async request => {
    prompt = JSON.parse(request.prompt);
    return { operation: 'split records', mechanism: 'byte framing' };
  });
  assert.deepEqual(prompt, { terms: ['read bytes', 'decode records', 'parse stream'] });
  assert.deepEqual(result, { expansion: 'completed', phrases: ['split records'] });
  assert.equal(warnings.size, 0);
  for (const original of [['keywords:stream'], ['@group'], [...input.terms, 'extra']]) {
    const skipped = await suggest(plan(original, {}), warnings, assert.fail);
    assert.deepEqual(skipped, { expansion: 'skipped', phrases: [] });
  }
});

test('discard unsafe and repeated phrases and keep the original plan after failure', async () => {
  const input = plan(['read bytes'], { aliases: { 'read bytes': 'decode data' } });
  const warnings = new Set();
  for (const operation of ['keywords:stream', '--offline', 'https://example.org', 'read\nlines',
    '@scope/name', 'Read Bytes', 'DECODE DATA', 1, 'a '.repeat(60), 'byte FRAMING']) {
    const result = await suggest(input, warnings, async () => ({ operation, mechanism: 'byte framing' }));
    assert.equal(result.phrases.length, 1);
    assert.equal(result.phrases[0].toLowerCase(), 'byte framing');
  }
  const failed = await suggest(input, warnings, async () => { throw Error('private task'); });
  assert.deepEqual(failed, { expansion: 'failed', phrases: [] });
  assert.deepEqual(input.terms, ['read bytes', 'decode data']);
  assert.equal(warnings.size, 1);
  assert.doesNotMatch([...warnings].join(), /private task/);
});

test('review a deep match on an alternate phrase and require independent support for the caller', async () => {
  const input = plan(['audio editing', 'sound editor'], {});
  const warnings = new Set();
  const { phrases } = await suggest(input, warnings, async () => ({
    operation: 'slice audio waveforms', mechanism: 'sample processing sound',
  }));
  const calls = [];
  const copies = Array.from({ length: 44 }, (_, i) => ({
    name: 'adapter-' + i, repository: 'https://example.org/one',
  }));
  /** @type {SearchProvider} */
  const source = {
    id: 'source', source: 'one',
    /** A monorepo and a package with unrelated documentation precede the useful hit. */
    search(term, { keyword }) {
      if (keyword) return [];
      if (term === 'slice audio waveforms') return [{ name: 'unrelated' }, ...copies, { name: 'crescent' }];
      return [{ name: 'picker', keywords: ['music'] }];
    },
    /** Only one document connects a suggested term to the requested subject. */
    readme({ name }) {
      calls.push(name);
      if (name === 'crescent') return 'Slice audio clips.\n\nExport the audio to a file.';
      if (name === 'unrelated') return 'Slice waveforms.\n\nSample processing for laboratory data.';
      return 'Select an item.';
    },
  };
  const providers = [source, { id: 'mirror', source: 'two', search: source.search }];
  const search = await collect(providers, { ...input, terms: [...input.terms, ...phrases] }, {
    warnings, offline: false, enrich: true,
  });
  for (const provider of providers) {
    const pages = search.lists.filter(page => page.source === provider.source);
    assert.deepEqual(pages.map(page => page.term), [...input.terms, ...phrases, 'keywords:music']);
  }
  const { ordered } = await rank(search, input, 20, 12);
  assert.ok(calls.includes('crescent'));
  assert.ok(calls.length <= 12);
  assert.equal(ordered[0].name, 'crescent');
  assert.match(ordered[0].evidence, /Slice audio/);
  assert.equal(ordered.find(item => item.name === 'unrelated').evidence, undefined);
  assert.equal(warnings.size, 0);
});

test('disable both local steps while retaining tag discovery and a caller-supplied judge', async () => {
  const options = {
    ai: false,
    providers: [{
      id: 'reader',
      /** Supply two distinct hits and an observed tag. */
      search: () => [{ name: 'first', keywords: ['file'] }, { name: 'second' }],
    }],
  };
  const report = await discover(['read data'], options);
  assert.deepEqual(report.ai, { expansion: 'off', phrases: [], judge: 'off' });
  assert.deepEqual(report.queries, ['read data', 'keywords:file']);
  const custom = await discover(['read data'], { ...options, judge: () => ['reader:second'] });
  assert.equal(custom.ai.judge, 'custom');
  assert.equal(custom.results[0].name, 'second');
  await assert.rejects(discover(['read data'], { ...options, judge: 'fm' }), TypeError);
  await assert.rejects(discover(['read data'], { ...options, ai: 'yes' }), TypeError);
});

test('keep the caller subject in model suggestions and ignore unrelated filters', async () => {
  const input = plan(['mcp config', 'keywords:file', '@read'], {});
  const result = await suggest(input, new Set(), async () => ({
    operation: 'read MCP config', mechanism: 'file read',
  }));
  assert.deepEqual(result.phrases, ['read MCP config']);
});

test('protect metadata matches from crowded model pages before judging', async () => {
  const input = plan(['mcp config'], {});
  const model = ['read mcp config', 'file read'];
  const context = 'mcp server configurations';
  for (const budget of [12, 40, 60]) {
    const calls = new Set();
    const provider = {
      id: 'registry',
      search(term) {
        const items = Array.from({ length: 60 }, (_, i) => ({ name: term.replaceAll(' ', '-') + '-' + i }));
        if (term === 'mcp config') {
          for (const item of items) item.name = item.name.replace('mcp-config', 'tool');
          items[58] = { name: 'caller', description: 'Read an MCP config.' };
        } else if (term === context) {
          for (const item of items) item.name = item.name.replace('mcp-server-configurations', 'server');
          items[39] = { name: '@mcp-layer/config', description: 'Manage MCP server configurations.' };
        }
        return items;
      },
      readme({ name }) {
        calls.add(name);
        if (name === '@mcp-layer/config') return 'Discover MCP config files across clients.';
      },
    };
    const search = await collect([provider], { ...input, terms: [...input.terms, ...model, context] },
      { warnings: new Set(), offline: false, enrich: false });
    const { ordered } = await rank(search, input, 20, budget, model);
    assert.ok(calls.has('caller'));
    assert.ok(calls.has('@mcp-layer/config'));
    assert.ok(calls.size <= budget);
    assert.ok(ordered.slice(0, 20).some(item => item.name === '@mcp-layer/config' && item.evidence));
  }
});

test('prefer a documented abbreviation expansion over a generic phrase from the model', async () => {
  const input = plan(['mcp config'], {});
  const provider = {
    id: 'registry',
    search(term) {
      if (term === 'read mcp config') return [
        { name: 'generic', description: 'Read config', readme: 'Read config files. Read config files.' },
      ];
      if (term === 'mcp configuration') return [
        { name: 'specific', description: 'MCP configuration', readme: 'Manage MCP configuration files.' },
      ];
      return [];
    },
  };
  const search = await collect([provider], { ...input, terms: [...input.terms, 'read mcp config', 'mcp configuration'] },
    { warnings: new Set(), offline: false, enrich: false });
  const { ordered } = await rank(search, input, 20, 'all', ['read mcp config']);
  assert.equal(ordered[0].name, 'specific');
});
