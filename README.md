# agent-packages

![A parcel under a magnifying glass. Find packages by what they do.](./assets/header.png)

You call it a **plugin system**. The author calls it a **middleware stack**. Try both in one search.

`agent-packages` searches npm and public GitHub repositories by capability. It gives you and your coding agent a ranked shortlist with the phrases and README passages that matched. It never installs or runs a candidate.

In one npm search, `plugin system` found `unplugin` for build tools. `middleware stack` found `@smithy/middleware-stack` for composing handlers. Those solve different problems. Check the match before you pick one.

## Install

Use Node.js 22.12 or later and npm 10 or later. No model or GitHub token is required.

```sh
npm install agent-packages
```

**Use public search terms.** Each configured npm registry and GitHub can receive queries. Run searches in a trusted project because `.npmrc` can set registry URLs and read environment variables. Even an npm-only search can contact GitHub to check repository status.

**Before you upgrade from agent-packages 0.3.0**, review any `--intent` text. That release uses the task only for judging. The code in this checkout can also send words from it to providers by default. Keep secrets and internal names out of the task.

## Quick start

Quote each phrase separately. This search reviews up to five READMEs and returns up to three results. It disables automatic query expansion to keep the example small.

```sh
npx agent-packages "plugin system" "middleware stack" \
  --provider npm --readme-limit 5 --limit 3 --no-enrich --no-ai
```

Here are the first two columns from one run. Versions, order and results can change.

```text
middleware-stack-printer@0.0.1  verified
unplugin@3.7.0  verified
@smithy/middleware-stack@4.5.2  verified
```

The first hit prints an existing stack. If you need to **run** middleware, keep looking. `verified` means the provider checked the release and repository for these hits. You still need to check the API, license and compatibility.

Add `--json` to see which phrase found each package. Look for `evidence` to read a matching README excerpt when available. It can describe a dependency, so check which package does the work.

## See why a package matched

Save this as `find.mjs` and run `node find.mjs`. Each number in `matches` points to a phrase in `report.queries`, starting at zero.

```js
import { discover, npmProvider } from 'agent-packages';

const report = await discover(['plugin system', 'middleware stack'], {
  providers: [npmProvider()],
  readmeLimit: 5,
  limit: 3,
  enrich: false,
  ai: false,
});

for (const item of report.results) {
  const phrases = item.matches.map(i => report.queries[i]);
  console.log(item.name, '←', phrases.join(', '));
}
for (const warning of report.warnings) console.error(warning);
```

![Running node find.mjs shows unplugin for plugin system and two packages for middleware stack.](./assets/search.gif "Each arrow points to the query that found the package.")

`discover(queries, options)` returns a promise for the search report. By default it searches npm and GitHub, reviews all eligible READMEs and returns up to 20 results. Use `readmeLimit` to control bandwidth and `limit` to control the shortlist. The package includes TypeScript declarations.

<details>
<summary>Report fields, verification, errors and exit codes</summary>

Supply one to eight nonempty strings of up to 180 characters each. The API trims them and removes duplicates without regard to case. Invalid terms or options can reject the promise with `TypeError`. Invalid limits or too many preferred owners can cause `RangeError`.

The JSON report includes `queries`, `ai`, `results`, `excluded` and `warnings`. Each result identifies its `provider` and provider-local `id`. Its `matches` are zero-based indexes into `queries`. The primary `source` identifies where the metadata came from. The `sources` array lists all contributing searches, such as `["registry", "github"]`. Owner searches use `catalog` and custom providers default to `search`. Missing metadata can be null. The optional `evidence` field can be absent. A matching owner sets `preferred` even if it did not earn a promotion.

The CLI prints compact tab-separated results and sends warnings and exclusions to stderr. Exit 0 means at least one result, 1 means no results and 2 means invalid input. A partial failure can produce results and warnings together.

