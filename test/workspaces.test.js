/** @file Exercise workspace discovery with real Octokit and npm clients on loopback. */

import './fixtures/no-ai.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { discover, githubProvider, npmProvider } from 'agent-packages';
import { repositories } from './fixtures/github.js';
import { registry } from './fixtures/registry.js';

test('discover a published pnpm child once across terms and use its own README', async t => {
  const name = '@mcp-layer/config';
  const npm = await registry(t, new Map([['mcp config', []], ['config', []]]), {}, {
    [name]: { repository: 'git+https://github.com/3rd-Eden/mcp-layer.git', engines: { node: '>=22' } },
  });
  const slug = '3rd-Eden/mcp-layer';
  const { github, calls } = await repositories(t, { '"mcp config"': [slug], '"config"': [slug] }, {
    [slug]: { name: 'workspace-root', private: true, packageManager: 'pnpm@8.0.0' },
    [slug + '/pnpm-workspace.yaml']: "packages:\n  - 'packages/*'\n  - '!packages/excluded'",
    [slug + '/packages/excluded/package.json']: { name: 'excluded' },
    [slug + '/outside/config/package.json']: { name: 'outside' },
    [slug + '/packages/attach/package.json']: { name: '@mcp-layer/attach', description: 'Attach to an MCP server' },
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) =>
      [slug + '/packages/other-' + i + '/package.json', { private: true, name: 'other-' + i }])),
    [slug + '/packages/config/package.json']: { name, version: '3.0.0', dependencies: { helper: 'workspace:*' } },
    [slug + '/packages/config/README.md']: 'Discover MCP config files across multiple tools.',
  });
  const report = await discover(['mcp config', 'config'], { github, enrich: false, verifiedOnly: true });
  assert.deepEqual(report.warnings, []);
  assert.equal(report.results.length, 1);
  const [hit] = report.results;
  assert.equal(hit.name, name);
  assert.equal(hit.version, '2.0.0');
  assert.equal(hit.provider, 'npm');
  assert.equal(hit.node, '>=22');
  assert.equal(hit.directory, 'packages/config');
  assert.equal(hit.status, 'verified');
  assert.deepEqual(hit.sources, ['registry', 'github']);
  assert.deepEqual(hit.matches, [0, 1]);
  assert.match(hit.evidence, /across multiple tools/);
  assert.equal(calls.filter(u => u.pathname.includes('/git/trees/')).length, 1);
  assert.equal(calls.filter(u => /\/packages\/.*\/package.json/.test(decodeURIComponent(u.pathname))).length, 6);
  assert.ok(calls.every(u => !/excluded|outside|\/readme$/.test(u.pathname)));
  assert.equal(npm.filter(u => !u.pathname.includes('/-/v1/search')).length, 1);
  const before = npm.length;
  const alone = await discover(['mcp config'], { providers: [githubProvider({ github })], enrich: false });
  assert.deepEqual(alone.results, []);
  assert.equal(npm.length, before);
});

test('accept npm, Yarn and Lerna declarations and verify each release before inclusion', async t => {
  const npm = await registry(t, new Map([['read', [
    { name: 'reader', version: '2.0.0', links: { repository: 'https://github.com/team/npm' } },
  ]]]), {}, {
    reader: { repository: { url: 'https://github.com/team/npm', directory: 'packages/reader' } },
    retired: { repository: 'https://github.com/team/yarn', deprecated: 'use reader' },
    another: { repository: 'https://github.com/team/lerna' },
    unrelated: { repository: 'https://github.com/other/project' },
    wrong: { repository: { url: 'https://github.com/team/npm', directory: 'packages/other' } },
  });
  const { github } = await repositories(t, { '"read"': ['team/npm', 'team/yarn', 'team/lerna'] }, {
    'team/npm': { private: true, workspaces: ['packages/*'] },
    'team/npm/packages/reader/package.json': { name: 'reader' },
    'team/npm/packages/wrong/package.json': { name: 'wrong', description: 'Read files' },
    'team/npm/packages/removed/package.json': { name: 'removed', description: 'Read files' },
    'team/npm/packages/unrelated/package.json': { name: 'unrelated', description: 'Read files' },
    'team/npm/packages/private/package.json': { name: 'private', private: true },
    'team/yarn': { workspaces: { packages: ['lib/**'] } },
    'team/yarn/lib/retired/package.json': { name: 'retired', description: 'Read files' },
    'team/lerna': { private: true },
    'team/lerna/lerna.json': { packages: ['tools/*'] },
    'team/lerna/tools/another/package.json': { name: 'another', description: 'Read files' },
    'team/lerna/tools/bad/package.json': { name: 'file:invalid' },
  });
  const report = await discover(['read'], {
    providers: [githubProvider({ github }), npmProvider({ github })], enrich: false, readmeLimit: 0,
  });
  assert.deepEqual(report.results.map(hit => hit.name).sort(), ['another', 'reader']);
  assert.deepEqual(report.results.find(hit => hit.name === 'reader').sources, ['github', 'registry']);
  assert.deepEqual(report.excluded.map(hit => [hit.name, hit.status]), [['retired', 'deprecated']]);
  assert.ok(npm.every(u => !/private|invalid/.test(u.pathname)));
});
