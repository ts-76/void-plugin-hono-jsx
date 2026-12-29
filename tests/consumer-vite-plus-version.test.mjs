import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vitePlusFixture from '../fixtures/consumer-void-1-vp/package.json' with { type: 'json' };
import { consumerStack } from '../scripts/consumer-launcher.mjs';

function checkVitePlusVersion(devDependencies, readme, core = devDependencies['vite-plus']) {
  const version = devDependencies['vite-plus'];
  assert.equal(
    devDependencies.vite,
    `npm:@voidzero-dev/vite-plus-core@${core}`,
    'fixtures/consumer-void-1-vp/package.json: the Vite alias must use the core version required by vite-plus',
  );

  const documentedVersion = readme.match(
    /`consumer-void-1-vp`\s*\([^)]*?\bVite Plus\s+([^\s,)]+)/,
  )?.[1];
  assert.equal(
    documentedVersion,
    version,
    'fixtures/README.md: the consumer-void-1-vp Vite Plus version must match its package.json',
  );
}

test('the release consumer launcher, fixture and README agree on the Vite Plus version', () => {
  const { devDependencies } = vitePlusFixture;
  const readme = readFileSync(new URL('../fixtures/README.md', import.meta.url), 'utf8');
  const stack = consumerStack({ RELEASE_CONSUMER_STACK: 'void-1-vp' });
  const { packages } = JSON.parse(
    readFileSync(
      new URL('../fixtures/consumer-void-1-vp/package-lock.json', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(devDependencies.vite, packages['node_modules/vite-plus'].dependencies.vite);
  checkVitePlusVersion(devDependencies, readme, packages['node_modules/vite'].version);
  assert.equal(stack.vitePackageVersion, devDependencies['vite-plus']);
  assert.equal(stack.vite, devDependencies.vite);
});

const devDependencies = {
  'vite-plus': '1.6.0',
  vite: 'npm:@voidzero-dev/vite-plus-core@1.6.0',
  void: '1.12.2',
};
const readme = '`consumer-void-1-vp` (Void 1.12.2 with Vite Plus 1.6.0 and Vite host 8.3.7)';

test('the check rejects the stale README version from before PR #188', () => {
  const historicalDependencies = {
    'vite-plus': '1.4.0',
    vite: 'npm:@voidzero-dev/vite-plus-core@1.4.0',
  };
  assert.throws(
    () =>
      checkVitePlusVersion(
        historicalDependencies,
        '`consumer-void-1-vp` (Void 1.2.1 / aligned Vite Plus 1.3.0)',
      ),
    { actual: '1.3.0', expected: '1.4.0' },
  );
});

test('the check rejects a Vite alias left at its pre-PR #188 version', () => {
  assert.throws(
    () =>
      checkVitePlusVersion(
        { ...devDependencies, vite: 'npm:@voidzero-dev/vite-plus-core@1.4.0' },
        readme,
      ),
    { actual: 'npm:@voidzero-dev/vite-plus-core@1.4.0', expected: devDependencies.vite },
  );
});

test('the check ignores framework, Vite host and other fixture versions', () => {
  checkVitePlusVersion(
    { ...devDependencies, void: '1.99.0', typescript: '7.0.2' },
    '`consumer-latest-vp` (Vite Plus 1.3.0 and Vite host 8.3.4)\n' +
      '`consumer-void-1-vite` (plain Vite 8.3.5) and ' +
      readme.replace('8.3.7', '8.99.0'),
  );
});
