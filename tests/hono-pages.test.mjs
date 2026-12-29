import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { voidHonoJsx } from '../packages/void-plugin-hono-jsx/src/plugins/pages/plugin.ts';

// Capture the public start configuration without running a browser or loading page modules.
async function clientConfig(source) {
  const { parseCacheFor } = await import('void/pages-prefetch');
  const run = new Function(
    'startHonoPages',
    'parseCacheFor',
    '__voidRegisterPageMatcher',
    'return (async () => {' +
      source
        .replace(/^import .*;$/gm, '')
        .replaceAll('import.meta.env.DEV', 'false')
        .replace('export { router };', '') +
      '})();',
  );
  let config;
  await run(
    (manifest, options) => {
      config = { ...manifest, ...options };
      return { router: {} };
    },
    parseCacheFor,
    () => {},
  );
  return config;
}

const viteContext = { meta: { viteVersion: '8.3.5' } };
const viteConfig = { logger: { warn() {} } };

async function withPages(files, check, options) {
  const previous = process.cwd();
  const root = await mkdtemp(join(tmpdir(), 'hono-pages-contract-'));
  try {
    await mkdir(join(root, 'pages'));
    for (const [name, source] of Object.entries(files)) {
      await mkdir(join(root, 'pages', name, '..'), { recursive: true });
      await writeFile(join(root, 'pages', name), source);
    }
    process.chdir(root);
    const plugin = voidHonoJsx(options).find((plugin) => plugin.name === 'void-hono:pages');
    if (typeof plugin.load !== 'function') plugin.load = plugin.load.handler;
    plugin.meta = { viteVersion: '8.3.5' };
    plugin.config({}, { command: 'build' });
    plugin.environment = { mode: 'build' };
    await check(plugin, voidHonoJsx());
  } finally {
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
}

const page = 'export default function Page() { return <p>Example</p>; }';

for (const consumer of ['server', 'client']) {
  test(`${consumer} page edits keep Vite server dispatch and browser document resets separate`, async () => {
    await withPages({ 'index.tsx': page }, async (plugin) => {
      await plugin.buildStart();
      const file = join(process.cwd(), 'pages/index.tsx');
      const changed = { id: file };
      const renderer = { id: plugin.resolveId('virtual:void-pages-renderer') };
      const client = { id: plugin.resolveId('virtual:void-pages-client') };
      const invalidated = [];
      const sent = [];
      plugin.environment = {
        mode: 'dev',
        config: { consumer },
        moduleGraph: {
          getModuleById: (id) => [renderer, client].find((module) => module.id === id),
          invalidateModule: (module) => invalidated.push(module),
        },
        hot: { send: (message) => sent.push(message) },
      };
      const result = await plugin.hotUpdate({
        file,
        type: 'update',
        modules: [changed],
        timestamp: 123,
      });
      assert.deepEqual(invalidated, [changed, renderer, client]);
      if (consumer === 'server') {
        assert.equal(result, undefined, 'Vite must dispatch the normal server update');
        assert.deepEqual(sent, [], 'No premature Worker cache reset');
      } else {
        assert.deepEqual(result, []);
        assert.deepEqual(sent, [{ type: 'full-reload' }]);
      }
    });
  });
}

test('development SSR captures page/layout modules with providers and excludes browser-only components', async () => {
  await withPages(
    {
      'index.tsx': page,
      'layout.tsx':
        'export default function Layout({ children }) { return <main>{children}</main>; }',
      'browser.tsx':
        'const browser = window.location; export default function Page() { return <p>{browser.pathname}</p>; }',
      'browser.server.ts': 'export const ssr = false;',
    },
    async (plugin) => {
      await plugin.buildStart();
      const id = plugin.resolveId('virtual:void-pages-renderer');
      plugin.config({}, { command: 'serve' });
      const development = await plugin.load(id);
      assert.match(development, /import\(.*index\.tsx/);
      assert.match(development, /import\(.*layout\.tsx/);
      assert.doesNotMatch(development, /browser\.tsx/);
      assert.match(
        development,
        /\nawait snapshotComponents\(components\);\nexport const renderPage/,
      );
      plugin.config({}, { command: 'build' });
      const production = await plugin.load(id);
      assert.match(production, /\(\) => import\(/);
      assert.doesNotMatch(production, /snapshotComponents/);
    },
  );
});

test('Void discovers a loader-backed page and the adapter generates both entries', async () => {
  await withPages(
    {
      'index.tsx': page,
      'index.server.ts': 'export const loader = () => ({ initialCount: 7 });',
    },
    async (plugin) => {
      await plugin.buildStart();
      const rendererId = plugin.resolveId('virtual:void-pages-renderer');
      const clientId = plugin.resolveId('virtual:void-pages-client');
      const renderer = await plugin.load(rendererId);
      const client = await plugin.load(clientId);
      assert.match(renderer, /index\.tsx/);
      assert.match(renderer, /createHonoPageRenderer/);
      assert.doesNotMatch(renderer, /MarkdownContext|hono-markdown|markdown\/context/);
      assert.match(client, /startHonoPages/);
      assert.doesNotMatch(client, /index\.server/);
    },
  );
});

for (const [name, files, error] of [
  [
    'mixed island layouts and full Pages',
    { 'index.tsx': page, 'layout.island.tsx': page },
    /under an island layout/,
  ],
]) {
  test(`rejects unsupported ${name} after scanning real page files`, async () => {
    await withPages(files, async (plugin) => {
      await assert.rejects(() => plugin.buildStart(), error);
    });
  });
}

test('Void route conventions and a client-only page are accepted without a second router', async () => {
  await withPages(
    {
      'about.tsx': page,
      'users/[id].tsx': page,
      'docs/[...slug].tsx': page,
      '(marketing)/contact.tsx': page,
      'browser.tsx': 'const browserOnly = window.navigator.userAgent; ' + page,
      'browser.server.ts':
        'export const ssr = false; export const loader = () => ({ initialCount: 11 });',
    },
    async (plugin) => {
      await plugin.buildStart();
      const client = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
      assert.match(client, /users\/\[id\]\.tsx/);
      assert.match(client, /docs\/\[\.\.\.slug\]\.tsx/);
      assert.match(client, /browser\.tsx/);
      assert.doesNotMatch(client, /browser\.server/);
    },
  );
});

test('Void resolves default, named, exclusive and disabled layout chains', async () => {
  await withPages(
    {
      'layout.tsx': page,
      'nested/layout.tsx': page,
      '_layouts/shell.tsx': page,
      'nested/one.tsx': page,
      'nested/named.tsx': 'export const layout = "shell"; ' + page,
      'nested/exclusive.tsx': 'export const layout = "!shell"; ' + page,
      'nested/bare.tsx': 'export const layout = false; ' + page,
    },
    async (plugin) => {
      await plugin.buildStart();
      const client = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
      const { layoutTree: manifest } = await clientConfig(client);
      assert.deepEqual(manifest['nested/one'], ['layout', 'nested/layout']);
      assert.deepEqual(manifest['nested/named'], ['layout', '_layouts/shell']);
      assert.deepEqual(manifest['nested/exclusive'], ['_layouts/shell']);
      assert.equal(manifest['nested/bare'], undefined);
    },
  );
});

test('loader, action and named-action modules remain server-only in the component manifest', async () => {
  await withPages(
    {
      'edit.tsx': page,
      'edit.server.ts':
        'export const loader = () => ({ name: "Original" }); export const action = () => ({});',
      'named.tsx': page,
      'named.server.ts': 'export const actions = { save: () => ({}) };',
    },
    async (plugin) => {
      await plugin.buildStart();
      const client = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
      assert.match(client, /edit\.tsx/);
      assert.match(client, /named\.tsx/);
      assert.doesNotMatch(client, /edit\.server|named\.server/);
    },
  );
});

const filesForPolicy = (policy) =>
  `import Counter from '../Counter' with { island: '${policy}' }; export default Counter;`;

for (const policy of ['idle', 'visible', 'media:(max-width: 600px)']) {
  test(`accepts supported island policy ${policy} during page discovery`, async () => {
    await withPages(
      {
        'index.island.tsx': `import Counter from '../Counter' with { island: '${policy}' }; export default Counter;`,
        '../Counter.tsx': page,
      },
      async (_plugin, plugins) => {
        const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
        await islands.buildStart();
        const source = filesForPolicy(policy);
        const transformed = islands.transform(
          source,
          join(process.cwd(), 'pages/index.island.tsx'),
        );
        assert.ok(transformed.code.includes(JSON.stringify(policy)));
      },
    );
  });
}

test('island components reject form helpers with an explicit diagnostic', async () => {
  const component = "import { useForm } from 'void-plugin-hono-jsx'; " + page;
  await withPages(
    {
      'index.island.tsx':
        "import Counter from '../Counter' with { island: 'load' }; export default Counter;",
      '../Counter.tsx': component,
    },
    async (_plugin, plugins) => {
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await islands.buildStart();
      assert.throws(
        () => islands.transform(component, join(process.cwd(), 'Counter.tsx')),
        /useForm.*full Pages/,
      );
    },
  );
});

test('malformed island imports fail instead of silently rendering static components', async () => {
  await withPages(
    {
      'index.island.tsx': "import { Counter } from '../Counter' with { island: 'load' }; " + page,
      '../Counter.tsx': page,
    },
    async (_plugin, plugins) => {
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await assert.rejects(
        () => islands.buildStart(),
        /one default import with exactly one island/,
      );
    },
  );
});

test('explicit prerender pages and declared dynamic paths remain in the Void manifest', async () => {
  await withPages(
    {
      'index.tsx': page,
      'index.server.ts': 'export const prerender = true;',
      'users/[id].tsx': page,
      'users/[id].server.ts':
        'export const prerender = true; export const getPrerenderPaths = () => [{ id: "alice" }];',
    },
    async (plugin) => {
      await plugin.buildStart();
      const renderer = await plugin.load(plugin.resolveId('virtual:void-pages-renderer'));
      assert.match(renderer, /users\/\[id\]\.tsx/);
    },
  );
});

for (const policy of ['unknown', 'media:', 'media:(min-width: 600px', 'media:bad;query']) {
  test('rejects invalid island policy ' + policy, async () => {
    await withPages(
      { 'index.island.tsx': filesForPolicy(policy), '../Counter.tsx': page },
      async (_plugin, plugins) => {
        await assert.rejects(
          () => plugins.find((plugin) => plugin.name === 'void-hono:islands').buildStart(),
          /unsupported|invalid/,
        );
      },
    );
  });
}

test('island layouts and nested static component imports register one shared interactive module', async () => {
  await withPages(
    {
      'layout.island.tsx': "import Wrapper from '../Wrapper'; export default Wrapper;",
      'index.island.tsx': page,
      '../Wrapper.tsx':
        "import Counter from './Counter' with { island: 'visible' }; export default Counter;",
      '../Counter.tsx': page,
      '_layouts/named.island.tsx': page,
    },
    async (plugin, plugins) => {
      await plugin.buildStart();
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await islands.buildStart();
      const renderer = islands.load(islands.resolveId('virtual:void-islands-renderer'));
      assert.match(renderer, /new Set\(\["index"\]\)/);
      const islandClient = islands.load(islands.resolveId('virtual:void-islands-client'));
      assert.match(islandClient, /Counter\.tsx/);
      assert.match(islandClient, /createHonoIslandMounter\(\)/);
      assert.doesNotMatch(islandClient, /MarkdownContext|markdown\/context/);
      const transformed = islands.transform(
        "import Counter from './Counter' with { island: 'visible' }; export default Counter;",
        join(process.cwd(), 'Wrapper.tsx'),
      );
      assert.match(transformed.code, /data-hydrate/);
    },
  );
});

test('static import cycles propagate island requirements without duplicate registration', async () => {
  await withPages(
    {
      'index.island.tsx': "import A from '../A'; export default A;",
      '../A.tsx': "import B from './B'; export default B;",
      '../B.tsx':
        "import A from './A'; import Counter from './Counter' with { island: 'load' }; void A; export default Counter;",
      '../Counter.tsx': page,
    },
    async (_plugin, plugins) => {
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await islands.buildStart();
      assert.match(
        islands.load(islands.resolveId('virtual:void-islands-renderer')),
        /new Set\(\["index"\]\)/,
      );
      assert.equal(
        [
          ...islands
            .load(islands.resolveId('virtual:void-islands-client'))
            .matchAll(/Counter\.tsx/g),
        ].length,
        2,
      );
    },
  );
});

test('an interactive component cannot introduce another independently scheduled island', async () => {
  await withPages(
    {
      'index.island.tsx':
        "import Parent from '../Parent' with { island: 'load' }; export default Parent;",
      '../Parent.tsx':
        "import Counter from './Counter' with { island: 'visible' }; export default Counter;",
      '../Counter.tsx': page,
    },
    async (_plugin, plugins) => {
      await assert.rejects(
        () => plugins.find((plugin) => plugin.name === 'void-hono:islands').buildStart(),
        /inside an interactive component/,
      );
    },
  );
});

test('relative re-exports in static barrels retain the island client requirement', async () => {
  await withPages(
    {
      'index.island.tsx': "import { Wrapper } from '../barrel'; export default Wrapper;",
      '../barrel.ts': "export { default as Wrapper } from './Wrapper';",
      '../Wrapper.tsx':
        "import Counter from './Counter' with { island: 'load' }; export default Counter;",
      '../Counter.tsx': page,
    },
    async (_plugin, plugins) => {
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await islands.buildStart();
      assert.match(
        islands.load(islands.resolveId('virtual:void-islands-renderer')),
        /new Set\(\["index"\]\)/,
      );
      assert.match(islands.load(islands.resolveId('virtual:void-islands-client')), /Counter\.tsx/);
    },
  );
});

test('island components accept named provider-free form imports', async () => {
  const component = "import { useIslandForm, Form } from 'void-plugin-hono-jsx'; " + page;
  await withPages(
    {
      'index.island.tsx':
        "import Counter from '../Counter' with { island: 'load' }; export default Counter;",
      '../Counter.tsx': component,
    },
    async (_plugin, plugins) => {
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await islands.buildStart();
      assert.doesNotThrow(() => islands.transform(component, join(process.cwd(), 'Counter.tsx')));
    },
  );
});

test('navigation options retain defaults and serialize shared parsed cache durations', async () => {
  await withPages({ 'index.tsx': page }, async (plugin) => {
    const entry = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
    const config = await clientConfig(entry);
    assert.equal(config.viewTransitions, false);
    assert.equal(config.prefetchHoverDelay, 75);
    assert.deepEqual(config.prefetchDefaultCacheFor, { stale: 30000, expires: 30000 });
  });
  await withPages(
    { 'index.tsx': page },
    async (plugin) => {
      const entry = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
      const config = await clientConfig(entry);
      assert.equal(config.viewTransitions, true);
      assert.equal(config.prefetchHoverDelay, 20);
      assert.deepEqual(config.prefetchDefaultCacheFor, { stale: 5000, expires: 10000 });
    },
    { viewTransitions: true, prefetch: { hoverDelay: 20, cacheFor: ['5s', '10s'] } },
  );
});
for (const options of [
  { prefetch: { hoverDelay: -1 } },
  { prefetch: { hoverDelay: Infinity } },
  { prefetch: { cacheFor: -1 } },
  { prefetch: { cacheFor: ['10s', '5s'] } },
  { prefetch: { cacheFor: 'bad' } },
]) {
  test('invalid navigation options fail before starting Vite: ' + JSON.stringify(options), () =>
    assert.throws(() => voidHonoJsx(options), /Hono Pages:|prefetch:/),
  );
}

test('Markdown routes fail discovery with the upstream gate and exact file', async () => {
  await withPages({ 'guide.md': '# Guide' }, async (plugin) => {
    await assert.rejects(
      () => plugin.load(plugin.resolveId('virtual:void-pages-renderer')),
      /Markdown requires @ts-76\/hono-markdown and voidHonoMarkdown.*guide\.md/,
    );
  });
});

test('optional Markdown configuration reports the Hono boundary before the closed framework dispatch', async () => {
  const plugin = voidHonoJsx().find((plugin) => plugin.name === 'void-hono:pages');
  assert.equal(plugin.configResolved.order, 'pre');
  await assert.rejects(
    () =>
      plugin.configResolved.handler.call(viteContext, {
        ...viteConfig,
        plugins: [{ name: 'void-md' }],
      }),
    /use voidHonoMarkdown.*official compiler/,
  );
  await assert.doesNotReject(() =>
    plugin.configResolved.handler.call(viteContext, {
      ...viteConfig,
      plugins: [{ name: 'void-core' }],
    }),
  );
});

test('Markdown island discovery fails at the same gate before parsing Markdown as JavaScript', async () => {
  await withPages({ 'guide.island.md': '# Guide' }, async (_plugin, plugins) => {
    await assert.rejects(
      () => plugins.find((plugin) => plugin.name === 'void-hono:islands').buildStart(),
      /Markdown requires @ts-76\/hono-markdown and voidHonoMarkdown.*guide\.island\.md/,
    );
  });
});

test('directory index imports and re-exports retain static graph and island identities', async () => {
  await withPages(
    {
      'index.island.tsx': "import { Wrapper } from '../parts'; export default Wrapper;",
      '../parts/index.ts': "export { default as Wrapper } from '../nested';",
      '../nested/index.tsx':
        "import Counter from '../counter' with { island: 'load' }; export default Counter;",
      '../counter/index.tsx': page,
    },
    async (_plugin, plugins, directory) => {
      const islands = plugins.find((plugin) => plugin.name === 'void-hono:islands');
      await islands.buildStart();
      assert.match(
        islands.load(islands.resolveId('virtual:void-islands-renderer')),
        /new Set\(\["index"\]\)/,
      );
      assert.match(
        islands.load(islands.resolveId('virtual:void-islands-client')),
        /counter\/index\.tsx/,
      );
    },
  );
});

test('directory imports do not bypass the interactive component boundary', async () => {
  await withPages(
    {
      'index.island.tsx':
        "import Counter from '../counter' with { island: 'load' }; export default Counter;",
      '../counter/index.tsx': "import Part from '../parts'; export default Part;",
      '../parts/index.tsx':
        "import Nested from '../Nested' with { island: 'load' }; export default Nested;",
      '../Nested.tsx': page,
    },
    async (_plugin, plugins) => {
      await assert.rejects(
        () => plugins.find((plugin) => plugin.name === 'void-hono:islands').buildStart(),
        /inside an interactive component/,
      );
    },
  );
});

test('navigation fallback registers a component module only in the client entry', async () => {
  await withPages(
    { 'index.tsx': page, '../Fallback.tsx': page },
    async (plugin) => {
      await plugin.buildStart();
      const client = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
      const server = await plugin.load(plugin.resolveId('virtual:void-pages-renderer'));
      assert.match(client, /import __HonoNavigationFallback from .*Fallback\.tsx/);
      assert.match(client, /component: __HonoNavigationFallback, delay: 150/);
      assert.doesNotMatch(server, /__HonoNavigationFallback|Fallback\.tsx/);
    },
    { navigationFallback: { component: './Fallback.tsx' } },
  );
});
for (const navigationFallback of [
  { component: () => null },
  { component: 'fallback.ts' },
  { component: 'fallback.tsx', delay: -1 },
  { component: 'fallback.tsx', delay: Infinity },
]) {
  test(
    'invalid navigation fallback fails before starting Vite: ' + JSON.stringify(navigationFallback),
    () => {
      assert.throws(() => voidHonoJsx({ navigationFallback }), /Hono Pages:/);
    },
  );
}

test('the client entry sends multipart actions with the installed Void Pages protocol version', async () => {
  const { PAGES_PROTOCOL_VERSION } = await import('@void/edge');
  await withPages({ 'index.tsx': page }, async (plugin) => {
    await plugin.configResolved.handler.call(viteContext, { ...viteConfig, plugins: [] });
    await plugin.buildStart();
    const client = await plugin.load(plugin.resolveId('virtual:void-pages-client'));
    assert.match(client, new RegExp(`"pagesProtocolVersion":"${PAGES_PROTOCOL_VERSION}"`));
  });
});
