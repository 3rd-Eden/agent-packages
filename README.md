# agent-packages

![A parcel under a magnifying glass. Find packages by what they do.](./assets/header.png)

You call it a **plugin system**. The author calls it a **middleware stack**. Try both in one search.

The `agent-packages` CLI searches npm and public GitHub repositories. It reads READMEs and ranks packages on your machine. **Your coding agent gets a shortlist with matching passages**, so the search pages and full READMEs stay out of its context window. The CLI never installs or runs a candidate.

## Try it from the terminal

Use Node.js 22.12+ and npm 10+. No token or model required. Run this in a trusted project with public terms. Your `.npmrc` can select registries that receive the queries.

```sh
npx agent-packages "plugin system" "middleware stack" --limit 3 --json
```

Quote each phrase separately. The CLI searches both sources, looks for related terms and checks the top matches. The JSON report gives your agent up to three matches and the evidence behind them. Omit `--json` for a short table in your terminal.

![A CLI search for plugin system and middleware stack ranks 315 candidates and returns three results in a 2.2 kB JSON report.](./assets/search.gif "Selected fields from one partial search with --limit 3 --json")

**315 candidates, three matches, 2.2 kB of JSON.** That was one partial search. GitHub limited some requests. The report still gave us enough to skip `middleware-stack-printer`. It can **print** a stack. We wanted to **run** one. The excerpt from `nanostack` connected both search terms, so we knew which API to check first.

<details>
<summary>What fit in 2.2 kB?</summary>

The animation shows selected fields from one run of this checkout. The command used two phrases and `--limit 3 --json`. The local model suggested two more phrases and reviewed the ranking. The CLI ranked 315 candidates, checked five and returned three verified releases. GitHub limited one search and one inspection failed, so `complete` was `false`.

The entire JSON report took 2,222 bytes on stdout, including the final newline. That measures the text available to the calling agent. Network traffic was larger. The CLI made 315 README lookups. Each lookup can use cached data. Results, report size and model availability vary.

</details>

## Use it with your coding agent

Add the [companion skill](./skills/agent-packages/SKILL.md) to your project and select the agents that should use it.

```sh
npx skills add 3rd-Eden/agent-packages
```

Then give your agent a task.

> Before you write a plugin runner, find a package that waits for each async hook to finish before it starts the next. Show me the best match and the line that proves the hooks run in order. Flag anything you still need to check.

The skill asks your agent to search before it writes reusable JavaScript or TypeScript. It can also create a local owner profile from your npm account and public contributor data. Review the identities before use.

