import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseAst } from 'vite';
import { childHasExited, stopProcessGroup } from '../scripts/process-group.mjs';

function detached(script, stdio = 'ignore') {
  return spawn(process.execPath, ['-e', script], { detached: process.platform !== 'win32', stdio });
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

test('stopProcessGroup ends a live group with SIGTERM', { timeout: 5000 }, async () => {
  const child = detached('setInterval(() => {}, 1000);');
  try {
    const exited = once(child, 'exit');
    await stopProcessGroup(child, 500);
    assert.deepEqual(await exited, [null, 'SIGTERM']);
  } finally {
    if (!childHasExited(child)) child.kill('SIGKILL');
  }
});

test(
  'stopProcessGroup escalates to SIGKILL after a child with a SIGTERM handler is ready',
  { skip: process.platform === 'win32', timeout: 5000 },
  async (context) => {
    const child = detached(
      `process.on('SIGTERM', () => {});
       setInterval(() => {}, 1000);
       process.send('ready');`,
      ['ignore', 'ignore', 'ignore', 'ipc'],
    );
    try {
      const [message] = await once(child, 'message', { signal: context.signal });
      assert.equal(message, 'ready');
      const exited = once(child, 'exit');
      await stopProcessGroup(child, 50);
      assert.deepEqual(await exited, [null, 'SIGKILL']);
    } finally {
      if (!childHasExited(child)) child.kill('SIGKILL');
    }
  },
);

const controlFlow = new Set(['IfStatement', 'WhileStatement', 'DoWhileStatement', 'ForStatement']);

function isExitStatusRead(node) {
  if (node.type === 'ChainExpression') node = node.expression;
  if (node.type !== 'MemberExpression') return false;
  const property = node.computed ? node.property.value : node.property.name;
  return property === 'exitCode' || property === 'signalCode';
}

function isNull(node) {
  return node.type === 'Literal' && node.value === null;
}

// Guard conditions such as `if (server.exitCode === null)` can misread a dead child.
// Keep ordinary reads available for diagnostics after a process has exited.
function directLivenessLines(source) {
  const hits = new Set();
  function checkCondition(node) {
    if (node.type === 'LogicalExpression') {
      checkCondition(node.left);
      checkCondition(node.right);
    } else if (node.type === 'UnaryExpression' && node.operator === '!') {
      checkCondition(node.argument);
    } else if (
      node.type === 'BinaryExpression' &&
      ['==', '===', '!=', '!=='].includes(node.operator) &&
      ((isExitStatusRead(node.left) && isNull(node.right)) ||
        (isNull(node.left) && isExitStatusRead(node.right)))
    ) {
      hits.add(source.slice(0, node.start).split('\n').length);
    }
  }

  function visit(node) {
    if (controlFlow.has(node.type) && node.test) checkCondition(node.test);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type) visit(child);
      } else if (value?.type) visit(value);
    }
  }

  visit(parseAst(source));
  return [...hits].sort((first, second) => first - second);
}

test('the pre-1538088 shutdown is a direct liveness read', () => {
  const historical = `try {
    if (child.exitCode !== null) throw new Error(logs);
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      if (child.exitCode === null) await exited;
    }
  }`;
  assert.deepEqual(directLivenessLines(historical), [2, 4, 6]);
});

test('liveness guards are detected regardless of the child variable name', () => {
  const source = `if (server.exitCode !== null) throw new Error(logs);
  while (server.pid && null === server?.['signalCode']) await delay(200);
  if (!(server.exitCode === null)) throw new Error(logs);`;
  assert.deepEqual(directLivenessLines(source), [1, 2, 3]);
});

test('comments, strings and diagnostic reads of exit status are allowed', () => {
  const source = `// if (child.exitCode === null) wait for exit
  /* if (child.signalCode !== null) report the signal */
  console.error('child.exitCode', child.exitCode, child.signalCode);
  console.error(child.exitCode === null ? child.signalCode : child.exitCode);
  if (childHasExited(child)) console.error(child.exitCode, child.signalCode);`;
  assert.deepEqual(directLivenessLines(source), []);
});

test('check scripts use the shared helper for liveness guards', async () => {
  const files = (await readdir('scripts', { recursive: true })).filter(
    (file) => file.endsWith('.mjs') && file !== 'process-group.mjs',
  );
  const offenders = [];
  for (const file of files) {
    const source = await readFile(`scripts/${file}`, 'utf8');
    for (const line of directLivenessLines(source))
      offenders.push(
        `scripts/${file}:${line} compares exitCode or signalCode with null in a guard. A signal leaves exitCode null, and an exit listener registered afterwards never runs (1538088). Use childHasExited() and stopProcessGroup() from scripts/process-group.mjs.`,
      );
  }
  assert.deepEqual(offenders, []);
});
