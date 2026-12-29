import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Vite's watcher suppresses repeat change events on the same path for 50 ms.
// Give the restore its own event even when the first update renders immediately.
async function restoreAfterEdit(file, source) {
  await delay(100);
  await writeFile(file, source);
}

export async function checkIslandGraph({ origin, page, assert, mode, consumer }) {
  await page.goto(origin + '/graph/nested', { waitUntil: 'commit' }).catch((error) => {
    if (!error.message.includes('ERR_ABORTED')) throw error;
  });
  for (const id of ['root', 'nested', 'page', 'other']) {
    await page.locator('[data-hono-island] #' + id + '-increment').click();
    assert.equal(await page.locator('#' + id + '-count').textContent(), '1');
  }
  assert.equal(await page.locator('[data-island]').count(), 4);
  assert.equal(await page.locator('#graph-root').count(), 1);
  assert.equal(await page.locator('#graph-nested').count(), 1);
  await page.goto(origin + '/graph/named');
  await page.locator('[data-hono-island] #named-increment').click();
  assert.equal(await page.locator('#named-count').textContent(), '1');
  assert.equal(await page.locator('#graph-root').count(), 0);
  await page.goto(origin + '/graph/static');
  assert.equal(await page.locator('script[src], link[rel="modulepreload"]').count(), 0);
  if (mode === 'development') {
    // Runs before the graph edits below, so no structural reload is still pending.
    await page.goto(origin + '/graph/nested', { waitUntil: 'commit' }).catch((error) => {
      if (!error.message.includes('ERR_ABORTED')) throw error;
    });
    await page.waitForFunction(
      () => document.querySelectorAll('[data-hono-island="mounted"]').length === 4,
    );
    // Editing the island component itself renders every mounted island again without
    // reloading the document. Island state resets because Hono JSX has no Fast Refresh.
    const counter = join(consumer, 'components/PolicyCounter.tsx');
    const originalCounter = await readFile(counter, 'utf8');
    const labels = (text) =>
      page.waitForFunction((text) => {
        const buttons = [...document.querySelectorAll('[data-hono-island] button')];
        return buttons.length === 4 && buttons.every((button) => button.textContent === text);
      }, text);
    await page.evaluate(() => {
      window.__honoIslandHmrMarker = true;
    });
    await page.locator('[data-hono-island] #page-increment').click();
    assert.equal(await page.locator('#page-count').textContent(), '1');
    try {
      await writeFile(counter, originalCounter.replace('Increment', 'Add one'));
      await labels('Add one');
      assert.equal(
        await page.evaluate(() => window.__honoIslandHmrMarker),
        true,
        'An island component edit must not reload the document',
      );
      assert.equal(await page.locator('#page-count').textContent(), '0');
    } finally {
      await restoreAfterEdit(counter, originalCounter);
    }
    await labels('Increment');
    assert.equal(await page.evaluate(() => window.__honoIslandHmrMarker), true);
    // Disconnect the HMR client before edits that require a fresh document.
    await page.goto('about:blank');
    const path = join(consumer, 'components/StaticIslandWrapper.tsx');
    const original = await readFile(path, 'utf8');
    // A structural edit can trigger a document reload before the server has
    // invalidated its old module. Navigate only once SSR has the new graph.
    async function waitForGraph(updated) {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const response = await fetch(origin + '/graph/nested');
        const html = await response.text();
        if (
          response.ok &&
          html.includes('id="graph-nested"') &&
          html.includes('data-graph-revision="updated"') === updated
        )
          return;
        await delay(50);
      }
      throw new Error(`SSR did not serve the ${updated ? 'updated' : 'restored'} island graph`);
    }
    // Use a separate document for each revision. Closing it also closes its
    // HMR socket, so delayed reloads cannot redirect the main page.
    async function checkRevision(updated) {
      await waitForGraph(updated);
      const revision = await page.context().browser().newPage();
      const errors = [];
      revision.on('pageerror', (error) => errors.push(error.message));
      revision.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      try {
        await revision.goto(origin + '/graph/nested');
        if (updated) {
          await revision.locator('[data-graph-revision="updated"]').first().waitFor();
          await revision.locator('[data-hono-island="mounted"] #page-increment').click();
          assert.equal(await revision.locator('#page-count').textContent(), '101');
        } else {
          await revision.waitForFunction(
            () =>
              document.querySelector('[data-hono-island="mounted"] #page-count')?.textContent ===
              '0',
          );
        }
        assert.deepEqual(errors, []);
      } finally {
        await revision.close();
      }
    }
    try {
      await writeFile(
        path,
        original
          .replace('./PolicyCounter', './AlternatePolicyCounter')
          .replace('<div>', '<div data-graph-revision="updated">'),
      );
      await checkRevision(true);
    } finally {
      await restoreAfterEdit(path, original);
    }
    await checkRevision(false);
  }
  await page.goto(origin);
  await page.locator('#app[data-hono-pages="mounted"]').waitFor();
  console.log(
    'Island graph: root/nested/named layouts, static wrapper, independent repeated props, zero-script chain, component edits and island HMR without a document reload passed.',
  );
}
