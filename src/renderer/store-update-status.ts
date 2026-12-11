import { useSyncExternalStore } from 'react';
import type { UpdateStatus } from '@shared/types';
import { createExternalValueStore } from './external-value-store';

const idleStatus: UpdateStatus = { state: 'idle' };
const updater = createExternalValueStore<UpdateStatus>(idleStatus);

export const setUpdateStatus = updater.set;

export function useUpdateStatus() {
  return useSyncExternalStore(updater.subscribe, updater.getSnapshot);
}

export function resetUpdateStatusForTests() {
  updater.set(idleStatus);
}
