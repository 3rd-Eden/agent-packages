#!/usr/bin/env node
/** @file Command-line interface for agent-packages. */
/** @import { DiscoverOptions, SearchProvider, SearchReport } from './index.js' */

import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Command, CommanderError } from 'commander';
import { request } from '@octokit/request';
import { parse } from 'yaml';
import manifest from './package.json' with { type: 'json' };
import { discover, githubProvider, npmProvider } from './index.js';
import { defaultLimit, maxLimit } from './src/queries.js';

/**
 * Collect repeated options in command-line order.
 *
 * @param {string} value - Next argument.
 * @param {string[]} values - Previously supplied arguments.
 * @returns {string[]} All values for this option.
 */
function append(value, values) {
  return [...values, value];
}

/**
 * Read owner preferences and aliases without resolving YAML references.
 *
 * @param {string} path - Path to a trusted profile.
 * @returns {Promise<{ prefer: string[], aliases?: DiscoverOptions['aliases'] }>} Search preferences.
 * @throws {TypeError} If the file cannot be read or has an invalid structure.
 */
async function readProfile(path) {
  let config;
  try {
    config = parse(await readFile(path, 'utf8'), { maxAliasCount: 0 });
  } catch {
    throw new TypeError('Cannot read the YAML search profile.');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('Use a YAML mapping for the profile.');
  }
  const { maintainers = [], contributors = [], scopes = [], aliases } = config;
  if (!Array.isArray(maintainers) || !Array.isArray(contributors) ||
      !Array.isArray(scopes) || scopes.some(s => typeof s !== 'string')) {
    throw new TypeError('Use lists of npm usernames and scopes in the profile.');
  }
  return { prefer: [...maintainers, ...contributors, ...scopes.map(s => '@' + s.replace(/^@/, ''))], aliases };
}

/**
 * Load an explicitly selected provider. External modules execute with the user's permissions.
 *
 * @param {string} source - A built-in provider name or an absolute module path.
 * @param {typeof request} [github] - GitHub client for discovery and inspections.
 * @returns {Promise<SearchProvider>} Provider for this search.
 * @throws {TypeError} If the module path is relative.
 */
async function loadProvider(source, github) {
  if (source === 'npm') return npmProvider({ github });
  if (source === 'github') return githubProvider({ github });
  if (!isAbsolute(source)) throw new TypeError('Use npm, github or an absolute path to a trusted provider.');
  return (await import(pathToFileURL(source).href)).default;
}

/**
 * Write tab-separated results to stdout and diagnostic messages to stderr.
 *
 * @param {SearchReport} report - Completed search.
 * @returns {void}
 */
function printReport(report) {
  for (const item of report.results) {
    const { name, version, status, node, repository, directory, description } = item;
    const label = version ? name + '@' + version : name;
    const address = [repository ?? item.url ?? '?', directory].filter(Boolean).join(' ');
    const columns = item.provider === 'npm'
      ? [label, status, `Node ${node ?? '?'}`, address, description]
      : [item.provider, label, status, address, description];
    console.log(columns.join('\t'));
  }
  for (const warning of report.warnings) console.error(warning);
  for (const item of report.excluded) console.error(`Excluded ${item.provider} ${item.name} (${item.status}).`);
  if (report.results.length) return;
  if (report.diagnostics.some(issue => issue.code === 'OFFLINE_VERIFICATION' || issue.code === 'VERIFY_LIMIT')) return;
  if (!report.stats.searches) console.error('No searches ran. Check provider availability and offline settings.');
  else if (!report.complete) console.error('Search incomplete. Check the warnings before retrying.');
  else if (report.excluded.length) console.error('All checked candidates were excluded. Review their statuses.');
  else console.error('No matches. Try another phrase or a keywords: tag.');
}

// Commander can reject input before it parses --json. Respect the option terminator.
const args = process.argv.slice(2);
const jsonOutput = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length).includes('--json');

/** @param {string} value - A count or the literal all. */
function budget(value) {
  return value === 'all' ? value : value.trim() ? Number(value) : NaN;
}