The npm provider searches a maintainer separately on each registry for up to four pages of 250 releases. Scope queries use one page and check the exact prefix. It checks the exact published version with `npm-registry-fetch`, rejects deprecated releases and checks GitHub repository status. Both archived and disabled flags must be false for verification. A verified repository still needs an API, license and compatibility review.

Use `verifiedOnly: true` or `--verified-only` to omit `unknown` results. An empty list can mean that checks failed. Read `warnings` and `excluded` before you conclude that nothing matched.

</details>

## Search beyond the obvious words

Start with the task. For broader discovery, give your agent five distinct phrases. Try another name, a lower-level operation, an input or output and a tag. Supply one to eight queries in total.

```sh
npx agent-packages "parallel task limit" "promise concurrency" \
  "throttle async functions" "ordered results" "keywords:concurrency" --json
```

For a known package, use its name with `--provider npm --no-enrich`. To search an owner's catalog too, add `--prefer 3rdeden`. A preferred owner alone does not guarantee a higher rank.

<details>
<summary>Install the companion skill for a coding agent</summary>

Run this in your project to add dependency search instructions for JavaScript and TypeScript. Select the agents that should use them.

```sh
npx skills add 3rd-Eden/agent-packages
```

Ask the agent to explain why each candidate fits. Have it cite the matching phrase, inspect the package API and flag any unanswered compatibility questions before you install anything.

</details>

### Control what leaves your machine

On this branch, `--intent` (API field `intent`) can add one public phrase within the eight-query limit. This works even with `--no-ai` and `--no-enrich`. For example, `logger` with the task `Send logs to Slack` can add `slack logger`.

To use the task for local ranking alone, disable intent expansion and the model. To search only your explicit phrases and aliases, also disable enrichment.

```sh
npx agent-packages logger --intent "Send logs to Slack" \
  --no-expand-intent --no-ai --no-enrich --json
```

The API equivalents are `expandIntent: false`, `ai: false` and `enrich: false`. Omit custom judges. A judge can receive the full task. Inspect `queries` to see the search terms. npm 0.3.0 lacks `--no-expand-intent` and task-based ranking.

<details>
<summary>How automatic searches, README review and local models work</summary>

Offline and filter-only searches skip intent expansion. Online, a task can preserve direction in searches such as `wav to mp3`. Each provider or distinct registry can search up to eight phrases including aliases, suggestions and tags.

