import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  pagesRuntimePath,
  clientRuntimePath,
  markdownRuntimePath,
  ssrPagePath,
  publicRuntimeModules,
} from '../shared/runtime-paths.ts';
import {
  createPagesPlugin,
  generateComponentManifest,
  resolvePagesDir,
  scanPages,
  type StaticPageDataBuildOptions,
  type PagesPluginOptions,
  resolveStaticPageDataBuildOptions,
  type PageScanResult,
} from 'void/pages';
import { mergeConfig, normalizePath, type Plugin, type UserConfig } from 'vite';
import { assertLinkPrefetchValue, parseCacheFor } from 'void/pages-prefetch';
import { honoJsxTransform } from '../shared/jsx-transform.ts';
import { honoIslands } from '../islands/plugin.ts';
import { markdownApi, markdownDiagnostic, type HonoMarkdownApi } from '../markdown/api.ts';
import { warnUnsupportedVersions } from '../shared/compatibility.ts';
import { pagesProtocolVersion } from '../shared/protocol.ts';

const rendererId = 'virtual:void-pages-renderer';
const clientId = 'virtual:void-pages-client';

function assertComponentFile(file: string, kind: 'page' | 'layout', markdown = false) {
  if (/\.md$/.test(file)) {
    if (markdown && kind === 'page') return;
    if (markdown) throw new Error('Hono Markdown: layouts must remain TSX/JSX: ' + file);
    throw new Error(`${markdownDiagnostic} ${kind}: ${file}`);
  }
  if (!/\.[jt]sx$/.test(file))
    throw new Error(`Hono Pages: only standard TSX/JSX ${kind}s are supported: ${file}.`);
}

export type HonoJsxOptions = {
  viewTransitions?: boolean;
  /** A default-exported local TSX/JSX component; keeps the current page mounted. */
  navigationFallback?: { component: string; delay?: number };
  prefetch?: PagesPluginOptions['prefetch'];
  /**
   * Reload the destination when a tab navigates against a newer deployment (Void 1.12.1+).
   * Defaults to `true`. Turn it off to keep error boundaries in charge.
   */
  deployRecovery?: boolean;
};

function clientOptions(options: HonoJsxOptions) {
  const viewTransitions = options.viewTransitions ?? false;
  const prefetchDefaultStrategy = options.prefetch?.defaultStrategy ?? false;
  assertLinkPrefetchValue(prefetchDefaultStrategy, 'prefetch.defaultStrategy');
  const prefetchHoverDelay = options.prefetch?.hoverDelay ?? 75;
  const cacheFor = options.prefetch?.cacheFor ?? '30s';
  if (!Number.isFinite(prefetchHoverDelay) || prefetchHoverDelay < 0)
    throw new Error('Hono Pages: prefetch.hoverDelay must be a finite non-negative number.');
  const prefetchDefaultCacheFor = parseCacheFor(cacheFor);
  if (
    ![prefetchDefaultCacheFor.stale, prefetchDefaultCacheFor.expires].every(
      (value) => Number.isFinite(value) && value >= 0,
    ) ||
    prefetchDefaultCacheFor.stale > prefetchDefaultCacheFor.expires
  ) {
    throw new Error(
      'Hono Pages: prefetch.cacheFor must have finite non-negative durations, with stale <= expires.',
    );
  }
  return { viewTransitions, prefetchHoverDelay, prefetchDefaultCacheFor, prefetchDefaultStrategy };
}

