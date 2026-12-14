/** @file Discover npm owner preferences from the signed-in npm or GitHub account. */
import { execFile } from 'node:child_process';
import { lstat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import pLimit from 'p-limit';
import { stringify } from 'yaml';
import { npmCli } from './providers/npm/registry.js';
import { repositoryUrl } from './providers/github/repository.js';
import { ownerLimit, ownerName } from './queries.js';

/** @typedef {{name: string, links?: {repository?: string}, maintainers?: {username: string}[]}} NpmPackage */

const run = promisify(execFile);
const login = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i;

/**
 * Read a GitHub field. Discard stdout on failure so error bodies cannot become identities.
 * @param {string} path - GitHub API path.
 * @param {string} filter - jq expression.
 */
async function github(path, filter) {
  try {
    const { stdout } = await run('gh', ['api', '--hostname', 'github.com', path, '--jq', filter], { timeout: 15000 });
    return stdout.trim();
  } catch {
    return '';
  }
}

/**
 * Read public npm data without sending registry credentials.
 * @param {string} path - Encoded package name or search path.
 * @returns {Promise<{ maintainers?: {name: string}[], total?: number, objects?: {package: NpmPackage}[] }>}
 */
async function npm(path) {
  const response = await fetch('https://registry.npmjs.org/' + path, { signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`npm identity lookup failed (HTTP ${response.status}).`);
  return response.json();
}

/**
 * Infer a single npm account only when the GitHub login also matches a package maintainer.
 * @param {string} user - Authenticated GitHub login.
 * @param {string[]} repos - Public repositories of this account.
 * @param {typeof github} gh - GitHub API reader.
 * @param {typeof npm} registry - Public npm reader.
 */
export async function inferMaintainer(user, repos, gh, registry) {
  const normalized = user.replaceAll('-', '').toLowerCase();
  for (const repo of repos.slice(0, 5)) {
    const content = await gh(`/repos/${repo}/contents/package.json`, '.content // empty');
    if (!content) continue;
    let name;
    try {
      name = JSON.parse(Buffer.from(content, 'base64').toString('utf8'))?.name;
    } catch {
      continue;
    }
    if (typeof name !== 'string' || !/^(@[\w.~-]+\/)?[\w~-][\w.~-]*$/.test(name)) continue;
    const { maintainers } = await registry(encodeURIComponent(name));
    if (maintainers?.some(m => typeof m?.name === 'string' && m.name.toLowerCase() === normalized)) {
      return normalized;
    }
  }
}

/**
 * Count each repository once. Sample across GitHub owners so one organization
 * with many packages cannot consume the entire request budget first.
 * @param {Map<string, Set<string>>} shared - npm co-maintainers by GitHub repository.
 * @param {typeof github} gh - GitHub API reader.
 */
async function collaborators(shared, gh) {
  /** @type {Map<string, number>} */
  const totals = new Map();
  for (const owners of shared.values()) {
    for (const user of owners) totals.set(user, (totals.get(user) ?? 0) + 1);
  }

  const positions = new Map();
  const candidates = [];
  for (const [repo, owners] of shared) {
    if (![...owners].some(user => login.test(user) && (totals.get(user) ?? 0) >= 2)) continue;
    const owner = repo.split('/')[0];
    const position = positions.get(owner) ?? 0;
    positions.set(owner, position + 1);
    candidates.push({ repo, owners, position });
  }

  const limit = pLimit(3);
  const counts = new Map();
  const sample = candidates.sort((a, b) => a.position - b.position).slice(0, 30);
  await Promise.all(sample.map(({ repo, owners }) => limit(async () => {
    const contributors = await gh(`/repos/${repo}/contributors?per_page=100`,
      '.[] | select(.type == "User" and .contributions > 0) | .login');
    for (const user of new Set(contributors.toLowerCase().split('\n'))) {
      if (owners.has(user)) counts.set(user, (counts.get(user) ?? 0) + 1);
    }
  })));

  return [...totals]
    .filter(([user, total]) => (total >= 10 && total > shared.size / 2) || (counts.get(user) ?? 0) >= 2)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([user]) => user);
}

/**
 * Find scopes in up to 5,000 packages for the selected npm account.
 * @param {string} name - npm username.
 * @param {typeof npm} registry - Public npm reader.
 * @param {typeof github} gh - GitHub API reader.
 */
export async function discoverOwners(name, registry, gh) {
  /** @type {Map<string, Set<string>>} */
  const shared = new Map();
  const scopes = new Set();
  for (let from = 0; from < 5000;) {
    const { objects, total } = await registry(`-/v1/search?text=maintainer:${name}&size=250&from=${from}`);
    if (!objects?.length) break;
    for (const row of objects) {
      const pkg = row?.package;
      const url = repositoryUrl(pkg?.links?.repository)?.toLowerCase();
      const repo = url?.match(/^https:\/\/github\.com\/([a-z0-9-]+\/[\w.-]+)$/)?.[1];
      const names = pkg?.maintainers?.map(m => m?.username?.toLowerCase()) ?? [];
      if (repo && names.includes(name)) {
        const owners = shared.get(repo) ?? new Set();
        for (const other of names) {
          if (other && other !== name && ownerName.test(other)) owners.add(other);
        }
        if (owners.size) shared.set(repo, owners);
      }
      const scope = /^@([^/]+)\//.exec(row?.package?.name)?.[1];
      if (scope && ownerName.test(scope)) scopes.add(scope.toLowerCase());
    }
    from += objects.length;
    if (from >= (total ?? 0)) break;
  }
  const contributors = await collaborators(shared, gh);
  if (scopes.size + contributors.length >= ownerLimit) {
    console.error(`Limited the profile to ${ownerLimit} identities. Review the owner list before use.`);
  }
  const selected = [...scopes].sort().slice(0, ownerLimit - 1);
  return { maintainers: [name], scopes: selected, contributors: contributors.slice(0, ownerLimit - 1 - selected.length) };
}

/**
 * On Windows, run npm with Node because execFile cannot launch npm.cmd directly.
 * @param {NodeJS.Platform} [platform] - Host operating system.
 * @param {string} [cli] - CLI path supplied by npm.
 */
export async function npmAccount(platform = process.platform, cli = process.env.npm_execpath) {
  const [command, ...args] = platform === 'win32' ? [process.execPath, npmCli(platform, cli)] : ['npm'];
  return run(command, [...args, 'whoami', '--registry=https://registry.npmjs.org/'], { timeout: 15000 })
    .then(({ stdout }) => stdout.trim()).catch(() => '');
}

/**
 * Create a new profile without replacing existing preferences or aliases.
 * @param {string} path - Destination YAML file.
 */
export async function initProfile(path) {
  if (await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  })) throw new Error(`Profile already exists at ${path}. Use --profile to choose another file.`);

  let name = await npmAccount();
  if (!ownerName.test(name)) {
    const user = await github('/user', '.login');
    const list = login.test(user) ? await github(`/users/${user}/repos?per_page=100`,
      '[.[] | select(.fork == false and .private == false)] | sort_by(-.stargazers_count) | .[] | .full_name') : '';
    const repos = [...new Set(list.toLowerCase().split('\n').filter(Boolean))];
    const inferred = await inferMaintainer(user, repos, github, npm);
    if (!inferred) throw new Error('Cannot identify your npm account. Run npm login or supply a YAML profile.');
    console.error(`Inferred npm account "${inferred}" from GitHub. Verify it before using the profile.`);
    name = inferred;
  }
  const profile = await discoverOwners(name, npm, github);
  await writeFile(path, stringify(profile), { flag: 'wx', mode: 0o600 });
}
