import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assertEmitRoots, distEmitPaths, runtimeEmitPaths } from '../scripts/emit-roots.mjs';

const packageRoot = 'packages/void-plugin-hono-jsx';
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

function adapterTargets() {
  const paths = distEmitPaths(readJson(`${packageRoot}/package.json`));
  for (const path of runtimeEmitPaths(
    readFileSync(`${packageRoot}/src/plugins/shared/runtime-paths.ts`, 'utf8'),
  ))
    paths.add(path);
  return paths;
}

const projects = [
  ['tsconfig.server.json', 'dist/server', 'src/runtime'],
  ['tsconfig.browser.json', 'dist/browser', 'src/runtime'],
  ['tsconfig.plugins.json', 'dist/plugins', 'src/plugins'],
];

test('each published adapter entry is an emit root, not only a re-exported module', () => {
  const distPaths = adapterTargets();
  for (const [label, outDir, rootDir] of projects) {
    assertEmitRoots({
      label,
      packageRoot,
      outDir,
      rootDir,
      include: readJson(`${packageRoot}/${label}`).include,
      distPaths,
    });
  }
});

test('the include list from before f91788e omits the public server entry', () => {
  const historical = [
    'src/runtime/pages/api.tsx',
    'src/runtime/pages/form.ts',
    'src/runtime/markdown/context.ts',
    'src/runtime/pages/ssr-document.ts',
    'src/runtime/pages/ssr-page.ts',
    'src/runtime/islands/page.ts',
  ];
  assert.throws(
    () =>
      assertEmitRoots({
        label: 'tsconfig.server.json',
        packageRoot,
        outDir: 'dist/server',
        rootDir: 'src/runtime',
        include: historical,
        distPaths: adapterTargets(),
      }),
    /tsconfig\.server\.json include does not emit src\/runtime\/index\.ts/,
  );
});

test('the common Markdown package emits every published entry from src', () => {
  const root = 'packages/hono-markdown';
  const config = readJson(`${root}/tsconfig.json`);
  assertEmitRoots({
    label: 'packages/hono-markdown/tsconfig.json',
    packageRoot: root,
    outDir: config.compilerOptions.outDir,
    rootDir: config.compilerOptions.rootDir,
    include: config.include,
    distPaths: distEmitPaths(readJson(`${root}/package.json`)),
  });
});
