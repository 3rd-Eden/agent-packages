/** @file Exercise documentation retrieval, ranking, judging and result limits. */
/** @import { SearchProvider } from 'agent-packages' */

import './fixtures/no-ai.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { discover, githubProvider } from 'agent-packages';
import { repositories } from './fixtures/github.js';
import { registry } from './fixtures/registry.js';

test('move a README match from below the judge cutoff into the shortlist', async () => {
  const calls = [];
  const checked = [];
  const items = Array.from({ length: 30 }, (_, i) => ({ name: 'tool-' + i }));
  /** @type {SearchProvider} */
  const provider = {
    id: 'index',
    /** Supply the same page twice so the lookup budget must apply after merging. */
    search: () => items,
    /** Supply documentation for an otherwise opaque package. */
    readme(item, { signal }) {
      assert.equal(signal.aborted, false);
      calls.push(item.name);
      if (item.name === 'tool-24') return [
        '# Overview', '![build](https://badges.invalid/build)',
        'The [stream parser](https://docs.invalid/) reads delimited files. ' + 'Detail. '.repeat(50),
        'A private tail that must stay out of the report.',
      ].join('\n\n');
    },
    /** Only the winning item needs verification. */
    inspect(item) {
      checked.push(item.name);
      return { status: 'verified' };
    },
  };
  let choices;
  const report = await discover(['stream parser', 'read delimited files'], {
    providers: [provider], limit: 1, readmeLimit: 25,
    /** Observe the documentation the judge actually receives. */
    judge({ candidates }) {
      choices = candidates;
      return [];
    },
  });
  assert.equal(calls.length, 25);
  assert.equal(new Set(calls).size, 25);
  assert.equal(choices.length, 20);
  assert.equal(choices[0].id, 'index:tool-24');
  assert.deepEqual(checked, ['tool-24']);
  assert.match(report.results[0].evidence, /stream parser/);
  assert.equal(report.results[0].evidence, choices[0].evidence);
  assert.ok(choices[0].evidence.length <= 200);
  assert.doesNotMatch(JSON.stringify([choices, report]), /private tail|\.invalid|readme/i);
});

test('value independent support for the subject only after a passage matches the operation', async () => {
  const readme = 'Convert audio samples.';
  /** @type {SearchProvider} */
  const provider = {
    id: 'catalog',
    /** The first two documents repeat a line or just one of the query words. */
    search: () => [
      { name: 'note', readme: (readme + '\n\n').repeat(5) },
      { name: 'list', readme: 'Browse audio.\n\nPlay audio.\n\nOrganize audio.' },
      { name: 'wave', readme: readme + '\n\nChoose audio inputs.\n\nWrite audio to the output.' },
    ],
  };
  const { results } = await discover(['convert audio'], { providers: [provider] });
  assert.equal(results[0].name, 'wave');
  assert.equal(results[0].evidence, readme);
  assert.equal(results.find(item => item.name === 'list').evidence, undefined);
});

