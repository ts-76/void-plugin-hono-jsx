import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const repo = resolve(import.meta.dirname, '..');
const adapter = 'packages/void-plugin-hono-jsx';
const markdown = 'packages/hono-markdown';
const serverConfig = `${adapter}/tsconfig.server.json`;
const serverJs = `${adapter}/dist/server/index.js`;
const serverTypes = `${adapter}/dist/server/index.d.ts`;

// The server include list at f91788e^ included the re-exported modules but omitted index.ts.
const historicalInclude = [
  'src/runtime/pages/api.tsx',
  'src/runtime/pages/form.ts',
  'src/runtime/markdown/context.ts',
  'src/runtime/pages/ssr-document.ts',
  'src/runtime/pages/ssr-page.ts',
  'src/runtime/islands/page.ts',
];

function buildFixture(context) {
  const runtime = join(repo, '.runtime');
  mkdirSync(runtime, { recursive: true });
  const root = mkdtempSync(join(runtime, 'published-build-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));

  // Build both packages in isolation from the pretest's Markdown dist and any
  // previously emitted adapter files, while reusing the installed toolchain.
  cpSync(join(repo, 'packages'), join(root, 'packages'), {
    recursive: true,
    filter: (path) => !['dist', 'node_modules'].includes(basename(path)),
  });
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');
  const scope = join(root, adapter, 'node_modules/@ts-76');
  mkdirSync(scope, { recursive: true });
  symlinkSync(join(root, markdown), join(scope, 'hono-markdown'), 'junction');

  mkdirSync(join(root, 'scripts'));
  for (const file of [
    'package.json',
    'tsconfig.json',
    'CHANGELOG.md',
    'scripts/build-package.mjs',
    'scripts/build-markdown.mjs',
  ]) {
    cpSync(join(repo, file), join(root, file));
  }
  return root;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function exportTargets(value) {
  if (typeof value === 'string') return value.startsWith('./dist/') ? [value] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(exportTargets);
}

async function missingBuildFiles(root) {
  execFileSync(process.execPath, ['scripts/build-package.mjs'], {
    cwd: root,
    stdio: 'inherit',
    timeout: 60_000,
  });

  const targets = new Set();
  for (const packageDir of [adapter, markdown]) {
    const manifest = readJson(join(root, packageDir, 'package.json'));
    for (const target of exportTargets(manifest.exports)) {
      targets.add(join(root, packageDir, target));
    }
  }

  const { publicRuntimeModules, ...runtimePaths } = await import(
    pathToFileURL(join(root, adapter, 'dist/plugins/shared/runtime-paths.js')).href
  );
  for (const path of Object.values(runtimePaths)) targets.add(path);
  for (const { server, client } of Object.values(publicRuntimeModules)) {
    targets.add(server);
    targets.add(client);
  }

  return [...targets]
    .filter((path) => !statSync(path, { throwIfNoEntry: false })?.isFile())
    .map((path) => relative(root, path).split(sep).join('/'))
    .sort();
}

function updateServerConfig(root, update) {
  const file = join(root, serverConfig);
  writeFileSync(file, JSON.stringify(update(readJson(file))));
}

test('the package build emits every public export and runtime target', async (context) => {
  const root = buildFixture(context);
  assert.deepEqual(await missingBuildFiles(root), [], 'Missing files from build:package');
});

test('a valid include glob emits the server entry and its declaration', async (context) => {
  const root = buildFixture(context);
  updateServerConfig(root, (config) => ({
    ...config,
    include: ['src/runtime/index.*', ...historicalInclude],
  }));
  assert.deepEqual(await missingBuildFiles(root), [], 'Missing files from build:package');
});

for (const [name, comment] of [
  ['the include list before f91788e', ''],
  ['the include list before f91788e with an import in a comment', "\n// import '../index';\n"],
]) {
  test(`${name} leaves both server entry files missing`, async (context) => {
    const root = buildFixture(context);
    updateServerConfig(root, (config) => ({ ...config, include: historicalInclude }));
    appendFileSync(join(root, adapter, 'src/runtime/pages/api.tsx'), comment);
    assert.deepEqual(await missingBuildFiles(root), [serverTypes, serverJs]);
  });
}

test('disabled declaration emit is detected when server JavaScript still exists', async (context) => {
  const root = buildFixture(context);
  updateServerConfig(root, (config) => ({
    ...config,
    compilerOptions: { ...config.compilerOptions, declaration: false, declarationMap: false },
  }));
  const missing = await missingBuildFiles(root);
  assert.ok(missing.includes(serverTypes), `${serverTypes} should be reported missing`);
  assert.ok(statSync(join(root, serverJs)).isFile());
  assert.ok(
    missing.every((path) => path.endsWith('.d.ts')),
    missing.join('\n'),
  );
});
