/** @file Check automatic phrases across providers and platforms. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { discover } from 'agent-packages';
import { alternatives } from '../src/expand.js';

const items = [
  { id: 'one', name: 'one', description: 'Manage MCP servers and MCP server configurations.' },
  { id: 'two', name: 'two', description: 'Read an MCP server configuration.' },
];

test('find a documented package through a contextual query without the local model', async () => {
  const calls = [];
  const provider = {
    id: 'registry',
    search(term) {
      calls.push(term);
      if (term === 'mcp config') return items;
      if (term === 'mcp server configurations') return [{
        name: '@mcp-layer/config', description: 'Discover MCP server configurations.',
        readme: 'Read MCP config files across multiple tools and normalize the settings.',
      }];
      return [];
    },
  };
  const report = await discover(['mcp config'], { providers: [provider], ai: false });
  assert.equal(report.queries[1], 'mcp server configurations');
  assert.deepEqual(calls, report.queries);
  const target = report.results.find(item => item.name === '@mcp-layer/config');
  assert.deepEqual(target.matches, [1]);
  assert.match(target.evidence, /MCP config files/);
  assert.deepEqual(report.ai.phrases, []);
});

test('expand programming abbreviations with the packaged dictionary alone', () => {
  const terms = ['fs watcher', 'db client', 'mcp config'];
  const phrases = alternatives([{ items: [] }, { items: [] }, { items }], terms, terms, new Map());
  assert.deepEqual(phrases, ['filesystem watcher', 'database client', 'mcp server configurations',
    'mcp configurations', 'mcp configuration']);
});

test('limit system suggestions to public words and avoid unrelated dictionary completions', () => {
  const terms = ['git repo', 'http auth', 'sched jobs'];
  const native = new Map([
    ['repo', ['report', 'repository']], ['auth', ['authorization', 'author', 'authentic']],
    ['sched', ['schedule', 'scheduled', 'scheduling', 'sched:filter']],
  ]);
  const pages = terms.map(() => ({ items: [{ id: 'p', description: 'Report repository authorization. Schedule jobs.' }] }));
  assert.deepEqual(alternatives(pages, terms, terms, native), [
    'git repository', 'http authentication', 'http authorization', 'schedule jobs',
  ]);
});

test('keep context local to the provider and count each repository once', async () => {
  const queries = [[], []];
  const providers = queries.map((calls, i) => ({
    id: 'provider' + i,
    search(term) {
      calls.push(term);
      return i ? items.map(item => ({ ...item, repository: 'https://github.com/team/one' })) : items;
    },
  }));
  await discover(['mcp config'], { providers, ai: false });
  assert.ok(queries[0].includes('mcp server configurations'));
  assert.ok(!queries[1].some(term => term.includes('server')));
});

test('respect explicit aliases, filters, disabled enrichment and the search limit', async () => {
  const providers = [{ id: 'local', search: () => items }];
  const options = { providers, ai: false };
  const terms = ['mcp config', 'keywords:config', '@scope/config', 'one', 'two', 'three'];
  const report = await discover(terms, { ...options, aliases: { config: 'configuration' } });
  assert.deepEqual(report.queries, [...terms, 'mcp configuration', 'mcp server configurations']);
  assert.deepEqual((await discover(terms, { ...options, enrich: false })).queries, terms);
  const exact = ['@scope/config', 'keywords:config', 'mcp-config'];
  assert.deepEqual((await discover(exact, options)).queries, exact);
});
