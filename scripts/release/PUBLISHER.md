# Private npm publisher dependency exception

The private runtime pins `postcss-selector-parser` 7.2.1 and omits the unused `npm init` dependencies `init-package-json` and `promzard`. The upstream npm manifest retains its declared ranges. The installer extracts only the locked packages from verified archives, so this runtime does not support project initialization. Do not run a dependency install inside it.

The publisher reconstructs the official npm 11.21.1 CLI from integrity-pinned archives. Its private lock selects `glob` 14.0.7, `minimatch` 11.0.10 and `tar` 8.1.3 outside the ranges specified by npm and several of its dependencies. This dependency selection is supported only for the restricted release commands. `path-scurry` 3.0.0 and `@isaacs/nonrecursive-glob-match` 1.1.0 are pinned dependencies.

`glob` 14.0.7 fixes GHSA-c6wh-w8c3-cv3g, but its published default entrypoints still embed `minimatch` 11.0.5. After verifying the archive integrity, the reconstruction selects glob's published raw CommonJS and ESM entrypoints and removes the bundled executables and their maps. Those entrypoints resolve the pinned `minimatch` 11.0.10 covered by the OSV inventory.

Bundle verification compares embedded third-party sources against the exact installed packages in the OSV inventory. It also requires all four `tar` 8 bundles and compares their embedded sources by path and content with the individual module maps from the same pinned archive. Integrity hashes pin the reconstructed runtime files. A fresh OSV audit must have zero unreviewed findings.

The reconstruction adapts the npm and pacote call sites used by pack and tarball publication to the tar 8 stream, extraction and listing APIs. It checks the expected upstream call sites before applying the changes and hashes the resulting files with the rest of the runtime.

The publisher CI also checks the actual pinned CLI's pack/ignore behavior, version operation, and `publish` and `stage publish` dry-runs against a local registry that rejects writes. These checks do not establish compatibility for other npm commands or prove real OIDC exchange, provenance signing, or registry acceptance. The existing release-time OIDC, exact-artifact, provenance and owner approval gates remain required. Replace this exception with an upstream-supported dependency set when available; update the lock, inventory, file hashes, bundle verification and tests together.
