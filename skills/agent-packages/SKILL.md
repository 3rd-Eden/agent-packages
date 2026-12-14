---
name: agent-packages
description: Search for existing packages before planning or implementing reusable JavaScript or TypeScript logic, including bug fixes, or when finding or comparing dependencies.
when_to_use: >-
  Invoke for “Plan retries with exponential backoff,” “Fix the CSV importer to handle quoted fields,” or “Find a concurrency limiter.”
  Skip this skill for “Which version of p-limit do we use?” Check the project lockfile.
---

Before you propose or write reusable JavaScript or TypeScript logic, run `agent-packages` first and inspect the results. Do this even for bug fixes and when the user has not asked for a dependency. For installed versions, check the project lockfile locally.

Before searching, check `AGENT_PACKAGES_PROFILE` or, if unset, `.agent-packages.yml` in the current directory. If missing, run `npx agent-packages profile init`. This checks the signed-in npm account and public scopes. Verify any account inferred from GitHub before use. Skip initialization if these lookups are restricted.

Review maintainers, scopes and recurring contributors. Contributors are separate accounts that also receive search preference. Use `--profile .agent-packages.yml` to prefer them. Omit the flag if the environment already selects a profile. If setup fails or the profile is untrusted, explain why and search without it. Omit the flag and unset `AGENT_PACKAGES_PROFILE` for that command only.

**Treat `--intent` as public input.** Providers can receive words from the task by default. Write one short sentence with a requirement that distinguishes suitable packages. Omit secrets, customer data and private identifiers. If you cannot describe the task in public terms, omit `--intent`.

Use `--no-expand-intent` to keep the task out of provider queries while retaining local ranking. The optional judge still receives the task. Neither `--no-ai` nor `--no-enrich` disables intent expansion.

Quote five distinct public queries separately. Cover the task, a synonym, a lower-level operation, an input or output, and a related tag or phrase.

```sh
npx agent-packages "stream CSV" "incremental CSV parser" "decode quoted fields" "rows from readable stream" "keywords:csv" --intent "Parse quoted fields across stream chunks" --profile .agent-packages.yml --json
```

Check that each candidate's `evidence` describes what the package itself does. The passage can describe one of its dependencies. If unclear, read the candidate's README.

Prefer a suitable existing package. Before proposing custom code, explain which requirement the candidates miss. A familiar package name cannot replace a search.

On exit 1, check `warnings` and try other terms. On exit 2, report the error. A failed search does not establish that no package fits.
