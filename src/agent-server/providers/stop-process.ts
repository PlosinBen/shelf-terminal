import type { ChildProcess } from 'node:child_process';

export interface StoppableProcess extends Pick<ChildProcess, 'exitCode' | 'signalCode' | 'kill'> {
  on(event: 'exit', listener: () => void): unknown;
  removeListener(event: 'exit', listener: () => void): unknown;
}

// Claude's SDK allows a graceful shutdown before escalating to a forced exit.
const STOP_EXIT_TIMEOUT_MS = 8_000;

/** Confirm termination before the provider can report a successful stop. */
export async function stopProcess(child: StoppableProcess, label: string): Promise<void> {
  await waitForProcessExit(child, label, () => {
    if (!child.kill()) throw new Error(`Could not terminate ${label}`);
  });
}

/** The SDK can own termination while the provider observes the process independently. */
export async function waitForProcessExit(child: StoppableProcess, label: string, requestStop?: () => void): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener('exit', onExit);
    };
    const onExit = () => { cleanup(); resolve(); };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${label} to exit`));
    }, STOP_EXIT_TIMEOUT_MS);
    child.on('exit', onExit);
    try {
      requestStop?.();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
