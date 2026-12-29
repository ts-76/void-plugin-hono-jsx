# Contributing

Bug reports, fixes and documentation improvements are welcome. The project is licensed under [MIT](LICENSE).

## Setup

Use Node.js >=24.22.1 <25.0.0 and the repository lockfile:

```sh
vp install --frozen-lockfile
vp run build:markdown
vp run dev
```

Run `vp run check:source`, `vp fmt --check`, `vp run typecheck`, `vp run test`, and `npm run check:consumer`. Packed consumers require Playwright Chromium (`vp exec playwright install chromium`).
Run checks sequentially when they share example build output.

Format maintained code with the pinned Oxc formatter, Oxfmt:

```sh
vp fmt
vp fmt --check
```

The package CI checks formatting during `release:prepare`. `vite.config.ts` defines
the shared style and exclusions. Markdown documents and fixture content, dependency
locks, publisher security inventories and the adapter's legacy theme snapshot are
excluded so formatting does not rewrite authored syntax or recorded release bytes.

## Changes

Keep routing, request protocols, caching and build lifecycle in Void.
Framework upgrades need locked consumer checks and a documented support decision.
Add behavioral coverage for substantive changes and test the packed artifact.

Use Conventional Commit PR titles, such as `feat:`, `fix:`, `docs:` or `ci:`.
Mark breaking changes with `!` and include migration instructions.
Release Please manages versions and changelog; do not bump individual manifests manually.
Changes are grouped for release. A merged PR does not publish to npm.

In the PR, describe the resulting behavior, checks actually run and any remaining limitations.
Keep generated logs, screenshots, caches and tarballs out of Git.

## Shared Markdown package

`packages/hono-markdown` is published separately as `@ts-76/hono-markdown`. Release it before an adapter version that needs a newer range.
`vp run typecheck` and `vp run test` build it automatically; `npm run build:package` builds both packages.
`npm run check:consumer` verifies the independent package first, then installs both candidates for the real-app checks.
Local checks can select a candidate tarball with `HONO_MARKDOWN_PACKAGE`; accepted release checks always install the published package.
The adapter's legacy theme exports keep their own CSS snapshot and do not follow the common theme automatically.

## Bug reports

Include:

- Node, Void, Hono, Vite and adapter versions.
- A minimal reproduction and relevant configuration.
- Expected and actual behavior.
- Whether the failure occurs in dev, preview or static output.

Remove credentials, private URLs, personal paths and application data from reports.
Report vulnerabilities [privately](https://github.com/ts-76/void-plugin-hono-jsx/security/advisories/new), following [SECURITY.md](SECURITY.md).

## Release checks

Release Please manages versions and changelog. `npm run release:prepare` verifies the exact candidate, locked consumers and publisher; `npm run release:plan` reports remaining gates. Keep `release-policy.json`, audit inventories and publisher checks authoritative. A successful PR check is separate from release approval. Any consumer risk acceptance applies only to its documented release, locks and advisory content. Reassess new findings and changed dependencies before publication.


### Production approval

The workflow keeps the filename `npm-stage.yml` registered with npm. It publishes directly through `npm-production`.

For a reviewed release, enable `NPM_PRODUCTION_ENABLED` for the release window and dispatch `npm-stage.yml` at the matching v-prefixed tag through the ts-76-release-dispatch GitHub App. Check the commit, version, consumer results and artifact digest before approving `npm-production` as ts-76. Self-review and admin bypass must remain disabled. Approval publishes directly to npm with OIDC and provenance. Disable the variable afterwards. Verify registry integrity and provenance before retrying an uncertain upload.
