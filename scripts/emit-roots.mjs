import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

/** `dist/server/index.js` and `dist/server/index.d.ts` both name `server/index`. */
export function distEmitPaths(pkg) {
  const paths = new Set();
  const add = (spec) => {
    if (typeof spec !== 'string') return;
    const match = /^\.\/dist\/(.+)\.(?:js|d\.ts)$/.exec(spec);
    if (match) paths.add(match[1]);
  };
  for (const entry of Object.values(pkg.exports ?? {})) {
    if (typeof entry === 'string') add(entry);
    else if (entry && typeof entry === 'object') for (const spec of Object.values(entry)) add(spec);
  }
  return paths;
}

/** Runtime path strings such as `../../server/index.js`, relative to `dist/`. */
export function runtimeEmitPaths(source) {
  const paths = new Set();
  for (const match of source.matchAll(/['"]\.\.\/\.\.\/([^'"]+)\.js['"]/g)) paths.add(match[1]);
  return paths;
}

function outputPrefix(outDir) {
  if (outDir === 'dist') return '';
  if (outDir.startsWith('dist/')) return outDir.slice('dist/'.length);
  throw new Error(`outDir must be dist or dist/<name>, got ${outDir}`);
}

function posix(path) {
  return path.replaceAll('\\', '/');
}

function walkTypeScript(directory, files) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) walkTypeScript(path, files);
    else if (/\.[cm]?tsx?$/.test(name) && !name.endsWith('.d.ts')) files.push(path);
  }
}

function includeRoots(packageRoot, include) {
  const files = [];
  for (const entry of include) {
    const path = join(packageRoot, entry);
    if (!existsSync(path)) continue;
    if (statSync(path).isDirectory()) walkTypeScript(path, files);
    else files.push(path);
  }
  return files;
}

function resolveSource(base) {
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function importSpecifiers(source) {
  const specs = [];
  for (const match of source.matchAll(/(?:\bfrom\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g))
    specs.push(match[1]);
  return specs;
}

/** Include roots plus every relative module they import. tsc emits this set. */
export function emittedSources(packageRoot, include) {
  const emitted = new Set();
  const queue = includeRoots(packageRoot, include);
  while (queue.length) {
    const file = queue.pop();
    const key = posix(relative(packageRoot, file));
    if (emitted.has(key)) continue;
    emitted.add(key);
    for (const spec of importSpecifiers(readFileSync(file, 'utf8'))) {
      const resolved = resolveSource(join(dirname(file), spec));
      if (resolved && posix(relative(packageRoot, resolved)).startsWith('src/'))
        queue.push(resolved);
    }
  }
  return emitted;
}

function sourceCandidates(rootDir, relativeStem) {
  return [`${rootDir}/${relativeStem}.ts`, `${rootDir}/${relativeStem}.tsx`];
}

/**
 * Published `dist/<stem>.js` files this tsconfig is responsible for that tsc
 * would not emit. An entry is emitted only when it is included or imported
 * from an included file; listing the modules it re-exports does not emit the
 * entry (f91788e).
 */
export function missingEmitRoots({ packageRoot, outDir, rootDir, include, distPaths }) {
  const prefix = outputPrefix(outDir);
  const emitted = emittedSources(packageRoot, include);
  const missing = [];
  for (const distPath of [...distPaths].sort()) {
    const relativeStem =
      prefix === ''
        ? distPath
        : distPath.startsWith(`${prefix}/`)
          ? distPath.slice(prefix.length + 1)
          : null;
    if (!relativeStem) continue;
    const candidates = sourceCandidates(rootDir, relativeStem);
    const present = candidates.find((file) => existsSync(join(packageRoot, file)));
    if (!present || !emitted.has(present)) missing.push(present ?? candidates[0]);
  }
  return missing;
}

export function assertEmitRoots(options) {
  const missing = missingEmitRoots(options);
  if (missing.length === 0) return;
  throw new Error(
    `${options.label} include does not emit ${missing.join(', ')}. Add each published entry file itself to include, or import it from an included file; listing only the modules it re-exports omits the entry and its declarations (this shipped in f91788e).`,
  );
}
