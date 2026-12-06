import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  childHasExited,
  directChildLivenessLines,
  stopProcessGroup,
} from '../scripts/process-group.mjs';

function detached(script) {
  return spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore' });
}

async function untilExited(child) {
  if (childHasExited(child)) return;
  await new Promise((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
}

test('a signal leaves exitCode null, so a late exit listener never runs', async () => {
  const child = detached('process.kill(process.pid, "SIGTERM")');
  try {
    await untilExited(child);
    // This is the state 1538088 misread as "still running".
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, 'SIGTERM');
    assert.equal(childHasExited(child), true);
    let listened = false;
    child.once('exit', () => {
      listened = true;
    });
    await delay(30);
    assert.equal(listened, false);
    const started = Date.now();
    await stopProcessGroup(child, 50);
    assert.ok(Date.now() - started < 500);
  } finally {
    if (!childHasExited(child)) await stopProcessGroup(child, 50);
  }
});

test('stopProcessGroup ends a live group and a group that ignores SIGTERM', async () => {
  for (const script of [
    'setInterval(() => {}, 1000);',
    'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);',
  ]) {
    const child = detached(script);
    try {
      await delay(30);
      assert.equal(childHasExited(child), false);
      await stopProcessGroup(child, 50);
      assert.equal(childHasExited(child), true);
    } finally {
      if (!childHasExited(child)) await stopProcessGroup(child, 50);
    }
  }
});

test('the pre-1538088 shutdown is a direct liveness read', () => {
  const historical = `if (child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
  }`;
  assert.deepEqual(directChildLivenessLines(historical), [1]);
});

test('check scripts must not decide liveness from child.exitCode', async () => {
  const files = (await readdir('scripts', { recursive: true })).filter(
    (file) => file.endsWith('.mjs') && file !== 'process-group.mjs',
  );
  const offenders = [];
  for (const file of files) {
    const source = await readFile(`scripts/${file}`, 'utf8');
    for (const line of directChildLivenessLines(source))
      offenders.push(
        `scripts/${file}:${line} reads child.exitCode or child.signalCode. A signal leaves exitCode null, and an exit listener registered afterwards never runs (1538088). Use childHasExited() and stopProcessGroup() from scripts/process-group.mjs.`,
      );
  }
  assert.deepEqual(offenders, []);
});
