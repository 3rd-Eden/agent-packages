# agent-packages

Search npm and public GitHub repositories by capability. Add custom providers for other sources. The CLI and API return up to 20 results by default. The JavaScript API also reports which queries matched, which candidates failed verification and which checks need a second look.

## Install

Use Node.js 22.12 or later and npm 10 or later. For local AI on a Mac, install the optional dependencies and check the system model with `fm models`.

```sh
npm install agent-packages
npx agent-packages --help
```

To make `agent-packages` the default search tool for JavaScript and TypeScript dependencies, install the agent skill in your project.

```sh
npx skills add 3rd-Eden/agent-packages
```

## Search by capability

A package can describe a plugin system as a middleware stack. Give the agent five distinct public queries that cover the task, a synonym, a lower-level operation, an input or output, and a related tag or phrase. Quote each query separately.

```sh
npx agent-packages "plugin system" "plugin manager" "middleware stack" "hook runner" "compose middleware" --intent "Run async hooks in registration order" --prefer 3rdeden
npx agent-packages "CSS processing framework" "CSS preprocessor" "CSS transformations" "stylesheet processor" "CSS middleware" --prefer 3rdeden --json
```

### Public task descriptions

**Treat `--intent` and the API field `intent` as public input.** By default, npm registries, GitHub and custom providers can receive words from the task. Omit secrets, customer data and internal names. If you already use intent, review your task descriptions before you upgrade.

Describe what the package must do. Include one requirement that separates similar packages. The tool can add one search phrase within the eight-query limit. For example, the first command adds `slack logger`. The second command keeps the task out of provider queries.

```sh
npx agent-packages logger --intent "Send logs to Slack" --json
npx agent-packages logger --intent "Send logs to Slack" --no-expand-intent --json
```

Use `--no-expand-intent` or `expandIntent: false` to disable this extra search. Local ranking still uses the task. An optional judge still receives the full task. A custom judge controls where it sends that data.

The tool can also preserve conversion direction in a search such as `wav to mp3`. Offline searches and filter-only queries skip intent expansion. Neither `--no-ai` nor `--no-enrich` disables it. Check `queries` in the JSON report to see the search phrases.

The tool counts distinct task terms that the public phrases and aliases omit. It checks names, descriptions and all README passages it already read. It also checks word order in phrases such as “HTML to Markdown” and “Markdown from HTML”. More matches give a package a higher rank. Ties keep their previous order. Exact names and preferred matches keep their priority.

Use `--json` to see the matching README passage in `evidence`. Check that the passage describes an operation the package provides. A package can also mention an operation performed by one of its dependencies.

Use `--prefer` to search an owner's catalog even when the public search misses a package. A preferred package must match a phrase to earn a higher position. For a known package, use its name and `--provider npm --no-enrich`.

### GitHub and npm

By default, the CLI and API search both sources. Use public terms because GitHub and each configured npm registry can receive them. To select a single source, pass `--provider npm` or `--provider github`. The npm provider still checks GitHub repository status when online.

```sh
npx agent-packages "middleware stack" "compose middleware" --provider npm --provider github --json
npx agent-packages "parse packet headers" --provider github --no-enrich
```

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

## Use the API

```js
import { discover } from 'agent-packages';

const report = await discover([
  'parallel task limit', 'promise concurrency', 'concurrency limiter',
  'throttle async functions', 'keywords:concurrency',
], {
  intent: 'Limit concurrent uploads and preserve result order',
  prefer: ['alice', '@team'],
  verifiedOnly: true,
});

for (const item of report.results) {
  console.log(item.name, item.evidence, item.matches.map(index => report.queries[index]));
}
```

The API accepts one to eight nonempty strings of up to 180 characters each. It trims terms and removes duplicates without regard to case. The package includes TypeScript declarations and JSDoc for each option and result field.

## Add a provider

Supply provider objects in the order to use for tied scores. A supplied list replaces both defaults. Include `npmProvider()` and `githubProvider()` to keep both sources. Each provider uses its own client, translates search syntax and converts records into the same candidate shape.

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

