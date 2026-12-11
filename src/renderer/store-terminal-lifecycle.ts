import { PTY_INIT_PRESENTATION_PHASE, type PtyInitPresentationPhase } from '@shared/types';
import { useSyncExternalStore } from 'react';
import { createExternalValueStore } from './external-value-store';

export interface TerminalLifecycleSliceSnapshot {
  terminalInitPhases: Readonly<Record<string, PtyInitPresentationPhase>>;
}

const phases = createExternalValueStore<Readonly<Record<string, PtyInitPresentationPhase>>>({});

export function useTerminalInitPhase(tabId: string): PtyInitPresentationPhase {
  return useSyncExternalStore(
    phases.subscribe,
    () => phases.getSnapshot()[tabId] ?? PTY_INIT_PRESENTATION_PHASE.initializing,
  );
}

export function getTerminalLifecycleSliceSnapshot(): TerminalLifecycleSliceSnapshot {
  return { terminalInitPhases: phases.getSnapshot() };
}

export function initializeTerminalLifecycle(tabId: string): void {
  setTerminalInitPhase(tabId, PTY_INIT_PRESENTATION_PHASE.initializing);
}

export function setTerminalInitPhase(tabId: string, phase: PtyInitPresentationPhase): void {
  const current = phases.getSnapshot();
  if (current[tabId] === phase) return;
  phases.set({ ...current, [tabId]: phase });
}

export function clearTerminalLifecycle(tabId: string): void {
  const current = phases.getSnapshot();
  if (!(tabId in current)) return;
  const next = { ...current };
  delete next[tabId];
  phases.set(next);
}

export function resetTerminalLifecycleStoreForTests(): void {
  phases.set({});
}