**Keep `--intent` public.** [Version 0.3.0 on npm](https://www.npmjs.com/package/agent-packages/v/0.3.0) uses the task for judging. This checkout also uses it for ranking and can send words from it to providers by default. Keep secrets and internal names out of the task.

To try the same workflow yourself, describe the task in several ways. Include a lower-level operation and a tag.

```sh
npx agent-packages "plugin system" "middleware stack" \
  "serial hooks" "async hook runner" "keywords:middleware" \
  --intent "Wait for each hook to finish in order" --limit 3 --json
```

* Read `results[].evidence` first. A passage can describe a dependency. Check the finalist's API for the behavior you need.
* Use `matches` to see which queries found the package. Each number is an index into `queries`, starting at zero.
* Check `warnings` even when the command succeeds. A `verified` release can still have the wrong API, license or Node.js requirements.

## Control the search

Use `--limit` to control the number of matches your agent reads. The default is 20 results. A small shortlist still lets the CLI review all eligible READMEs. To reduce downloads, set `--readme-limit 20`. A smaller review can miss a good match buried in the results.

Add `--prefer 3rdeden` to search an owner's catalog too. A preferred owner alone does not guarantee a higher rank.

<details>
<summary>Read partial results, verification status and exit codes</summary>

Supply one to eight phrases of up to 180 characters each. The CLI prints tab-separated results and sends warnings and exclusions to stderr. With `--json`, read the report from stdout.

| Exit | What to do |
| --- | --- |
| 0 | Review the matches. Check for partial results before you pick one. |
| 1 | Check for failed searches and exclusions before you change the phrases. Offline npm results cannot pass `--verified-only`. |
| 2 | Check the input and configuration. This checkout returns `error.code` and `error.message` for invalid JSON-mode searches. |

In this checkout, check `complete` and `diagnostics`. If `complete` is false, look for the affected `provider`, `query`, `owner` or package `name`. Use `code` to identify the problem and `retryable` to decide whether another attempt can help. A complete search covers the requested work within the selected limits. Other packages can still match your task.

`stats` counts provider searches (`searches`), owner lookups (`catalogs`), README requests (`documentRequests`), ranked candidates (`candidates`), candidates checked (`checked`) and calls to provider inspection hooks (`inspections`). A provider can use cached data or make several HTTP requests per call.

The JSON report includes `queries`, `ai`, `results`, `excluded` and `warnings`. Each result identifies its `provider` and provider-local `id`. Its `matches` are zero-based indexes into `queries`. The primary `source` identifies where the metadata came from. The `sources` array lists all contributing searches, such as `["registry", "github"]`. Owner searches use `catalog` and custom providers default to `search`. Missing metadata can be null. The optional `evidence` field can be absent. A matching owner sets `preferred` even if it did not earn a promotion.

The npm provider searches a maintainer separately on each registry for up to four pages of 250 releases. Scope queries use one page and check the exact prefix. It checks the exact published version with `npm-registry-fetch`, rejects deprecated releases and checks GitHub repository status. Both archived and disabled flags must be false for verification. A verified repository still needs an API, license and compatibility review.

Use `verifiedOnly: true` or `--verified-only` to omit `unknown` results. An empty list can mean that checks failed. Read `warnings` and `excluded` before you conclude that nothing matched.

</details>

<details>
<summary>Keep the task local and search only the supplied phrases</summary>

In this checkout, use `--explicit` to rank results locally with the task. Providers still receive the search phrases. The CLI skips aliases, owner catalogs, automatic phrases, automatic tags and model calls. Explicit `keywords:` filters still work.

```sh
npx agent-packages logger --intent "Send logs to Slack" --explicit --json
```

The API option is `searchMode: 'explicit'`. You cannot combine this mode with a judge or forced intent expansion. For automatic discovery without task words in provider queries, use `--no-expand-intent` instead. A judge can still receive the full task. Neither `--no-ai` nor `--no-enrich` disables intent expansion by itself.

</details>

<details>
<summary>How automatic searches, README review and local models work</summary>

Offline and filter-only searches skip intent expansion. Online, a task can preserve direction in searches such as `wav to mp3`. Each provider or distinct registry can search up to eight phrases including aliases, suggestions and tags.

For example, run `agent-packages "mcp config" --json` and check `queries`. The [ts-js-slug-skill dictionary](https://www.npmjs.com/package/ts-js-slug-skill) expands `config` to `configuration`. If two independent results mention `MCP server` and a description contains `configurations`, the provider can also search for `mcp server configurations`. Packages from one repository count once. Each provider uses only its own public descriptions.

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

Use `--provider npm` or `--provider github` to select one source. Repeat the flag to combine sources. Even an npm-only search can contact GitHub to check repository status.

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
| `--verify-limit <count or all>` | Check candidates in rank order until the verified list fills or the candidates run out. A positive cap can leave the list short. The API option is `verifyLimit`. |
| `--explicit` | Search only supplied phrases and rank the task locally. |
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

## JavaScript API

To embed search in a tool, run `npm install agent-packages`. The package includes TypeScript declarations. Use `discover` in an ES module to get the same report as `--json`.

```js
import { discover } from 'agent-packages';

const report = await discover(['plugin system', 'middleware stack'], { limit: 3 });

for (const item of report.results) {
  const phrases = item.matches.map(i => report.queries[i]);
  console.log(item.name, phrases, item.evidence ?? item.description);
}
for (const warning of report.warnings) console.error(warning);
```

`discover(queries, options)` trims phrases and removes duplicates without regard to case. Its promise can reject with `TypeError` for invalid input or `RangeError` for invalid limits or too many owners. Provider failures can return a partial report. Set `readmeLimit` to control README review and `limit` to control the number of results.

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

## Status and help


The first CLI command also works with agent-packages 0.3.0 on npm. This checkout adds `--explicit`, `--verify-limit`, intent expansion, `complete`, `diagnostics` and `stats`. Run `npx agent-packages --help` to check which options you have.

[Report an issue](https://github.com/3rd-Eden/agent-packages/issues) with your version and a public example. Remove credentials and private registry URLs.

[Contributing](./CONTRIBUTING.md) · [MIT license](./LICENSE)
