import assert from 'node:assert/strict';
import { pagesHeaders } from './page-data.mjs';

/**
 * Void 1.12.1 and later reload the destination when a tab from an older deployment
 * navigates. The adapter must keep the build id that Void defines for production builds.
 */
export async function checkDeployRecovery({ origin, page }) {
  const current = await fetch(origin + '/other', {
    headers: { ...pagesHeaders, Accept: 'application/json' },
  });
  const build = current.headers.get('X-VoidPages-Build');
  assert.ok(build, 'a production Pages response names its build');
  await current.body?.cancel();

  const stale = await fetch(origin + '/other', {
    headers: { ...pagesHeaders, 'X-VoidPages-Build': 'stale-build', Accept: 'application/json' },
  });
  assert.equal(stale.headers.get('X-VoidPages'), null);
  assert.equal(stale.headers.get('X-VoidPages-Build'), build);
  assert.match(stale.headers.get('Content-Type') ?? '', /^text\/plain/);
  await stale.body?.cancel();

  // A client from another build gets the reload answer and loads the destination as a document.
  await page.goto(origin);
  await page.locator('#app[data-hono-pages="mounted"]').waitFor();
  const sent = [];
  const rewrite = async (route) => {
    const headers = route.request().headers();
    if (headers['x-voidpages'] !== 'true') return route.continue();
    sent.push(headers['x-voidpages-build']);
    await route.continue({ headers: { ...headers, 'x-voidpages-build': 'stale-build' } });
  };
  await page.route('**/other', rewrite);
  try {
    await page.evaluate(() => {
      window.deployRecoveryDocument = true;
    });
    await page.locator('#other').click();
    await page.waitForURL('**/other');
    await page.locator('#other-heading').waitFor();
    await page.waitForFunction(() => window.deployRecoveryDocument === undefined);
  } finally {
    await page.unroute('**/other', rewrite);
  }
  assert.deepEqual(sent, [build], 'the client sends the build it was bundled into');
  await page.goto(origin);
  await page.locator('#app[data-hono-pages="mounted"]').waitFor();
}
