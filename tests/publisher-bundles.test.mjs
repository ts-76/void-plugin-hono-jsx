import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPublisherBundles } from '../scripts/release/publisher-bundles.mjs';

await test('bundled sources must match the audited installed packages', () => {
  const files = new Map([
    [
      'node_modules/glob/dist/commonjs/index.min.js.map',
      JSON.stringify({
        sources: ['../../node_modules/minimatch/src/index.ts'],
        sourcesContent: ['fixed source'],
      }),
    ],
    [
      'node_modules/minimatch/dist/commonjs/index.js.map',
      JSON.stringify({ sources: ['../../src/index.ts'], sourcesContent: ['fixed source'] }),
    ],
  ]);
  const inventory = [{ name: 'minimatch', version: '11.0.2' }];
  assert.equal(verifyPublisherBundles(files, inventory), 1);
  assert.throws(() => verifyPublisherBundles(files, []), /not audited/);
  files.set(
    'node_modules/minimatch/dist/commonjs/index.js.map',
    JSON.stringify({ sources: ['../../src/index.ts'], sourcesContent: ['different source'] }),
  );
  assert.throws(() => verifyPublisherBundles(files, inventory), /differs/);
  assert.throws(() => verifyPublisherBundles(new Map(), inventory), /not inspected/);
});

await test('tar must use all four raw modules and exclude unauditable bundles', () => {
  const inventory = [{ name: 'tar', version: '8.2.3' }];
  const files = new Map();
  const pkg = { exports: { '.': {}, './core': {} } };
  for (const [condition, format, field] of [
    ['require', 'commonjs', 'main'],
    ['import', 'esm', 'module'],
  ]) {
    const base = `./dist/${format}/`;
    pkg[field] = base + 'server/index.js';
    pkg.exports['.'][condition] = { default: pkg[field] };
    pkg.exports['./core'][condition] = { default: base + 'index.js' };
    for (const entry of ['server/index.js', 'index.js'])
      files.set(`node_modules/tar/dist/${format}/${entry}`, 'module');
  }
  const manifest = 'node_modules/tar/package.json';
  files.set(manifest, JSON.stringify(pkg));
  assert.equal(verifyPublisherBundles(files, inventory), 4);
  const bundle = 'node_modules/tar/dist/esm/core.min.js';
  files.set(bundle, 'unverified');
  assert.throws(() => verifyPublisherBundles(files, inventory), /Unexpected tar bundle/);
  files.delete(bundle);
  files.set(manifest, JSON.stringify({ ...pkg, main: './dist/commonjs/index.min.js' }));
  assert.throws(() => verifyPublisherBundles(files, inventory), assert.AssertionError);
  files.set(manifest, JSON.stringify(pkg));
  files.delete('node_modules/tar/dist/esm/server/index.js');
  assert.throws(() => verifyPublisherBundles(files, inventory), /Missing tar module/);
});