test('use the README budget across independent pages and keep fallback order on failure', async () => {
  const calls = [];
  /** @type {SearchProvider} */
  const provider = {
    id: 'directory',
    /** Supply different hits for alternate phrases. */
    search: term => term === 'read rows' ? [{ name: 'first' }, { name: 'second' }] : [{ name: 'third' }],
    /** One source fails and another has no document. */
    readme({ name }) {
      calls.push(name);
      if (name === 'first') throw new Error('private error');
      return null;
    },
  };
  const options = { providers: [provider], readmeLimit: 2 };
  const report = await discover(['read rows', 'parse stream'], options);
  assert.deepEqual(calls, ['first', 'third']);
  assert.match(report.warnings.join(), /README/);
  assert.doesNotMatch(JSON.stringify(report), /private error/);
  const disabled = await discover(['read rows', 'parse stream'], { ...options, readmeLimit: 0 });
  assert.deepEqual(disabled.results, report.results);
  assert.equal(calls.length, 2);
  for (const readmeLimit of [-1, 1.5, '61', 'many', null, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(discover(['read rows'], { ...options, readmeLimit }), RangeError);
  }
  await assert.rejects(discover(['read rows'], { providers: [{ ...provider, readme: true }] }), TypeError);
});

test('tags can find a candidate but cannot promote it or an owner without supporting text', async () => {
  const tags = ['color', 'filters'];
  /** @type {SearchProvider} */
  const provider = {
    id: 'directory',
    /** Both follow-up pages return the same unrelated candidate. */
    search: (term, { keyword }) => keyword
      ? [{ name: 'gallery', keywords: tags, readme: 'Browse albums.' }]
      : [{ name: 'renderer', keywords: tags }],
    /** No candidate offers the whole operation in one passage. */
    catalog: () => [
      { name: 'empty', owners: ['alice'], keywords: tags },
      { name: 'notes', owners: ['alice'], keywords: tags, readme: 'Pick a color.\n\nApply database filters.' },
    ],
  };
  const report = await discover(['color filters'], { providers: [provider], prefer: ['alice'] });
  assert.deepEqual(report.queries, ['color filters', 'keywords:color', 'keywords:filters']);
  assert.deepEqual(report.results.map(item => item.name), ['renderer', 'gallery']);
  assert.ok(report.results.every(item => !item.evidence));
});

test('ignore copied descriptions, badges, navigation, installation and unrelated list items', async () => {
  const description = 'A UI component that uses matrix transforms.';
  /** @type {SearchProvider} */
  const provider = {
    id: 'docs',
    /** Contrast common incidental mentions with a documented API. */
    search: () => [
      { name: 'view', description, readme: [
        '# Matrix transforms', description, '![matrix transforms](https://badges.invalid)',
        '[Matrix transforms](#matrix)', '```sh\nnpm install matrix-transforms\n```',
        '- A matrix\n- SVG transforms',
      ].join('\n\n') },
      { name: 'atlas', readme: 'Introduction. '.repeat(30) + 'Apply matrix transforms to each input point.' },
    ],
  };
  const { results } = await discover(['matrix transforms'], { providers: [provider] });
  assert.equal(results[0].name, 'atlas');
  assert.match(results[0].evidence, /Apply matrix transforms/);
  assert.equal(results[1].evidence, undefined);
});

test('keep a GitHub candidate when its README is missing or rate limited', async t => {
  const { github } = await repositories(t, { '"read headers"': ['team/a', 'team/b'] }, {
    'team/a': { name: 'reader' }, 'team/b': { name: 'decoder' },
  }, { 'team/a': 404, 'team/b': 429 });
  const report = await discover(['read headers'], { providers: [githubProvider({ github })] });
  assert.deepEqual(report.results.map(hit => hit.name), ['reader', 'decoder']);
  assert.match(report.warnings.join(), /GITHUB_TOKEN/);
  assert.ok(report.results.every(hit => !hit.evidence));
});

test('read a package once, reuse its verified release offline and avoid unnecessary GitHub reads', async t => {
  const seen = await registry(t, new Map([
    ['parse logs', [{ name: 'reader', links: { repository: 'https://github.com/published/reader' } }]],
  ]), { reader: 'Parse logs and return a stream of events.' });
  const { github, calls } = await repositories(t, { '"parse logs"': ['published/reader'] }, {
    'published/reader': { name: 'reader' },
  });
  const report = await discover(['parse logs'], { github });
  assert.equal(report.results[0].provider, 'npm');
  assert.match(report.results[0].evidence, /Parse logs/);
  assert.equal(seen.filter(u => u.pathname === '/reader').length, 1);
  assert.ok(calls.every(u => !u.pathname.endsWith('/readme')));
  const counts = [seen.length, calls.length];
  const cached = await discover(['parse logs'], { offline: true, github });
  assert.equal(cached.results[0].evidence, report.results[0].evidence);
  assert.deepEqual([seen.length, calls.length], counts);
});

test('merge a verified repository redirect and fill the vacant place', async () => {
  const current = 'https://github.com/team/tool';
  /** @type {SearchProvider} */
  const releases = {
    id: 'releases', source: 'registry',
    /** Declare an old repository location. */
    search: () => [{ name: 'prism', repository: current + '.js', version: '2.0.0' }, { name: 'other' }],
    /** Resolve the previous location during inspection. */
    inspect: item => ({ status: 'verified', repository: item.name === 'prism' ? current : null }),
  };
  /** @type {SearchProvider} */
  const mirror = {
    id: 'mirror', source: 'repository', mergeWith: 'releases',
    /** Supply the new repository location. */
    search: () => [{ name: 'prism', repository: current }],
    /** Confirm that the current repository is available. */
    inspect: () => ({ status: 'verified' }),
  };
  const report = await discover(['pixels'], { providers: [mirror, releases], limit: 2 });
  assert.deepEqual(report.results.map(item => item.name), ['prism', 'other']);
  assert.deepEqual(report.results[0].sources, ['repository', 'registry']);
  assert.equal(report.results[0].version, '2.0.0');
});

test('review past both old count limits and honor explicit caps', async () => {
  for (const [readmeLimit, expected] of [[undefined, 120], ['all', 120], [75, 75], [0, 0]]) {
    const calls = new Set();
    const signals = new Set();
    const provider = {
      id: 'catalog',
      search(term) {
        return Array.from({ length: 60 }, (_, i) => ({ name: (term === 'read samples' ? 'first-' : 'second-') + i }));
      },
      readme(item, { signal }) {
        calls.add(item.name);
        signals.add(signal);
        if (item.name === 'first-59') return 'Extract audio samples and read waveform data.';
      },
    };
    const report = await discover(['read samples', 'extract audio'], {
      providers: [provider], enrich: false, readmeLimit,
    });
    assert.equal(calls.size, expected);
    assert.equal(signals.size, expected);
    if (expected === 120) assert.equal(report.results[0].name, 'first-59');
  }
});

test('keep standalone integration labels without URLs, badges or navigation', async () => {
  const provider = {
    id: 'local',
    search: () => [
      { name: 'menu', readme: '## Navigation\n\n- [Slack](https://example.org)' },
      { name: 'footer', readme: '## Drivers\n\n## Help\n\n[Slack](https://example.org)' },
      { name: 'badge', readme: '## Plugins\n\n[![Slack](https://example.org)](https://example.org)' },
      { name: 'anchor', readme: '## Plugins\n\n[Slack](#docs)' },
      { name: 'appenders', readme: 'Optional appenders are available:\n\n- [SMTP](https://example.org)\n- [Slack](https://example.org)' },
      { name: 'adapter', readme: '## Integrations\n\n[Slack](https://example.org)' },
    ],
  };
  const report = await discover(['slack'], { providers: [provider], enrich: false });
  assert.deepEqual(report.results.filter(hit => hit.evidence).map(hit => [hit.name, hit.evidence]).sort(),
    [['adapter', 'Slack'], ['appenders', 'Slack']]);
  assert.ok(!JSON.stringify(report).includes('example.org'));
});
