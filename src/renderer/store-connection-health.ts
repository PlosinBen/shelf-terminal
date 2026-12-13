import { useSyncExternalStore } from 'react';
import type { ConnectionHealth } from '@shared/types';
import { createExternalValueStore } from './external-value-store';

const healthStore = createExternalValueStore<Readonly<Record<string, ConnectionHealth>>>({});
export const subscribeConnectionHealth = healthStore.subscribe;
export function getTabConnectionHealth(tabId: string) {
  return healthStore.getSnapshot()[tabId];
}

export function useConnectionHealth() {
  return useSyncExternalStore(healthStore.subscribe, healthStore.getSnapshot);
}

export function useTabConnectionHealth(tabId: string) {
  const getSnapshot = () => getTabConnectionHealth(tabId);
  return useSyncExternalStore(healthStore.subscribe, getSnapshot, getSnapshot);
}

export function isAgentConnectionDead(tabId: string): boolean {
  return healthStore.getSnapshot()[tabId]?.state === 'dead';
}

export function setConnectionHealth(tabId: string, health: ConnectionHealth) {
  const current = healthStore.getSnapshot();
  const previous = current[tabId];
  if (previous?.state === health.state && previous.rttMs === health.rttMs) return;
  healthStore.set({ ...current, [tabId]: health });
}

export function clearConnectionHealth(tabId: string) {
  const current = healthStore.getSnapshot();
  if (!(tabId in current)) return;
  const next = { ...current };
  delete next[tabId];
  healthStore.set(next);
}

export function resetConnectionHealthForTests() {
  healthStore.set({});
}
