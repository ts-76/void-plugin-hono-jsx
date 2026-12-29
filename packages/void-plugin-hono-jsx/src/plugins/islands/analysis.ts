import { readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, dirname, basename } from 'node:path';
import { normalizePath, parseSync } from 'vite';
import { resolveEffectiveLayoutChain, type PageScanResult } from 'void/pages';
import {
  createIslandManifest,
  findIslandImports,
  findStaticCssImports,
  rewriteCssImportForVirtualModule,
  type IslandManifest,
} from 'void/pages-islands-plugin';
import { resolveComponent } from '../shared/resolve-component.ts';
import { markdownDiagnostic, type HonoMarkdownApi } from '../markdown/api.ts';

// Markdown graph sources are already JavaScript modules. Void 1.5 scans .md
// files as raw Markdown script blocks, so select its module parser for this input.
function graphFilename(filename: string) {
  return filename.endsWith('.md') ? `${filename}.tsx` : filename;
}

export function islandImports(
  code: string,
  filename: string,
  body: ReturnType<typeof parseSync>['program']['body'] = parseSync(filename, code).program.body,
) {
  const found = findIslandImports(code, graphFilename(filename));
  const attributed = body.filter(
    (node) =>
      node.type === 'ImportDeclaration' &&
      node.attributes?.some(
        ({ key }) =>
          ('name' in key && key.name === 'island') || ('value' in key && key.value === 'island'),
      ),
  );
  if (attributed.length !== found.length)
    throw new Error(
      `Hono islands: use one default import with exactly one island attribute using load, visible, idle or media:query in ${filename}.`,
    );
  return found;
}

export function registerIslandImports(
  code: string,
  filename: string,
  root: string,
  manifest: IslandManifest,
  found = islandImports(code, filename),
) {
  for (const entry of found) {
    if (!['load', 'visible', 'idle'].includes(entry.hydrate)) {
      const query = entry.hydrate.startsWith('media:') ? entry.hydrate.slice(6).trim() : '';
      let balance = 0;
      for (const character of query) {
        if (character === '(') balance++;
        if (character === ')') balance--;
        if (balance < 0) break;
      }
      if (!query || balance !== 0 || /[{};]/.test(query))
        throw new Error(
          `Hono islands: unsupported policy or invalid media query '${entry.hydrate}' in ${filename}.`,
        );
    }
    if (!entry.specifier.startsWith('.'))
      throw new Error(`Hono islands: use a relative TSX/JSX component import in ${filename}.`);
    const path = resolveComponent(entry.specifier, join(filename, '..'), ['.tsx', '.jsx']);
    if (!path || !/\.[jt]sx$/.test(path))
      throw new Error(
        `Hono islands: cannot resolve TSX/JSX component ${entry.specifier} in ${filename}.`,
      );
    const canonical = realpathSync(path);
    const id = normalizePath(relative(root, canonical));
    // Markdown emits the same canonical id, including the extension.
    manifest.entries.set(id, { islandId: id, componentPath: canonical, hydrate: entry.hydrate });
  }
  return found;
}

