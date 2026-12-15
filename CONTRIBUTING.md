# Contributing to agent-packages

Use Node.js 26 LTS for development. Run these commands from the root of this repository.

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

The check validates the JSDoc and public declarations with TypeScript. The tests use a local npm registry and local GitHub endpoints.

## How search works

1. Search each provider with the caller's terms and aliases. The local model can add up to two public phrases. The task can add one phrase. Each provider can then search up to three related phrases and up to two frequent tags from its own public hits. Related phrases take priority over tags. The limit is eight searches per provider or per distinct npm registry. Filter-only searches skip automatic enrichment. Catalogs and tag results cannot trigger more searches.
2. Merge releases by provider and ID. Use the best position per package and query across providers. Rank names and descriptions with MiniSearch. Use this preliminary order to select documents.
3. Queue eligible candidates for README review without a default count limit. Start with exact names, up to six owner candidates and the leading hit from each caller page. Give priority to strong metadata matches from caller searches and searches without model phrases. Then consider automatic page leaders and alternate results from distinct repositories. Review the remaining candidates in preliminary rank order. Each merged package uses one place. Filter-only searches skip this step.
4. Parse the first 32,768 characters of each README with Marked. Index up to 100 distinct passages from paragraphs, list items and code examples. Keep single external link labels in integration sections and lists of adapters or plugins. Skip link destinations, navigation menus, images and installation commands. Compare word forms and adjacent pairs across all the requested phrases.
5. Combine search results, the best matching passage and the fraction of passages about the same subject by reciprocal rank. For automatic phrases, give extra weight to metadata matches when a passage covers at least two caller terms, or the only term for a single-word query. Dictionary expansions count toward coverage. Each position contributes `1 / (4 + zero-based rank)`. Require a matching passage with at least one word from a supplied phrase or alias. A second word can come from an automatic phrase. A copy of the package description does not count. After that first match, count distinct passages about a subject introduced in the name, description or opening paragraphs.
6. Keep exact names first. Promote up to two preferred packages when all words of a phrase match the name and description together or one README passage. Words of at least five characters allow prefixes and fuzzy matching.
7. When available, the local judge reviews the first 20 candidates. Check candidates in rank order until the verified list fills, the candidates run out or the search reaches the verification limit. Offline searches can fill the list with unknown results unless the caller requests verified results only. Combine verified repository redirects when the package name and provider relationship also match. Return verified results before unknowns.

The tool counts distinct task terms that the public phrases and aliases omit. It checks names, descriptions and all README passages it already read. It also checks word order in phrases such as “HTML to Markdown” and “Markdown from HTML”. More matches give a package a higher rank. Ties keep their previous order. Exact names and preferred matches keep their priority.

**Automatic searches help find candidates.** Automatic phrases and tags cannot add provider votes to a package already found by a caller phrase. A package found only through automatic searches needs a matching README passage to compete with direct hits. The other candidates remain available as fallbacks. An explicit `keywords:` filter still searches the requested tag.

## README retrieval

The npm provider requests the registry README with the version metadata and reuses a complete response for verification. The registry README can describe a newer release. GitHub reads the README from the default branch. For a merged package, the search can use the repository README if the registry has none. For a workspace package, this fallback uses the child directory’s `README.md`. If a lookup fails, the candidate stays in the ranking.

By default, the search tries every eligible candidate in the review queue (`--readme-limit all`). Each lookup has six seconds from the time it starts. The npm provider can read up to twelve registry documents at once. GitHub and custom providers share four concurrent lookups. A large search can use substantial bandwidth and disk space because each npm document includes all published versions. To reduce this cost, set a count or use `0` to skip README review. The option leaves provider page sizes, owner catalog selection, the judge shortlist and verification limits unchanged.

## Profile discovery

The command uses `npm whoami` on the public registry and checks up to 5,000 packages for scopes. Add any other accounts you own to `maintainers` by hand.

If npm cannot identify you, the command uses the signed-in GitHub CLI account. It checks up to five public non-fork repositories for a published root package whose npm maintainer matches the lowercase GitHub login without hyphens. Verify this inferred match before use.

The command follows GitHub repository links from your npm packages, including projects under organizations. Each repository counts once, regardless of how many packages it publishes or how many maintainers they have. A co-maintainer qualifies for `contributors` if either condition applies.

- They share at least 10 repositories with you and more than half of all your co-maintained GitHub repositories.
- Their npm username matches a GitHub contributor on at least two repositories where you both maintain a package.

For the second check, the command uses `gh` to sample up to 30 repositories across different owners and checks the first 100 contributors per repository. If GitHub is unavailable, the npm check still works. Contributors with more shared repositories take priority.

Searches prefer accounts in `contributors` as well as `maintainers`. Review these matches because usernames can belong to different people across services. Only your npm account supplies scopes. The file holds up to 12 identities, with your account and scopes first. Remove unrelated entries. If discovery fails, the command exits with code 2. You can also write the YAML file yourself.

## GitHub requests

The CLI uses `GITHUB_TOKEN` when set. For more frequent searches, supply a token with read access to public repositories. The API accepts an Octokit request function as `github` on `discover` or on each explicit provider factory. With an authorization header in the Octokit defaults, GraphQL fetches public repositories and their root manifests in one request per query. REST handles truncated manifests, workspace files, READMEs and repository verification. Anonymous searches use REST. If GitHub reports an exhausted GraphQL primary quota, the provider uses REST search for the rest of that run. It stops repository searches on secondary throttling or access denial. See [GitHub rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).
