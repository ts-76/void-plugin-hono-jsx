import { setTimeout as delay } from 'node:timers/promises';

/**
 * A ChildProcess killed by a signal keeps `exitCode === null` and sets
 * `signalCode`. Callers that treat a null exit code as "still running"
 * wait for an `exit` event that already happened (1538088).
 */
export function childHasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function whenExited(child) {
  if (childHasExited(child)) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    // The process can exit between the check above and the listener.
    if (childHasExited(child)) resolve();
  });
}

function signalGroup(child, signal) {
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

/**
 * Stop a detached process-group leader. No-op when it has already exited,
 * including death by signal. Callers spawn with `detached: true` on POSIX
 * so `kill(-pid)` reaches the group.
 */
export async function stopProcessGroup(child, graceMs = 3000) {
  if (!child?.pid || childHasExited(child)) return;
  signalGroup(child, 'SIGTERM');
  await Promise.race([whenExited(child), delay(graceMs)]);
  if (childHasExited(child)) return;
  signalGroup(child, 'SIGKILL');
  await whenExited(child);
}

/** Lines that read ChildProcess liveness directly instead of childHasExited. */
export function directChildLivenessLines(source) {
  const hits = [];
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index++) {
    if (/\bchild\.(?:exitCode|signalCode)\b/.test(lines[index])) hits.push(index + 1);
  }
  return hits;
}
