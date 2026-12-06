import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// npm 11 expects tar 7's Minipass API. Adapt the pack and tarball publication
// paths to tar 8 after verifying the upstream archives and before hashing the runtime.
export function adaptPublisherTar(runtime) {
  function rewrite(file, changes) {
    const target = path.join(runtime, file);
    let source = readFileSync(target, 'utf8');
    for (const [before, after] of changes) {
      assert.equal(source.split(before).length, 2, `Unexpected tar call site: ${file}`);
      source = source.replace(before, after);
    }
    writeFileSync(target, source);
  }

  rewrite('node_modules/pacote/lib/dir.js', [
    [
      "const { resolve } = require('node:path')",
      "const { resolve } = require('node:path')\nconst { Readable } = require('node:stream')",
    ],
    [
      'tar.c(tarCreateOptions(this.package), files)',
      'Readable.fromWeb(tar.create(tarCreateOptions(this.package), files))',
    ],
  ]);
  rewrite('node_modules/pacote/lib/util/tar-create-options.js', [
    [
      `  filter: (path, stat) => {
    if (isPackageBin(manifest, path)) {
      stat.mode |= 0o111
    }
    return true
  },`,
      `  onWriteEntry: entry => {
    if (isPackageBin(manifest, entry.path)) {
      entry.mode |= 0o111
    }
  },`,
    ],
  ]);
  rewrite('node_modules/pacote/lib/fetcher.js', [
    [
      `  #extract (dest, tarball) {
    const extractor = tar.x(this.#tarxOptions({ cwd: dest }))
    const p = new Promise((resolve, reject) => {
      extractor.on('end', () => {
        resolve({
          resolved: this.resolved,
          integrity: this.integrity && String(this.integrity),
          from: this.from,
        })
      })

      extractor.on('error', er => {
        log.warn('tar', er.message)
        log.silly('tar', er)
        reject(er)
      })

      tarball.on('error', er => reject(er))
    })

    tarball.pipe(extractor)
    return p
  }`,
      `  async #extract (dest, tarball) {
    await tar.extract({ ...this.#tarxOptions({ cwd: dest }), input: tarball })
    return {
      resolved: this.resolved,
      integrity: this.integrity && String(this.integrity),
      from: this.from,
    }
  }`,
    ],
  ]);
  rewrite('lib/utils/tar.js', [
    [
      '  const stream = tar.t({\n    onentry (entry) {',
      '  await tar.list({\n    input: tarball,\n    onEntry (entry) {',
    ],
    ['  stream.end(tarball)\n', ''],
  ]);
}
