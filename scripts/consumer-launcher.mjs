import { join } from 'node:path';
import viteFixture from '../fixtures/consumer-void-1-vite/package.json' with { type: 'json' };
import vitePlusFixture from '../fixtures/consumer-void-1-vp/package.json' with { type: 'json' };

export const consumerStacks = {
  baseline: {
    fixture: 'consumer-void-1-vite',
    hono: viteFixture.dependencies.hono,
    void: viteFixture.devDependencies.void,
    vite: '8.4.6',
    hostVite: '8.4.6',
    launcher: 'vite',
  },
  'void-1-vp': {
    fixture: 'consumer-void-1-vp',
    hono: vitePlusFixture.dependencies.hono,
    void: vitePlusFixture.devDependencies.void,
    vite: vitePlusFixture.devDependencies.vite,
    vitePackageVersion: vitePlusFixture.devDependencies['vite-plus'],
    hostVite: '8.4.5',
    launcher: 'vp',
  },
};
export function consumerStack(env = process.env) {
  const name = env.RELEASE_CONSUMER_STACK || 'baseline';
  if (!Object.hasOwn(consumerStacks, name)) throw new Error(`Unknown consumer stack: ${name}`);
  return { name, ...consumerStacks[name] };
}
export function launcherArgs(consumer, command, extra = [], env = process.env) {
  const stack = consumerStack(env);
  const entry =
    stack.launcher === 'vp' ? 'node_modules/vite-plus/bin/vp' : 'node_modules/vite/bin/vite.js';
  const commands = stack.launcher === 'vp' ? [command] : command === 'dev' ? [] : [command];
  return [join(consumer, entry), ...commands, ...extra];
}
