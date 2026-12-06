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

await test('tar bundles must match the individual audited modules by path and content', () => {
  const files = new Map();
  const inventory = [{ name: 'tar', version: '8.1.3' }];
  for (const format of ['commonjs', 'esm']) {
    const directory = `node_modules/tar/dist/${format}/`;
    files.set(
      directory + 'parser.js.map',
      JSON.stringify({ sources: ['../../src/parser.ts'], sourcesContent: ['audited source'] }),
    );
    for (const [entry, source] of [
      ['index.min.js', '../../src/parser.ts'],
      ['server/index.min.js', '../../../src/parser.ts'],
    ]) {
      files.set(directory + entry, 'bundle');
      files.set(
        directory + entry + '.map',
        JSON.stringify({ sources: [source], sourcesContent: ['audited source'] }),
      );
    }
  }
  assert.equal(verifyPublisherBundles(files, inventory), 4);
  const file = 'node_modules/tar/dist/esm/server/index.min.js.map';
  files.set(
    file,
    JSON.stringify({ sources: ['../../../src/parser.ts'], sourcesContent: ['stale source'] }),
  );
  assert.throws(() => verifyPublisherBundles(files, inventory), /Bundled tar source differs/);
  files.set(
    file,
    JSON.stringify({ sources: ['../../../src/other.ts'], sourcesContent: ['audited source'] }),
  );
  assert.throws(() => verifyPublisherBundles(files, inventory), /Bundled tar source differs/);
  files.delete(file);
  assert.throws(() => verifyPublisherBundles(files, inventory), /Missing tar bundle/);
});
