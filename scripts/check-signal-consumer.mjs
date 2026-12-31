export async function checkSignalConsumer({ origin, page, assert }) {
  const response = await page.goto(origin + '/signals');
  assert.equal(response.status(), 200);
  const html = await response.text();
  assert.match(html, /<button type="submit">Save<\/button>/);
  assert.match(html, /id="status"[^>]*>Ready<\/output>/);
  await page.locator('#app[data-hono-pages="mounted"]').waitFor();
  const name = page.getByLabel('Name', { exact: true });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const status = (text) =>
    page.getByText(text, { exact: true }).and(page.locator('#status')).waitFor();
  const preview = (text) =>
    page.getByText(text, { exact: true }).and(page.locator('#preview')).waitFor();

  // Keep each request in flight until we have observed the pending UI.
  async function checkPending(path, trigger, message) {
    const { promise, resolve } = Promise.withResolvers();
    const hold = async (route) => {
      await promise;
      await route.continue();
    };
    await page.route(origin + path, hold, { times: 1 });
    try {
      await trigger.click();
      await status(message);
      assert.ok(await save.isDisabled());
    } finally {
      resolve();
    }
  }

  assert.ok(await save.isEnabled());
  await save.click();
  await status('Name is required.');
  await name.fill('Ada');
  await status('Ready');
  assert.equal(await page.locator('#preview').textContent(), '');
  await page.getByRole('button', { name: 'Toggle preview' }).click();
  await preview('Ada');
  await name.fill('Grace');
  await preview('Grace');
  await checkPending('/signals?save', save, 'Saving');
  await status('Saved');
  assert.ok(await save.isEnabled());
  await checkPending('/signals?view=review', page.getByRole('link', { name: 'Review' }), 'Loading');
  await page.getByRole('heading', { name: 'review' }).waitFor();
  await status('Saved');
  assert.ok(await save.isEnabled());
  await preview('Grace');
  assert.equal(await name.inputValue(), 'Grace');

  await page.getByRole('link', { name: 'Start over' }).click();
  await page.getByRole('heading', { name: 'edit' }).waitFor();
  await status('Ready');
  assert.equal(await name.inputValue(), '');
  await name.fill('Lin');
  assert.equal(await page.locator('#preview').textContent(), '');
  await page.getByRole('button', { name: 'Toggle preview' }).click();
  await preview('Lin');
  console.log('Hono Signals: SSR, validation, save, navigation, preserved and reset state passed.');
}
