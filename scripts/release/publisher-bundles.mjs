import assert from 'node:assert/strict';
import { posix as path } from 'node:path';

// tar 8 ships self-contained bundles. Verify every shipped variant against
// the individual module maps from the same integrity-pinned tar archive.
function verifyTarBundles(files) {
  const prefix = 'node_modules/tar/';
  const references = new Map();
  for (const [file, text] of files) {
    if (!file.startsWith(prefix) || !file.endsWith('.js.map') || file.endsWith('.min.js.map'))
      continue;
    const map = JSON.parse(text);
    for (const [index, source] of map.sources.entries()) {
      const resolved = path.join(path.dirname(file), source);
      const content = references.get(resolved) ?? new Set();
      content.add(map.sourcesContent?.[index]);
      references.set(resolved, content);
    }
  }
  let embedded = 0;
  for (const format of ['commonjs', 'esm']) {
    for (const directory of ['', 'server/']) {
      const bundle = `${prefix}dist/${format}/${directory}index.min.js`;
      assert.ok(files.has(bundle) && files.has(bundle + '.map'), `Missing tar bundle: ${bundle}`);
      const map = JSON.parse(files.get(bundle + '.map'));
      assert.ok(Array.isArray(map.sources) && map.sources.length, `Empty tar map: ${bundle}`);
      assert.equal(
        map.sources.length,
        map.sourcesContent?.length,
        `Missing source content: ${bundle}`,
      );
      for (const [index, source] of map.sources.entries()) {
        const resolved = path.join(path.dirname(bundle), source);
        const content = map.sourcesContent[index];
        assert.ok(resolved.startsWith(prefix), `Unknown tar source path: ${source}`);
        assert.ok(
          typeof content === 'string' && content.length,
          `Missing bundled source: ${source}`,
        );
        assert.ok(references.get(resolved)?.has(content), `Bundled tar source differs: ${source}`);
        embedded++;
      }
    }
  }
  return embedded;
}

// Some upstream packages distribute bundled JS as their default entrypoint.
// Their source maps identify the embedded sources, which must match the exact
// packages represented in the audited inventory. Archive/file hashes remain
// the authority for the distributed executable bytes.
export function verifyPublisherBundles(files, inventory) {
  const names = new Set(inventory.map(({ name }) => name));
  let embedded = 0;
  for (const [file, text] of files) {
    if (!file.endsWith('.js.map')) continue;
    const map = JSON.parse(text);
    if (
      !Array.isArray(map.sources) ||
      !map.sources.some((source) => source.includes('node_modules/'))
    )
      continue;
    assert.equal(map.sources.length, map.sourcesContent?.length, `Missing source content: ${file}`);
    for (const [index, source] of map.sources.entries()) {
      if (!source.includes('node_modules/')) continue;
      const match = source.match(/^\.\.\/\.\.\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/);
      assert.ok(match, `Unknown bundled source path: ${source}`);
      const [, name] = match;
      assert.ok(names.has(name), `Bundled package is not audited: ${name}`);
      const content = map.sourcesContent[index];
      assert.ok(typeof content === 'string' && content.length, `Missing bundled source: ${source}`);
      const prefix = `node_modules/${name}/`;
      const found = [...files].some(([candidate, candidateText]) => {
        if (!candidate.startsWith(prefix) || !candidate.endsWith('.js.map')) return false;
        return JSON.parse(candidateText).sourcesContent?.includes(content);
      });
      assert.ok(found, `Bundled source differs from audited package: ${source}`);
      embedded++;
    }
  }
  if (names.has('tar')) embedded += verifyTarBundles(files);
  assert.ok(embedded, 'Expected bundled publisher sources were not inspected');
  return embedded;
}
