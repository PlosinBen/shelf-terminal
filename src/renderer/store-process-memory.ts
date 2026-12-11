import { useSyncExternalStore } from 'react';
import type { ProcessMemorySummary } from '@shared/process-memory';
import { createExternalValueStore } from './external-value-store';

const memory = createExternalValueStore<ProcessMemorySummary | null>(null);

export const getProcessMemorySummary = memory.getSnapshot;
export const setProcessMemorySummary = memory.set;

export function useProcessMemorySummary() {
  return useSyncExternalStore(memory.subscribe, memory.getSnapshot, memory.getSnapshot);
}