```js
import { discover, githubProvider, npmProvider } from 'agent-packages';
import tools from './tools.mjs';

const report = await discover(['parallel tasks', 'keywords:concurrency'], {
  providers: [npmProvider(), githubProvider(), tools],
});
```

The CLI accepts the same object as the default export of a trusted module. It loads only paths supplied explicitly on the command line. A provider executes with your user permissions. Never load a provider from an untrusted project.

```sh
npx agent-packages "parallel tasks" "keywords:concurrency" --provider npm --provider github --provider "$PWD/tools.mjs" --json
```

### Provider contract

* `id` is a unique lowercase identifier that starts with a letter. Digits and hyphens are allowed after the first character.
* Optional `mergeWith` names a provider whose release takes precedence when the package name and repository URL match. GitHub sets `mergeWith: 'npm'`. Supply a canonical repository URL. The release provider supplies the owners and performs the inspection. Without this option, identities stay separate.
* `search(term, context)` returns an array in descending order of relevance. For `keywords:concurrency`, the provider receives `concurrency` and `context.keyword === true`. Translate that to the provider's tag syntax or use it as plain text. Respect `context.limit`, currently 60.
* Each candidate needs a `name`. Supply a stable string `id` if names can collide. The default ID is the name. Optional fields are `version`, `description`, `readme`, `url`, `repository`, `keywords` and `owners`. The last two are arrays of strings. Keep the ID stable across searches and catalog pages. Different providers can use the same ID.
* Optional `catalog(owner, context)` returns the same shape. Only candidates whose `owners` include the requested identity are accepted.
* Optional `readme(candidate, context)` returns Markdown or plain text. Return `undefined` if the package has no README. Honor `context.signal` and `context.offline`. A provider that already has the text can return `readme` on its search hit and skip this hook.
* Optional `inspect(candidate, context)` returns a status and any verified metadata. Use `verified`, `unknown`, `deprecated`, `archived`, `disabled` or `unavailable`. Without this hook the result is `unknown`. An exception excludes the candidate as `metadata-unavailable`. The search response alone cannot mark a result verified.
* All hooks may be asynchronous. Each receives `context.offline`, a provider-specific `context.cache` map for this invocation and `context.warn(message)` for public warnings. Set `supportsOffline: true` only if all hooks honor offline mode. Providers own request deadlines, credentials and pagination.

### Search and ranking

1. Search each provider with the caller's terms and aliases. The local model can add up to two public phrases. The task can add one phrase. Each provider can then search up to three related phrases and up to two frequent tags from its own public hits. Related phrases take priority over tags. The limit is eight searches per provider or per distinct npm registry. Filter-only searches skip automatic enrichment. Catalogs and tag results cannot trigger more searches.
2. Merge releases by provider and ID. Use the best position per package and query across providers. Rank names and descriptions with MiniSearch. Use this preliminary order to select documents.
3. Queue eligible candidates for README review without a default count limit. Start with exact names, up to six owner candidates and the leading hit from each caller page. Give priority to strong metadata matches from caller searches and searches without model phrases. Then consider automatic page leaders and alternate results from distinct repositories. Review the remaining candidates in preliminary rank order. Each merged package uses one place. Filter-only searches skip this step.
4. Parse the first 32,768 characters of each README with Marked. Index up to 100 distinct passages from paragraphs, list items and code examples. Keep single external link labels in integration sections and lists of adapters or plugins. Skip link destinations, navigation menus, images and installation commands. Compare word forms and adjacent pairs across all the requested phrases.
5. Combine search results, the best matching passage and the fraction of passages about the same subject by reciprocal rank. For automatic phrases, give extra weight to metadata matches when a passage covers at least two caller terms, or the only term for a single-word query. Dictionary expansions count toward coverage. Each position contributes `1 / (4 + zero-based rank)`. Require a matching passage with at least one word from a supplied phrase or alias. A second word can come from an automatic phrase. A copy of the package description does not count. After that first match, count distinct passages about a subject introduced in the name, description or opening paragraphs.
6. Keep exact names first. Promote up to two preferred packages when all words of a phrase match the name and description together or one README passage. Words of at least five characters allow prefixes and fuzzy matching.
7. When available, the local judge reviews the first 20 candidates. Verify up to two batches of finalists, each at most the requested limit, with up to four concurrent checks. Combine verified repository redirects when the package name and provider relationship also match. Return verified results before unknowns.