/** One analysis generation. Failed analyses retain only watch targets through onWatch. */
export function analyzeIslands(
  root: string,
  pagesDir: string,
  scan: PageScanResult,
  markdown: HonoMarkdownApi | undefined,
  onWatch: (file: string) => void,
) {
  const manifest = createIslandManifest(root, ['.tsx', '.jsx']);
  const pageFiles = new Set<string>();
  const graph = new Map<string, Set<string>>();
  const directlyInteractive = new Set<string>();
  const interactivePages = new Set<string>();
  const scriptOnlyPages = new Set<string>();
  // Never pass Markdown text to the JavaScript static-graph parser.
  for (const file of [
    ...scan.pages.map((page) => page.componentPath),
    ...scan.layouts.map((layout) => layout.filePath),
    ...scan.namedLayouts.map((layout) => layout.filePath),
  ]) {
    if (/\.md$/.test(file) && !markdown) throw new Error(`${markdownDiagnostic} ${file}`);
  }
  // Source and syntax results live for one analysis only, never across edits.
  type Analysis = {
    code: string;
    found: ReturnType<typeof findIslandImports>;
    edges: Array<{ specifier: string; target: string }>;
  };
  const analyses = new Map<string, Analysis>();
  const watched = new Set<string>();
  const watchedBases = new Set<string>();
  const watch = (file: string) => {
    const path = normalizePath(file);
    watched.add(path);
    onWatch(path);
  };
  const watchImport = (specifier: string, filename: string) => {
    const base = resolve(dirname(filename), specifier);
    if (watchedBases.has(base)) return;
    watchedBases.add(base);
    const bases = new Set([base]);
    // Keep missing targets observable through symlinked directories too.
    try {
      bases.add(join(realpathSync(dirname(base)), basename(base)));
    } catch {}
    try {
      bases.add(realpathSync(base));
    } catch {}
    for (const candidate of bases) {
      watch(candidate);
      for (const extension of ['.tsx', '.jsx', '.ts', '.js']) {
        watch(candidate + extension);
        watch(join(candidate, 'index' + extension));
      }
    }
  };
  const analyze = (canonical: string): Analysis => {
    const previous = analyses.get(canonical);
    if (previous) return previous;
    // Retain failed dependencies until recovery so an edit can trigger a rescan.
    watch(canonical);
    const code =
      canonical.endsWith('.md') && markdown
        ? markdown.getGraphSource(canonical)
        : readFileSync(canonical, 'utf8');
    const parsed = parseSync(canonical, code);
    if (parsed.errors.length)
      throw new Error(
        `Hono islands: cannot parse ${canonical}: ${parsed.errors.map((error) => error.message).join('; ')}`,
      );
    const body = parsed.program.body;
    const found = islandImports(code, canonical, body);
    const edges: Analysis['edges'] = [];
    for (const node of body) {
      const source =
        node.type === 'ImportDeclaration'
          ? node.source
          : node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration'
            ? node.source
            : undefined;
      const typeOnly =
        node.type === 'ImportDeclaration'
          ? node.importKind === 'type' ||
            (node.specifiers.length > 0 &&
              node.specifiers.every(
                (entry) => entry.type === 'ImportSpecifier' && entry.importKind === 'type',
              ))
          : (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') &&
            node.exportKind === 'type';
      if (!source || typeOnly || !source.value.startsWith('.')) continue;
      const target = resolveComponent(source.value, join(canonical, '..'), [
        '.tsx',
        '.jsx',
        '.ts',
        '.js',
      ]);
      if (!target || /\.[jt]sx?$/.test(target)) watchImport(source.value, canonical);
      if (target && /\.[jt]sx?$/.test(target))
        edges.push({ specifier: source.value, target: realpathSync(target) });
    }
    const analysis = { code, found, edges };
    analyses.set(canonical, analysis);
    return analysis;
  };
  const visit = (filename: string) => {
    const canonical = realpathSync(filename);
    if (graph.has(canonical)) return;
    const dependencies = new Set<string>();
    graph.set(canonical, dependencies);
    pageFiles.add(canonical);
    const { code, found, edges } = analyze(canonical);
    registerIslandImports(code, canonical, root, manifest, found);
    if (found.length) {
      if (!/\.[jt]sx$/.test(canonical) && !(canonical.endsWith('.md') && markdown))
        throw new Error('Hono islands: attributed imports require a static TSX/JSX module.');
      directlyInteractive.add(canonical);
    }
    for (const edge of edges) {
      if (found.some((entry) => entry.specifier === edge.specifier)) continue;
      dependencies.add(edge.target);
      visit(edge.target);
    }
  };
  for (const entry of [
    ...scan.pages.filter((page) => page.island).map((page) => page.componentPath),
    ...scan.layouts.filter((layout) => layout.island).map((layout) => layout.filePath),
    ...scan.namedLayouts.filter((layout) => layout.island).map((layout) => layout.filePath),
  ])
    visit(join(pagesDir, entry));
  const validated = new Set<string>();
  const validateInteractive = (filename: string) => {
    const canonical = realpathSync(filename);
    if (validated.has(canonical)) return;
    validated.add(canonical);
    const { found, edges } = analyze(canonical);
    if (found.length)
      throw new Error(
        'Hono islands: attributed imports inside an interactive component are unsupported; use ordinary component imports there.',
      );
    for (const edge of edges) validateInteractive(edge.target);
  };
  for (const entry of manifest.entries.values()) validateInteractive(entry.componentPath);
  for (const page of scan.pages.filter((page) => !page.island)) {
    for (const file of [
      page.componentPath,
      ...resolveEffectiveLayoutChain(page, scan.layouts, scan.namedLayouts).map(
        (layout) => layout.filePath,
      ),
    ])
      validateInteractive(join(pagesDir, file));
  }
  // Match the official adapters: retain static-layout CSS in the client build
  // even when the document itself needs no client-side JavaScript. Reuse the
  // analysis snapshot rather than rereading modules during entry generation.
  const cssImports = [
    ...new Set(
      [...pageFiles].flatMap((file) =>
        findStaticCssImports(analyses.get(file)!.code, graphFilename(file)).map((item) =>
          rewriteCssImportForVirtualModule(item.statement, item.specifier, file),
        ),
      ),
    ),
  ];
  const needsJS = new Set(directlyInteractive);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [file, dependencies] of graph)
      if (!needsJS.has(file) && [...dependencies].some((target) => needsJS.has(target))) {
        needsJS.add(file);
        changed = true;
      }
  }
  for (const page of scan.pages.filter((page) => page.island)) {
    const files = [
      page.componentPath,
      ...resolveEffectiveLayoutChain(page, scan.layouts, scan.namedLayouts).map(
        (layout) => layout.filePath,
      ),
    ];
    const hasIslands = files.some((file) => needsJS.has(realpathSync(join(pagesDir, file))));
    const hasScript = markdown?.getClientScripts().has(page.componentId);
    if (hasIslands || hasScript) interactivePages.add(page.componentId);
    if (hasScript && !hasIslands) scriptOnlyPages.add(page.componentId);
  }
  return {
    manifest,
    pageFiles,
    interactivePages,
    scriptOnlyPages,
    cssImports,
    dependencyFiles: watched,
  };
}