const cli = new Command(manifest.name)
  .configureOutput(jsonOutput ? { writeErr() {} } : {})
  .exitOverride()
  .addHelpText('after', `
Examples:
  agent-packages "plugin system" "middleware stack" --limit 3
  agent-packages "limit parallel uploads" keywords:concurrency --json
  agent-packages profile init [--profile <file>]

Use public phrases. The npm provider can check GitHub even with --provider npm.
Offline npm hits have unknown status and cannot pass --verified-only.
Exit 0 returns matches, 1 returns none, 2 signals an error.
Check complete and diagnostics in JSON even on exit 0. A provider can fail independently.`)
  .version(manifest.version)
  .description('Search providers by capability. Searches npm and GitHub by default.')
  .argument('<query...>', 'Supply 1 to 8 phrases. Quote each separately. Use keywords:tag to search a tag.')
  .option('--provider <source>', 'Use npm, github or a trusted absolute module path. Repeat to combine providers.', append, [])
  .option('--intent <task>', 'Describe a public task. Providers can receive task words by default.')
  .option('--explicit', 'Search only supplied phrases. Skip aliases, catalogs, expansion and AI. Rank intent locally.')
  .option('--expand-intent', 'Allow one extra provider query from --intent (default).')
  .option('--no-expand-intent', 'Exclude task words from provider queries. Keep local ranking and the optional judge.')
  .option('--judge <mode>', 'Request the fm judge explicitly and warn if unavailable.')
  .option('--no-ai', 'Disable local model suggestions and judging. Intent expansion stays active.')
  .option('--no-enrich', 'Skip automatic phrases and tags. Intent expansion stays active.')
  .option('--readme-limit <count|all>', 'Review all eligible READMEs by default. Supply a count to limit review or 0 to skip it.',
    budget)
  .option('--verify-limit <count|all>', 'Cap candidates checked. By default continue until the shortlist fills or candidates run out.', budget)
  .option('-l, --limit <count>', `Return 1 to ${maxLimit} results.`, Number, defaultLimit)
  .option('-p, --prefer <identity>', 'Prefer a username or @scope. Repeat for more.', append, [])
  .option('--profile <file>', 'Read maintainers, scopes and aliases from a YAML file.')
  .option('--verified-only', 'Only return results verified by their provider.')
  .option('--offline', 'Use offline providers and cached npm data. Skip GitHub checks.')
  .option('--json', 'Print the complete report or an input error as JSON.');

if (process.argv[2] === 'profile' && process.argv[3] === 'init') {
  const init = new Command(manifest.name + ' profile init')
    .description('Discover your npm account, scopes and recurring collaborators with npm and gh.')
    .option('--profile <file>', 'Create a YAML profile without overwriting an existing file.',
      process.env.AGENT_PACKAGES_PROFILE || '.agent-packages.yml')
    .allowExcessArguments(false)
    .exitOverride(error => process.exit(error.exitCode ? 2 : 0))
    .parse(process.argv.slice(4), { from: 'user' });
  const { profile } = init.opts();
  try {
    const { initProfile } = await import('./src/profile.js');
    await initProfile(profile);
    console.log(`Created ${profile}. Review the owners before using --profile.`);
  } catch (error) {
    init.error(error instanceof Error ? error.message : 'Cannot create profile.', { exitCode: 2 });
  }
} else {
  try {
    cli.parse();
    const { json, explicit, provider, profile = process.env.AGENT_PACKAGES_PROFILE, ...options } = cli.opts();
    if (explicit) options.searchMode = 'explicit';
    if (process.env.GITHUB_TOKEN) {
      options.github = request.defaults({ headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } });
    }
    if (profile) {
      const { prefer, aliases } = await readProfile(profile);
      options.prefer.push(...prefer);
      options.aliases = aliases;
    }
    if (provider.length) {
      /** @type {string[]} */
      const sources = provider;
      options.providers = await Promise.all(sources.map(source => loadProvider(source, options.github)));
    }
    const report = await discover(cli.args, options);
    if (json) console.log(JSON.stringify(report));
    else printReport(report);
    if (!report.results.length) process.exitCode = 1;
  } catch (error) {
    // Commander already printed help, version or the plain-text parse error.
    const parsed = error instanceof CommanderError;
    if (!parsed || error.exitCode) {
      const message = error instanceof Error ? error.message : 'Cannot load the selected provider.';
      if (jsonOutput) console.log(JSON.stringify({ complete: false, error: { code: 'INVALID_INPUT', message } }));
      else if (!parsed) console.error(message);
      process.exitCode = 2;
    }
  }
}