/** Compose Hono JSX transformation, Pages and islands using verified Void contracts. */
export function voidHonoJsx(options: HonoJsxOptions = {}): Plugin[] {
  const navigationOptions = clientOptions(options);
  const root = process.cwd();
  const fallback = options.navigationFallback;
  let fallbackPath: string | undefined;
  const fallbackDelay = fallback?.delay ?? 150;
  if (fallback !== undefined) {
    if (!/\.[jt]sx$/.test(fallback.component))
      throw new Error('Hono Pages: navigationFallback.component must name a local TSX/JSX file.');
    if (!Number.isFinite(fallbackDelay) || fallbackDelay < 0)
      throw new Error('Hono Pages: navigationFallback.delay must be a non-negative number.');
    fallbackPath = normalizePath(realpathSync(resolve(root, fallback.component)));
  }
  const pagesDir = resolvePagesDir(root);
  const staticData = resolveStaticPageDataBuildOptions(root);
  let refreshScan: (() => Promise<PageScanResult | null>) | undefined;
  let markdown: HonoMarkdownApi | undefined;
  // Read once the configuration resolves; the client sends it with multipart actions.
  let protocolVersion: string | undefined;

  function validate(scan: PageScanResult) {
    for (const layout of [...scan.layouts, ...scan.namedLayouts]) {
      assertComponentFile(layout.filePath, 'layout');
    }
    for (const page of scan.pages) {
      assertComponentFile(page.componentPath, 'page', Boolean(markdown));
      if (
        staticData.enabled &&
        page.methods.some((method) => method === 'action' || method === 'actions')
      ) {
        throw new Error(
          `Hono Pages: actions require a server and cannot be used with static output: ${page.componentPath}.`,
        );
      }
    }
  }

  function browserScan(scan: PageScanResult) {
    return {
      ...scan,
      pages: scan.pages.filter((page) => !page.island),
      layouts: scan.layouts.filter((layout) => !layout.island),
      namedLayouts: scan.namedLayouts.filter((layout) => !layout.island),
    };
  }

  let legacyClient = false;
  const fallbackImport = fallbackPath
    ? `import __HonoNavigationFallback from ${JSON.stringify(fallbackPath)};`
    : '';
  const fallbackConfig = fallbackPath
    ? `navigationFallback: { component: __HonoNavigationFallback, delay: ${fallbackDelay} },`
    : '';
  const lifecycleOptions: Parameters<typeof createPagesPlugin>[1] & {
    generateClient(scan: PageScanResult, staticPageData: StaticPageDataBuildOptions): string;
  } = {
    prefetchContext: options.prefetch?.context,
    client: {
      runtime: clientRuntimePath,
      start: 'startHonoPages',
      options,
      imports: fallbackImport,
      get config() {
        return `${fallbackConfig}${protocolVersion ? `"pagesProtocolVersion":${JSON.stringify(protocolVersion)},` : ''}`;
      },
    },
    name: 'void-hono:pages',
    root,
    deployRecovery: options.deployRecovery,
    config({ scan }) {
      refreshScan = scan;
      // Void adds the build id that tabs send after a deployment to a returned config.
      return {};
    },
    generateRenderer(scan, isDev) {
      validate(scan);
      const rendererScan = isDev
        ? { ...scan, pages: scan.pages.filter((page) => page.renderMode !== 'client') }
        : scan;
      const manifest = generateComponentManifest(rendererScan, pagesDir);
      const scripts = [...(markdown?.getClientScripts().keys() ?? [])];
      // Development keeps components in the renderer's module generation; production
      // retains lazy imports. The optional Markdown package is imported only when enabled.
      return `
import { createHonoPageRenderer${isDev ? ', snapshotComponents' : ''} } from ${JSON.stringify(ssrPagePath)};
${markdown ? `import { MarkdownContext as __honoMarkdownContext } from ${JSON.stringify(markdownRuntimePath)};` : ''}
${manifest}
${isDev ? 'await snapshotComponents(components);' : ''}
export const renderPage = createHonoPageRenderer({ components, layoutTree, routeMeta }, { staticData: ${staticData.enabled}, ${markdown ? 'markdown: __honoMarkdownContext, ' : ''}markdownScripts: new Set(${JSON.stringify(scripts)}) });
`;
    },
    // Earlier Void releases delegate the entire client entry to the adapter.
    generateClient(scan, staticPageData) {
      legacyClient = true;
      validate(scan);
      if (!scan.pages.some((page) => !page.island)) return 'export {};';
      const manifest = generateComponentManifest(browserScan(scan), pagesDir);
      return `
import { startHonoPages } from ${JSON.stringify(clientRuntimePath)};
${fallbackImport}
${manifest}
await startHonoPages({ components, layoutTree, routeMeta, matchRoute, staticPageData: ${staticPageData.enabled}, staticPageDataFastPath: ${staticPageData.fastPath} }, { ...${JSON.stringify({ ...navigationOptions, ...(protocolVersion ? { pagesProtocolVersion: protocolVersion } : {}) })}, ${fallbackConfig} });
`;
    },
  };
  const lifecycle = createPagesPlugin(pagesDir, lifecycleOptions);
  const islands = honoIslands();
  const outputHook = handler(lifecycle.outputOptions);
  const loadHook = handler(lifecycle.load);
  const configHook = handler(lifecycle.config);
  const resolvedHook = handler(lifecycle.configResolved);
  const resolveHook = handler(lifecycle.resolveId);

  return [
    islands,
    honoJsxTransform(),
    {
      ...lifecycle,
      enforce: 'pre',
      outputOptions(output) {
        // Void's first-load grouping wraps even empty entries in executable JS.
        // Static documents have no client graph to split.
        if (this.environment?.config.consumer === 'client' && islands.api.isStaticOnly()) return;
        return outputHook?.call(this, output);
      },
      async load(id, options) {
        if (id !== '\0' + clientId && id !== '\0' + rendererId) return;
        const entry = await loadHook?.call(this, id, options);
        if (id !== '\0' + clientId || legacyClient || typeof entry !== 'string' || !entry)
          return entry;
        // Keep Void's generated bootstrap and routing rules, but never ship server-only
        // islands in the SPA. Match only the manifest produced by the public generator.
        const scan = islands.api.pageScan() ?? (await scanPages(root, { pagesDir }));
        validate(scan);
        const browser = browserScan(scan);
        if (!browser.pages.length) return 'export {};';
        if (
          browser.pages.length === scan.pages.length &&
          browser.layouts.length === scan.layouts.length &&
          browser.namedLayouts.length === scan.namedLayouts.length
        )
          return entry;
        const full = generateComponentManifest(scan, pagesDir);
        if (!entry.includes(full))
          throw new Error('Hono Pages: cannot isolate island routes from the client manifest.');
        return entry.replace(full, () => generateComponentManifest(browser, pagesDir));
      },
      async config(config, env) {
        const pages: UserConfig | null | void = await configHook?.call(this, config, env);
        return mergeConfig(
          {
            resolve: { dedupe: ['hono'] },
            build: { manifest: true, rollupOptions: { input: { 'pages-client': clientId } } },
          },
          pages ?? {},
        );
      },
      configResolved: {
        order: 'pre',
        async handler(config) {
          warnUnsupportedVersions(config.logger, this.meta.viteVersion);
          markdown = markdownApi(config.plugins);
          resolvedHook?.call(this, config);
          protocolVersion = await pagesProtocolVersion();
        },
      },
      configEnvironment(environment) {
        const modules = Object.keys(publicRuntimeModules);
        const packages = [...new Set(modules.map((id) => id.split('/')[0]))];
        return {
          optimizeDeps: {
            exclude: ['hono', ...modules],
            // Both generated entries use this runtime. A late optimizer reload
            // can overtake an island graph update and interrupt the remount.
            ...(environment === 'client'
              ? { include: ['void/pages-client', 'void/pages-prefetch'] }
              : {}),
          },
          resolve: { noExternal: ['hono', ...packages] },
        };
      },
      async hotUpdate({ file, type, modules, timestamp }) {
        if (!normalizePath(file).startsWith(normalizePath(pagesDir) + '/')) return;
        // Void watches additions/removals and Markdown. Source edits can also
        // change loader or layout exports, so refresh discovery for those edits.
        await refreshScan?.();
        if (type !== 'update') return [];
        const invalidated = new Set<(typeof modules)[number]>();
        for (const module of modules)
          this.environment.moduleGraph.invalidateModule(module, invalidated, timestamp, true);
        for (const id of [rendererId, clientId]) {
          const module = this.environment.moduleGraph.getModuleById(`\0${id}`);
          if (module)
            this.environment.moduleGraph.invalidateModule(module, invalidated, timestamp, true);
        }
        if (this.environment.config.consumer === 'client') {
          // The islands plugin runs first and has already decided whether the island
          // component's own HMR handler applies this edit.
          if (islands.api.hotSwapsIsland(file, timestamp)) return;
          this.environment.hot.send({ type: 'full-reload' });
          return [];
        }
        // Vite must finish server invalidation before the worker reruns a request.
      },
      resolveId(id, importer, options) {
        if ([pagesRuntimePath, clientRuntimePath, markdownRuntimePath, ssrPagePath].includes(id))
          return { id: realpathSync(id), external: false };
        const runtime = publicRuntimeModules[id];
        if (runtime)
          return {
            id: realpathSync(
              this.environment.config.consumer === 'client' ? runtime.client : runtime.server,
            ),
            external: false,
          };
        if (id === rendererId || id === clientId)
          return resolveHook?.call(this, id, importer, options);
      },
    },
  ];
}

function handler<T>(hook: T | { handler: T } | undefined): T | undefined {
  return hook && typeof hook === 'object' && 'handler' in hook ? hook.handler : hook;
}
