import { join } from 'node:path';
import vitePlusFixture from '../fixtures/consumer-void-1-vp/package.json' with { type: 'json' };

export const consumerStacks = {
  baseline: {
    fixture: 'consumer-void-1-vite',
    void: '1.12.2',
    vite: '8.3.5',
    hostVite: '8.3.5',
    launcher: 'vite',
  },
  'void-1-vp': {
    fixture: 'consumer-void-1-vp',
    void: '1.12.2',
    vite: vitePlusFixture.devDependencies.vite,
    vitePackageVersion: vitePlusFixture.devDependencies['vite-plus'],
    hostVite: '8.3.7',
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
