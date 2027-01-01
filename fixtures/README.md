# Consumer fixture roles

Current release preparation uses four package manifests/locks: `consumer-void-1-vite` (Void 1.21.1 with plain Vite 8.4.6), `consumer-void-1-vp` (Void 1.21.1 with Vite Plus 1.12.0 and Vite host 8.4.5), `consumer-void-1-hono-5` (Void 1.21.1 with Hono 5.0.6 and Vite 8.4.6) and `consumer-void-1-13` (Void 1.13.1 with Vite 8.4.6). All four overlay the shared source in `consumer/`. All four are required in CI for the exact same candidate bytes.

Only the Hono 5 stack adds [the Signals page and action](consumer-void-1-hono-5/pages/) to the shared pages. Run `RELEASE_CONSUMER_STACK=void-1-hono-5 npm run check:consumer` after building the Markdown package to exercise `/signals` in development and preview.

The package metadata in `consumer/`, `consumer-vite-8.3.4`, `consumer-latest-vite`, `consumer-scaffold-vp` and `consumer-latest-vp` records historical Void 0.x comparisons. It remains intact for investigation; current `RELEASE_CONSUMER_STACK` cannot select it. To compare an old release, use its archived source and these locks in isolation. The adapter rejects Void 0.26/0.27 at startup.

`static/` and `isr/` supply synthetic checks, not production deployments. The local ISR test-control API and placeholder resources must not be deployed. Run checks from [CONTRIBUTING](../CONTRIBUTING.md); current dependency and usage limits are in [SECURITY](../SECURITY.md).

`cloudflare/` is the dedicated bounded synthetic D1 verification fixture. Its manual account/resource authorization, migrations, public RC verification and cleanup are separate from local ISR regression checks. `scripts/check-cloudflare-consumer.mjs` refuses writes unless the endpoint identifies that exact fixture.
