import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadPublisherPolicy, requestBytes, verifyPublisher } from './publisher.mjs';
import { sha256 } from './gate.mjs';
import { adaptPublisherTar } from './publisher-tar.mjs';

const policy = loadPublisherPolicy();
const local = process.argv.includes('--local');
assert.equal(process.version, `v${policy.node}`);
if (local) assert.notEqual(process.env.GITHUB_ACTIONS, 'true');
else {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
}
assert.equal(
  JSON.parse(readFileSync('release-policy.json', 'utf8')).publisherVersion,
  policy.version,
);
assert.ok(process.env.RUNNER_TEMP);
const root = path.join(process.env.RUNNER_TEMP, 'publisher-cli');
mkdirSync(root, { mode: 0o700 });
const lockBytes = readFileSync(new URL('./npm-publisher-lock.json', import.meta.url));
assert.equal(sha256(lockBytes), policy.lockSha256, 'Publisher lock changed');
const lock = JSON.parse(lockBytes);
const extractor = new URL('./extract-publisher.py', import.meta.url).pathname;
let archiveSequence = 0;
async function extract(url, integrity, target, withoutBundle = false) {
  const sequence = archiveSequence++;
  assert.ok(url.startsWith('https://registry.npmjs.org/'));
  assert.match(integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
  const bytes = await requestBytes(url, {}, 32 * 1024 * 1024);
  assert.equal(
    `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    integrity,
    'Publisher archive integrity changed',
  );
  const archive = path.join(root, `archive-${sequence}-${sha256(bytes)}.tgz`);
  writeFileSync(archive, bytes, { mode: 0o600, flag: 'wx' });
  try {
    execFileSync('python3', [
      extractor,
      archive,
      target,
      ...(withoutBundle ? ['--without-bundle'] : []),
    ]);
  } finally {
    rmSync(archive, { force: true });
  }
}
const runtime = path.join(root, 'package');
await extract(policy.distribution.url, policy.distribution.integrity, runtime, true);
const manifestPath = path.join(runtime, 'package.json');
const manifest = JSON.parse(readFileSync(manifestPath));
assert.equal(manifest.version, policy.version);
// The upstream dependency ranges remain unchanged. Security-fixed dependencies in the
// private lock exceed upstream ranges; see PUBLISHER.md. Never run install/scripts here.
for (const key of ['devDependencies', 'workspaces', 'scripts']) delete manifest[key];
manifest.private = true;
assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
assert.ok(!manifest.overrides && !manifest.resolutions);
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(path.join(runtime, 'package-lock.json'), lockBytes);
const entries = Object.entries(lock.packages).filter(([name]) => name);
let next = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (next < entries.length) {
      const [name, entry] = entries[next++];
      assert.match(
        name,
        /^node_modules\/(?:@[\w.-]+\/)?[\w.-]+(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/,
      );
      assert.ok(
        !entry.dev && !entry.link && !entry.hasInstallScript,
        'Publisher dependencies must be runtime data only',
      );
      await extract(entry.resolved, entry.integrity, path.join(runtime, name));
    }
  }),
);
// Resolve dependencies from the audited inventory, including Node's module-sync
// condition. Bundled entrypoints can embed older or unverifiable sources.
for (const name of ['glob', 'minimatch', '@isaacs/nonrecursive-glob-match', 'tar']) {
  const directory = path.join(runtime, 'node_modules', name);
  const file = path.join(directory, 'package.json');
  const pkg = JSON.parse(readFileSync(file));
  const raw = pkg.exports['./raw'];
  for (const [condition, format, field] of [
    ['require', 'commonjs', 'main'],
    ['import', 'esm', 'module'],
  ]) {
    const bundled = `./dist/${format}/index.min.js`;
    assert.equal(pkg.exports['.'][condition].default, bundled);
    const base = `./dist/${format}/`;
    assert.equal(raw[condition].default, base + (name === 'tar' ? 'server/index.js' : 'index.js'));
    if (name === 'tar') {
      const core = base + 'core.min.js';
      assert.equal(pkg.exports['./core'][condition].default, core);
      assert.equal(pkg.exports['./core/raw'][condition].default, base + 'index.js');
      rmSync(path.join(directory, core));
      rmSync(path.join(directory, core + '.map'));
    }
    assert.equal(pkg[field], bundled);
    pkg[field] = raw[condition].default;
    rmSync(path.join(directory, bundled));
    rmSync(path.join(directory, bundled + '.map'));
  }
  if (name === 'tar') pkg.exports['./core'] = pkg.exports['./core/raw'];
  if (name === 'minimatch' || name === '@isaacs/nonrecursive-glob-match') {
    assert.equal(pkg.exports['.']['module-sync'].default, './dist/esm/index.min.js');
    assert.deepEqual(raw['module-sync'], raw.import);
  }
  pkg.exports['.'] = raw;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}
adaptPublisherTar(runtime);

const cli = path.join(runtime, policy.distribution.entry);
verifyPublisher(cli, policy, { local });
const output = execFileSync(process.execPath, [cli, '--version'], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    HOME: root,
    NPM_CONFIG_USERCONFIG: path.join(root, 'empty.npmrc'),
  },
  encoding: 'utf8',
});
assert.equal(output.trim(), policy.version);
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `RELEASE_CLI=${cli}\n`);
console.log(
  `Verified private npm ${policy.version} runtime with locked fixed dependencies: ${cli}`,
);