For example, run `agent-packages "mcp config" --no-ai --json` and check `queries`. The [ts-js-slug-skill dictionary](https://www.npmjs.com/package/ts-js-slug-skill) expands `config` to `configuration`. If two independent results mention `MCP server` and a description contains `configurations`, the provider can also search for `mcp server configurations`. Packages from one repository count once. Each provider uses only its own public descriptions.

On macOS, the CLI and API also request English word completions from the system spell checker through `osascript`. Only completions that occur in public results can become search terms. The dictionary and context rules work on all platforms, including when the spell checker is unavailable or the search is offline.

These rules apply to queries of one to four words with English letters. They skip scoped names, punctuation and filters. The `--no-ai` option leaves dictionary, spelling, context and tag searches enabled.

A large search can use substantial bandwidth and disk space. Each npm document can include all published versions. Set `--readme-limit 20` to review up to 20 candidates or `0` to skip review. This does not change the provider page size or the number of results. A failed README lookup leaves the candidate in the ranking.

On a Mac with Apple's `fm` CLI and the optional [fm-decisions](https://www.npmjs.com/package/fm-decisions) client, query expansion and judging run automatically. Check the system model with `fm models`. Version 0.1.1 of the client supports Node.js 22.12.0 or later. If an earlier installation skipped the client, run `npm install --include=optional`. Use `--no-ai` or `ai: false` to disable both steps. Set `AGENT_PACKAGES_AI=off` to disable automatic use across searches.

Before retrieval, the model receives only the caller's public phrases. It can suggest an operation and a technical mechanism. A suggestion must share a word stem with a public query or alias. This rule can exclude synonyms with no shared words. The search discards duplicates and invalid phrases and reserves one remaining search for a related phrase or tag. The providers receive the accepted phrases. Offline searches, filter-only queries and `--no-enrich` skip generation.

After ranking, the judge sees the original queries or the task supplied with `--intent`, plus candidate names, short descriptions and matching README excerpts of up to 200 characters. Treat all candidate text as untrusted data. A judge can promote up to three candidates after exact and preferred matches. All selected candidates still require verification.

Use `--json` to check `ai.expansion`, `ai.phrases` and `ai.judge`. The two steps report `off`, `unavailable`, `skipped`, `completed` or `failed`. A completed step can return no suggestions or promotions. A failure adds a warning and keeps the original terms or search ranking. Use `--judge fm` to request the local judge explicitly and get a warning if it cannot run.

The API also accepts a custom `judge({ intent, candidates, signal })`. Return up to three of the supplied IDs in order of preference and honor the abort signal. In this case `ai.judge` is `custom`. A custom judge controls where it sends task and candidate data.

</details>

## Choose your sources

Use `--provider npm` or `--provider github` to select one source. Repeat the flag to combine sources. In the API, `providers` replaces the defaults. Pass `[npmProvider(), githubProvider(), tools]` to include both alongside a custom provider.

<details>
<summary>Search public repositories and published workspace packages</summary>

GitHub searches the names, descriptions and READMEs of public JavaScript and TypeScript repositories. A tag such as `keywords:concurrency` becomes a GitHub topic. Each query checks up to four root manifests on the default branch. The provider reuses a manifest across queries during one search. It skips forks, archived or disabled repositories, invalid package names or versions, private workspace roots and packages that need local `workspace:` dependencies at runtime.

With both built-in providers active, a GitHub hit can also lead to a published workspace package. The search checks up to four repository trees per run. It looks for workspace declarations in `package.json`, private roots, and indicators of pnpm or Lerna in the root manifest. It reads `pnpm-workspace.yaml` or `lerna.json` when needed. Workspace paths support simple globs such as `packages/*`, `tools/**` and `!packages/internal`. Complex patterns such as brace expansions are skipped.

Workspace discovery gives priority to paths that match the query. It checks up to six child manifests per repository and twelve in total, with a shared six-second deadline. A child must match the query in its own metadata. A shared scope alone cannot qualify it. The search skips private children and checks the latest npm release against the GitHub repository and any published directory. It uses the npm version for installation and reports the child path in `directory`. A GitHub-only search returns root packages because the Git dependency specifier selects the repository root.

A matching package name **and** repository URL combine the two hits before ranking. The search retains both sources and uses the best position for each query. The npm release supplies the version and goes through the usual deprecation and repository checks. Different repositories can use the same package name. Packages in one monorepo can have different names.

For a GitHub-only hit, `name` comes from the root `package.json` and `version` is the [npm GitHub dependency specifier](https://docs.npmjs.com/cli/v11/using-npm/package-spec/#git-urls). For example, a package called `packet-reader` in the repository `team/network-tools` gives this dependency entry.

```json
{
  "dependencies": {
    "packet-reader": "team/network-tools"
  }
}
```

The shorthand follows the default branch. Review the code and pin a commit with `team/network-tools#<commit>` for reproducible installs. A verified result confirms repository status. The search never builds or installs a candidate.

</details>

<details>
<summary>Configure registries, tokens and rate limits</summary>

The npm provider uses `@npmcli/config` and `npm-registry-fetch` for searches and release data. It reads npm settings from the current project, user and global configuration files. Environment variables take precedence. Run the command in a trusted project because its `.npmrc` can set registry URLs and reference environment variables.

For example, the following project configuration sends general queries to two registries. Both scopes share one search on the second registry.

```ini
registry=https://packages.example.com/npm/
@team:registry=https://packages.example.com/internal/
@tools:registry=https://packages.example.com/internal/
```

Each registry has its own results page and follow-up queries. Terms learned from one registry stay on that registry. The npm provider sends an explicit scope or scoped package name only to its configured registry. It accepts a hit only from the registry npm selects for that package. A registry must support `/-/v1/search` for discovery. If a search fails, the report includes a warning and keeps results from the other registries.

The CLI uses `GITHUB_TOKEN` when set. For more frequent searches, supply a token with read access to public repositories. The API accepts an Octokit request function as `github` on `discover` or on each explicit provider factory. See [GitHub rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

A failed or rate-limited provider adds a warning and leaves usable hits from other providers available. Use public search terms and identities. The library never installs a search result or runs candidate code. It stores no search index between invocations.

</details>

### Search a local catalog

A provider module runs with your permissions. Load only trusted code. Use `offline: true` to skip providers without offline support. An offline provider must honor this setting itself. The npm provider can use cached data offline.

<details>
<summary>Create tools.mjs and search it from the CLI or JavaScript</summary>

Save this example as `tools.mjs` to search a local collection.

```js
/** @file Search a local collection of tools. */
const tools = [
  { id: 'tool-1', name: 'queue', description: 'Limit parallel tasks', keywords: ['concurrency'], owners: ['alice'] },
  { id: 'tool-2', name: 'timer', description: 'Measure elapsed time', keywords: ['timing'] },
];

/** @type {import('agent-packages').SearchProvider} */
const provider = {
  id: 'tools',
  supportsOffline: true,
  /** Match tags exactly and phrases against descriptions. */
  search(term, { keyword, limit }) {
    const text = term.toLowerCase();
    return tools.filter(item => keyword
      ? item.keywords.includes(text)
      : item.description.toLowerCase().includes(text)).slice(0, limit);
  },
  /** Return tools maintained by this owner. */
  catalog(owner) {
    return tools.filter(item => item.owners?.includes(owner));
  },
};

export default provider;
```

Use an absolute path for the CLI. This search returns `queue` with status `unknown` because the provider has no inspection hook.

```sh
npx agent-packages "parallel tasks" "keywords:concurrency" \
  --provider "$PWD/tools.mjs" --offline --no-ai --no-enrich --json
```

For the same search in JavaScript, save this as `local.mjs` and run `node local.mjs`.

```js
import { discover } from 'agent-packages';
import tools from './tools.mjs';

const report = await discover(['parallel tasks', 'keywords:concurrency'], {
  providers: [tools],
  offline: true,
  ai: false,
  enrich: false,
});
console.log(report.results.map(item => item.name)); // [ 'queue' ]
```

</details>

<details>
<summary>Provider contract and inspection statuses</summary>

Supply provider objects in the order to use for tied scores. A supplied list replaces both defaults. Include `npmProvider()` and `githubProvider()` to keep both sources. Each provider uses its own client, translates search syntax and converts records into the same candidate shape.

* `id` is a unique lowercase identifier that starts with a letter. Digits and hyphens are allowed after the first character.
* Optional `mergeWith` names a provider whose release takes precedence when the package name and repository URL match. GitHub sets `mergeWith: 'npm'`. Supply a canonical repository URL. The release provider supplies the owners and performs the inspection. Without this option, identities stay separate.
* `search(term, context)` returns an array in descending order of relevance. For `keywords:concurrency`, the provider receives `concurrency` and `context.keyword === true`. Translate that to the provider's tag syntax or use it as plain text. Respect `context.limit`, currently 60.
* Each candidate needs a `name`. Supply a stable string `id` if names can collide. The default ID is the name. Optional fields are `version`, `description`, `readme`, `url`, `repository`, `keywords` and `owners`. The last two are arrays of strings. Keep the ID stable across searches and catalog pages. Different providers can use the same ID.
* Optional `catalog(owner, context)` returns the same shape. Only candidates whose `owners` include the requested identity are accepted.
* Optional `readme(candidate, context)` returns Markdown or plain text. Return `undefined` if the package has no README. Honor `context.signal` and `context.offline`. A provider that already has the text can return `readme` on its search hit and skip this hook.
* Optional `inspect(candidate, context)` returns a status and any verified metadata. Use `verified`, `unknown`, `deprecated`, `archived`, `disabled` or `unavailable`. Without this hook the result is `unknown`. An exception excludes the candidate as `metadata-unavailable`. The search response alone cannot mark a result verified.
* All hooks may be asynchronous. Each receives `context.offline`, a provider-specific `context.cache` map for this invocation and `context.warn(message)` for public warnings. Set `supportsOffline: true` only if all hooks honor offline mode. Providers own request deadlines, credentials and pagination.

</details>

## Preferences and options

<details>
<summary>Save owners and aliases in a YAML profile</summary>

Pass `--profile <file>` to load a YAML file. Each section is optional. Use only terms and identities that you can send to the selected providers.

```yaml
maintainers: [alice]
contributors: [bob]
scopes: [team]
aliases:
  job scheduler: retry queue
  syntax tree: AST
```

Repeated preferences extend the profile. Aliases apply once to a phrase or its longest matching suffix. The caller supplies all aliases. Filters and scoped names skip alias expansion.

```sh
npx agent-packages "job scheduler" --profile .agent-packages.yml
```

To generate a profile, sign in to public npm first. The command can use your signed-in GitHub CLI account and public contributor data. Review inferred identities before use. Users can have different names across services.

```sh
npx agent-packages profile init
```

The command creates `.agent-packages.yml` in the current directory. Use `profile init --profile <file>` to choose another path. Both creation and search use `AGENT_PACKAGES_PROFILE` when set unless you supply `--profile`. Initialization never overwrites a file.

The profile can contain up to 12 identities. Edit `maintainers`, `contributors` and `scopes` to remove false matches or add other accounts. If discovery fails, the command exits with code 2.

</details>

<details>
<summary>CLI flags, defaults and limits for this checkout</summary>

| Option | Behavior |
| --- | --- |
| `--provider <source>` | Use `npm`, `github` or an absolute path to a provider module. Repeat to combine sources. |
| `--limit <count>` | Return 1 to 60 results. The default is 20. |
| `--prefer <owner>` | Search a preferred username or scope. Repeat for up to 12 identities. |
| `--profile <file>` | Read a trusted YAML profile. Defaults to `AGENT_PACKAGES_PROFILE` when set. |
| `--no-ai` | Disable model suggestions and local judging. Automatic tag searches stay active. |
| `--no-enrich` | Disable automatic phrase and tag searches. The API option is `enrich: false`. |
| `--readme-limit <count or all>` | Review all eligible candidates by default. Supply a count to limit the review or `0` to skip it. The API accepts a number or `readmeLimit: 'all'`. |
| `--judge fm` | Explicitly request the local judge. |
| `--intent <task>` | Supply a public task of up to 1000 characters for search, ranking and the optional judge. |
| `--no-expand-intent` | Keep the task out of provider queries. The API option is `expandIntent: false`. |
| `--expand-intent` | Allow one extra public phrase from `--intent` (default). |
| `--verified-only` | Exclude unknown results. |
| `--offline` | Skip providers without offline support. Use cached npm data and skip GitHub checks. |
| `--json` | Print the complete report. |
| `--version` | Print the installed package version. |
| `--help` | List arguments and options. |

</details>

## Status and help

The quick start and `find.mjs` work with [npm 0.3.0](https://www.npmjs.com/package/agent-packages/v/0.3.0). Run `npx agent-packages --help` to check the options in your installation. When a provider fails, check `warnings` for partial results.

[Report an issue](https://github.com/3rd-Eden/agent-packages/issues) with your version and a public example. Remove credentials and private registry URLs.

[Contributing](./CONTRIBUTING.md) · [MIT license](./LICENSE)
