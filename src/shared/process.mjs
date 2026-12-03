// Graceful child-process termination with bounded SIGKILL fallback (`src/shared/process.mjs`).

import { CHILD_KILL_GRACE_MS } from './constants.mjs';

function hasExited(child) {
  return (
    (child.exitCode !== undefined && child.exitCode !== null) ||
    (child.signalCode !== undefined && child.signalCode !== null)
  );
}

export function terminateChildProcess(child, { graceMs = CHILD_KILL_GRACE_MS } = {}) {
  if (!child || hasExited(child)) return;
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }

  if (graceMs <= 0 || typeof child.once !== 'function') return;
  let exited = false;
  const onExit = () => {
    exited = true;
    clearTimeout(timer);
  };
  child.once('exit', onExit);
  const timer = setTimeout(() => {
    child.off?.('exit', onExit);
    if (exited || hasExited(child)) return;
    try {
      child.kill('SIGKILL');
    } catch {
      // Child already exited.
    }
  }, graceMs);
  timer.unref?.();
}
