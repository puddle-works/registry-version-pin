# Newest package version past the age cooldown

For one npm or JSR package, return the newest version that is not yanked, deprecated or a prerelease and was published at least N days ago, with its publish date, and the newest version overall when that is younger.

## For the user

Your builder will give you a one-line command to run it. It asks for the values below.

| What to enter | Kind | Default |
|---|---|---|
| Which registry to read: npm or jsr. | string | required |
| The package name: scope/name with or without the leading @ (anthropic-ai/sdk, @swamp-club/swamp-testing), or a plain npm name. JSR packages are always scope/name. | string | required |
| The cooldown in whole days, 0 or more: a version must have been published at least this long ago, compared with now in UTC. | integer | required |

**Ask it in words.** With the router in your desk, either of these answers without calling a model:

- `newest npm anthropic-ai/sdk older than 2 days`
- `newest jsr swamp-club/swamp-testing older than 7 days`

Write the package as `scope/name`, without the `@`. "at least" works in place of "older than", and "show" or "what is the" may come first.

**You get** one line, for example:

```text
@anthropic-ai/sdk on npm: 0.70.0, published 2026-12-07. Newest is 0.71.0, published 2026-12-09, younger than 2 days.
```

Deprecated (npm), yanked (JSR) and prerelease versions are never picked. Versions are ordered by version number, so a backport published later never counts as newer. When versions exist but none is old enough the answer is "No version is old enough yet."; a package the registry does not have is reported as not found. It reads only registry.npmjs.org and jsr.io, needs no credentials, and changes nothing but its own swamp result.

**In full:** One result: the chosen version and its publish date; the newest version overall and its date when that is younger than the cooldown; the line "No version is old enough yet." when none qualifies; or a not-found message for a package that does not exist.

## For the builder

Built by puddleworks-factory from the app spec `registry-version-pin`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/64af58d7-64aa-4474-bb57-df40113073aa), version 1, hash `30eae9599acbf5b499eba5484418133ce4d264edb5c56cc81a09392e4d1b8657`.

- Extension: `@puddleworks/registry-version-pin` in `extensions/models/registry_version_pin.ts`
- Entry point: workflow `@puddleworks/registry-version-pin` in
  `workflows/workflow-registry-version-pin.yaml`
- Recipe: workflow `@puddleworks/registry-version-pin-recipe` in
  `workflows/workflow-registry-version-pin-recipe.yaml`
- Delivery method: `packaged_script`

Create the model instance the workflow runs:

```bash
swamp model create @puddleworks/registry-version-pin registry-version-pin-model
```

Run it:

```bash
swamp workflow run @puddleworks/registry-version-pin --input registry=npm --input package=anthropic-ai/sdk --input days=2
```

Test it:

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/registry_version_pin.ts
$DENO test --allow-read extensions/models/registry_version_pin_test.ts
```

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.