**Automatic searches help find candidates.** Automatic phrases and tags cannot add provider votes to a package already found by a caller phrase. A package found only through automatic searches needs a matching README passage to compete with direct hits. The other candidates remain available as fallbacks. An explicit `keywords:` filter still searches the requested tag.

The npm provider requests the registry README with the version metadata and reuses a complete response for verification. The registry README can describe a newer release. GitHub reads the README from the default branch. For a merged package, the search can use the repository README if the registry has none. For a workspace package, this fallback uses the child directory’s `README.md`. If a lookup fails, the candidate stays in the ranking.

By default, the search tries every eligible candidate in the review queue (`--readme-limit all`). Each lookup has six seconds from the time it starts. The npm provider can read up to twelve registry documents at once. GitHub and custom providers share four concurrent lookups. A large search can use substantial bandwidth and disk space because each npm document includes all published versions. To reduce this cost, set a count or use `0` to skip README review. The option leaves provider page sizes, owner catalog selection, the judge shortlist and verification limits unchanged.

```sh
npx agent-packages "mcp config" --readme-limit 20 --json
```

### Abbreviations and related phrases

For example, run `agent-packages "mcp config" --no-ai --json` and check `queries`. The [ts-js-slug-skill dictionary](https://www.npmjs.com/package/ts-js-slug-skill) expands `config` to `configuration`. If two independent results mention `MCP server` and a description contains `configurations`, the provider can also search for `mcp server configurations`. Packages from one repository count once. Each provider uses only its own public descriptions.

On macOS, the CLI and API also request English word completions from the system spell checker through `osascript`. Only completions that occur in public results can become search terms. The dictionary and context rules work on all platforms, including when the spell checker is unavailable or the search is offline.

These rules apply to queries of one to four words with English letters. They skip scoped names, punctuation and filters. Use `--no-enrich --no-expand-intent` to keep only explicit terms and aliases. The `--no-ai` option leaves dictionary, spelling, context and tag searches enabled.

### Local model expansion and judging

On a Mac with Apple's `fm` CLI and the optional [fm-decisions](https://www.npmjs.com/package/fm-decisions) client, both steps run automatically. Version 0.1.1 of the client supports Node.js 22.12.0 or later. If an earlier installation skipped the client, run `npm install --include=optional`. Use `--no-ai` or `ai: false` to disable both steps. Set `AGENT_PACKAGES_AI=off` to disable automatic use across searches.

Before retrieval, the model receives only the caller's public phrases. It can suggest an operation and a technical mechanism. A suggestion must share a word stem with a public query or alias. This rule can exclude synonyms with no shared words. The search discards duplicates and invalid phrases and reserves one remaining search for a related phrase or tag. The providers receive the accepted phrases. Offline searches, filter-only queries and `--no-enrich` skip generation.

After ranking, the judge sees the original queries or the task supplied with `--intent`, plus candidate names, short descriptions and matching README excerpts of up to 200 characters. Treat all candidate text as untrusted data. A judge can promote up to three candidates after exact and preferred matches. All selected candidates still require verification.

Use `--json` to check `ai.expansion`, `ai.phrases` and `ai.judge`. The two steps report `off`, `unavailable`, `skipped`, `completed` or `failed`. A completed step can return no suggestions or promotions. A failure adds a warning and keeps the original terms or search ranking. Use `--judge fm` to request the local judge explicitly and get a warning if it cannot run.

The API also accepts a custom `judge({ intent, candidates, signal })`. Return up to three of the supplied IDs in order of preference and honor the abort signal. In this case `ai.judge` is `custom`. A custom judge controls where it sends task and candidate data.

## CLI options and preferences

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

## Create an owner profile

Sign in to public npm and run this command.

```sh
npx agent-packages profile init
```

The command creates `.agent-packages.yml` in the current directory. Use `profile init --profile <file>` to choose another path. Both creation and search use `AGENT_PACKAGES_PROFILE` when set unless you supply `--profile`. Initialization never overwrites a file.

The command uses `npm whoami` on the public registry and checks up to 5,000 packages for scopes. Add any other accounts you own to `maintainers` by hand.

If npm cannot identify you, the command uses the signed-in GitHub CLI account. It checks up to five public non-fork repositories for a published root package whose npm maintainer matches the lowercase GitHub login without hyphens. Verify this inferred match before use.

The command follows GitHub repository links from your npm packages, including projects under organizations. Each repository counts once, regardless of how many packages it publishes or how many maintainers they have. A co-maintainer qualifies for `contributors` if either condition applies.

- They share at least 10 repositories with you and more than half of all your co-maintained GitHub repositories.
- Their npm username matches a GitHub contributor on at least two repositories where you both maintain a package.

For the second check, the command uses `gh` to sample up to 30 repositories across different owners and checks the first 100 contributors per repository. If GitHub is unavailable, the npm check still works. Contributors with more shared repositories take priority.

Searches prefer accounts in `contributors` as well as `maintainers`. Review these matches because usernames can belong to different people across services. Only your npm account supplies scopes. The file holds up to 12 identities, with your account and scopes first. Remove unrelated entries. If discovery fails, the command exits with code 2. You can also write the YAML file yourself.

```sh
npx agent-packages "plugin system" "plugin manager" "middleware stack" "hook runner" "compose middleware" --profile .agent-packages.yml
```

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

## Reports and verification

The JSON report includes `queries`, `ai`, `results`, `excluded` and `warnings`. Each result identifies its `provider` and provider-local `id`. Its `matches` are zero-based indexes into `queries`. The primary `source` identifies where the metadata came from. The `sources` array lists all contributing searches, such as `["registry", "github"]`. Owner searches use `catalog` and custom providers default to `search`. Missing metadata is null. A matching owner sets `preferred` even if it did not earn a promotion.

The CLI prints compact tab-separated results and sends warnings and exclusions to stderr. Exit 0 means at least one result, 1 means no results and 2 means invalid input. A partial failure can produce results and warnings together.

The npm provider searches a maintainer separately on each registry for up to four pages of 250 releases. Scope queries use one page and check the exact prefix. It checks the exact published version with `npm-registry-fetch`, rejects deprecated releases and checks GitHub repository status. Both archived and disabled flags must be false for verification. A verified repository still needs an API, license and compatibility review.

The npm provider uses `@npmcli/config` and `npm-registry-fetch` for searches and release data. It reads npm settings from the current project, user and global configuration files. Environment variables take precedence. Run the command in a trusted project because its `.npmrc` can set registry URLs and reference environment variables.

For example, the following project configuration sends general queries to two registries. Both scopes share one search on the second registry.

```ini
registry=https://packages.example.com/npm/
@team:registry=https://packages.example.com/internal/
@tools:registry=https://packages.example.com/internal/
```

Each registry has its own results page and follow-up queries. Terms learned from one registry stay on that registry. The npm provider sends an explicit scope or scoped package name only to its configured registry. It accepts a hit only from the registry npm selects for that package. A registry must support `/-/v1/search` for discovery. If a search fails, the report includes a warning and keeps results from the other registries.

The CLI uses `GITHUB_TOKEN` when set. For more frequent searches, supply a token with read access to public repositories. The API accepts an Octokit request function as `github` on `discover` or on each explicit provider factory. With an authorization header in the Octokit defaults, GraphQL fetches public repositories and their root manifests in one request per query. REST handles truncated manifests, workspace files, READMEs and repository verification. Anonymous searches use REST. If GitHub reports an exhausted GraphQL primary quota, the provider uses REST search for the rest of that run. It stops repository searches on secondary throttling or access denial. See [GitHub rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

A failed or rate-limited provider adds a warning and leaves usable hits from other providers available. Use public search terms and identities. The library never installs a search result or runs candidate code. It stores no search index between invocations.

## Development

Use Node.js 26 LTS. Run these commands from the workspace root. The check validates the JSDoc and public declarations with TypeScript. The tests use a local npm registry and local GitHub endpoints.

```sh
npm ci
npm run check --workspace agent-packages
npm test --workspace agent-packages
npm pack --workspace agent-packages --dry-run
```

## License

[MIT](./LICENSE)
