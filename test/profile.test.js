/** @file Check profile discovery and CLI file handling without remote services. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { discoverOwners, inferMaintainer, npmAccount } from '../src/profile.js';
import { npmCli } from '../src/providers/npm/registry.js';
import { plan } from '../src/queries.js';

const run = promisify(execFile);
const cli = join(import.meta.dirname, '..', 'bin.js');

test('infer only the matching GitHub login from a shared package', async () => {
  const gh = async path => path.includes('/bad/') ? 'invalid' : Buffer.from('{"name":"@team/widget"}').toString('base64');
  const registry = async path => {
    assert.equal(path, '%40team%2Fwidget');
    return { maintainers: [{ name: 'other' }, { name: 'alice' }] };
  };
  const repos = ['team/bad', 'team/good'];
  assert.equal(await inferMaintainer('Ali-ce', repos, gh, registry), 'alice');
  assert.equal(await inferMaintainer('unknown', repos, gh, registry), undefined);
});

function pkg(name, repo, ...owners) {
  return {
    package: {
      name,
      links: { repository: 'git+https://github.com/' + repo + '.git' },
      maintainers: ['ann', ...owners].map(username => ({ username })),
    },
  };
}

test('match recurring contributors across organizations and deduplicate workspaces', async () => {
  const first = pkg('@team/a', 'org/one', 'regular', 'once', 'owneronly');
  const second = pkg('@team/b', 'org/one', 'regular', 'once');
  const third = pkg('@two/c', 'second/two', 'regular', 'owneronly');
  const other = pkg('other', 'elsewhere/project', 'single');
  const registry = async path => {
    assert.match(path, /^-\/v1\/search\?text=maintainer:ann&size=250&from=(0|250)$/);
    return { total: 252, objects: path.endsWith('=0') ? [first, ...Array(249).fill(second)] : [third, other] };
  };
  const calls = [];
  const gh = async path => {
    calls.push(path);
    return 'Regular\nonce\ncommitonly';
  };
  const profile = await discoverOwners('ann', registry, gh);
  assert.deepEqual(profile, { maintainers: ['ann'], scopes: ['team', 'two'], contributors: ['regular'] });
  assert.equal(calls.length, 2);
});

test('count broad co-maintenance independent of team size without claiming another identity', async () => {
  const objects = Array.from({ length: 20 }, (_, i) =>
    pkg('p' + i, 'org/project-' + i, 'peer-' + i, ...(i < 11 ? ['regular'] : []), ...(i < 10 ? ['half'] : [])));
  objects.push(...Array(50).fill(pkg('workspace', 'org/project-0', 'incidental')));
  const registry = async () => ({ objects, total: objects.length });
  const result = await discoverOwners('ann', registry, async () => '');
  assert.deepEqual(result, { maintainers: ['ann'], scopes: [], contributors: ['regular'] });
  const small = async () => ({ objects: objects.slice(0, 9), total: 9 });
  assert.deepEqual((await discoverOwners('ann', small, async () => '')).contributors, []);
});

test('sample other organizations even if one owner fills the GitHub request budget', async () => {
  const objects = Array.from({ length: 35 }, (_, i) => pkg('p' + i, 'large/project-' + i, 'regular'));
  objects.push(pkg('a', 'first/a', 'peer'), pkg('b', 'second/b', 'peer'));
  const calls = [];
  const profile = await discoverOwners('ann', async () => ({ objects, total: objects.length }), async path => {
    calls.push(path);
    return 'peer';
  });
  assert.equal(calls.length, 30);
  assert.deepEqual(profile.contributors, ['regular', 'peer']);
});

test('keep generated profiles within the search budget', async () => {
  const registry = async () => ({
    total: 15, objects: Array.from({ length: 15 }, (_, i) => ({ package: { name: '@team' + i + '/widget' } })),
  });
  const { maintainers, scopes } = await discoverOwners('ann', registry, assert.fail);
  const prefer = [...maintainers, ...scopes.map(s => '@' + s)];
  assert.equal(plan(['widget'], { prefer }).prefer.length, 12);
});

test('run npm whoami with Node on Windows, including paths with spaces', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'npm cli-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const script = join(cwd, 'npm-cli.js');
  await writeFile(script, `
    const assert = require('node:assert/strict');
    assert.deepEqual(process.argv.slice(2), ['whoami', '--registry=https://registry.npmjs.org/']);
    console.log('mylogin');
  `);
  assert.equal(await npmAccount('win32', script), 'mylogin');
  assert.equal(npmCli('win32', 'npm.cmd'), join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'));
  await writeFile(script, "console.log('bogus'); process.exitCode = 1;");
  assert.equal(await npmAccount('win32', script), '');
});

test('profile init uses the authenticated login, respects paths and protects existing YAML', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'profile-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const env = { ...process.env, PATH: cwd, npm_execpath: join(cwd, 'npm-cli.js') };
  delete env.AGENT_PACKAGES_PROFILE;
  const mock = join(cwd, 'registry.mjs');
  await writeFile(mock, `
    globalThis.fetch = async url => {
      if (url.endsWith('maintainer:mylogin&size=250&from=0')) {
        return Response.json({ total: 1, objects: [{ package: { name: '@demo/widget' } }] });
      }
      throw new Error('Unexpected request ' + url);
    };
  `);
  await writeFile(join(cwd, 'npm'), '#!/bin/sh\necho mylogin\n', { mode: 0o755 });
  await writeFile(env.npm_execpath, "console.log('mylogin');");
  const init = (...args) => run(process.execPath, ['--import', pathToFileURL(mock).href, cli, 'profile', 'init', ...args], { cwd, env });
  await init();
  const expected = { maintainers: ['mylogin'], scopes: ['demo'], contributors: [] };
  const read = async file => parse(await readFile(join(cwd, file), 'utf8'));
  assert.deepEqual(await read('.agent-packages.yml'), expected);
  await assert.rejects(init(), { code: 2, stderr: /already exists/ });
  assert.deepEqual(await read('.agent-packages.yml'), expected);
  env.AGENT_PACKAGES_PROFILE = 'env.yml';
  await init('--profile', 'explicit.yml');
  assert.ok(!(await readdir(cwd)).includes('env.yml'));
  assert.deepEqual(await read('explicit.yml'), expected);
  await init();
  assert.deepEqual(await read('env.yml'), expected);
  await writeFile(join(cwd, 'npm'), '#!/bin/sh\necho bogus\nexit 1\n');
  await writeFile(env.npm_execpath, "console.log('bogus'); process.exitCode = 1;");
  await assert.rejects(init('--profile', 'failed.yml'), { code: 2, stderr: /npm login/ });
  assert.ok(!(await readdir(cwd)).includes('failed.yml'));
});
