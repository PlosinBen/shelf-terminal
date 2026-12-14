import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AgentMsg } from '@shared/agent-history';
import { openAgentHistoryStore } from './agent-history-store';

let root: string;
let file: string;
let store: ReturnType<typeof openAgentHistoryStore>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'shelf-agent-history-'));
  file = join(root, 'agent-history.sqlite');
  store = openAgentHistoryStore(file);
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function reply(id: string, timestamp = 10, content = id): Extract<AgentMsg, { type: 'reply' }> {
  return { id, type: 'reply', timestamp, content };
}

it('upserts snapshots while preserving tie order, limits, and session isolation', () => {
  store.saveDelta('a', [reply('first'), reply('before', 1), reply('second')]);
  store.saveDelta('b', [reply('first')]);
  store.saveDelta('a', [reply('first', 10, 'updated'), { ...reply('partial'), streaming: true }]);
  expect(store.loadLatest('a', 2)).toEqual([reply('first', 10, 'updated'), reply('second')]);
  expect(store.loadLatest('a', 0)).toEqual([]);
  expect(store.loadLatest('b', 10)).toEqual([reply('first')]);
  store.saveDelta('a', [], ['first']);
  expect(store.loadLatest('a', 10)).toEqual([reply('before', 1), reply('second')]);
});

it('imports idempotently, preserves newer rows, and stores the marker across a WAL close', () => {
  const legacy = { sessionId: 'a', message: reply('shared', 1) };
  const additional = { sessionId: 'a', message: reply('imported', 2) };
  store.saveDelta('a', [reply('shared', 3, 'newer')]);
  store.importIdbBatch([legacy, additional]);
  store.importIdbBatch([legacy, additional]);
  store.markIdbMigrated();
  store.importIdbBatch([{ sessionId: 'a', message: reply('too late') }]);
  store.close();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
  } finally {
    db.close();
  }
  store = openAgentHistoryStore(file);
  expect(store.isIdbMigrated()).toBe(true);
  expect(store.loadLatest('a', 10)).toEqual([additional.message, reply('shared', 3, 'newer')]);
});

it('rolls back failed imports and prevents late writes after Project deletion', () => {
  expect(() => store.importIdbBatch([
    { sessionId: 'a', message: reply('valid') },
    { sessionId: 'a', message: reply('invalid', Number.NaN) },
  ])).toThrow();
  expect(store.loadLatest('a', 10)).toEqual([]);
  store.saveDelta('a', [reply('closed')]);
  store.saveDelta('b', [reply('unrelated')]);
  store.clearSessions(['a']);
  store.saveDelta('a', [reply('late snapshot')]);
  store.importIdbBatch([{ sessionId: 'a', message: reply('legacy snapshot') }]);
  store.clearSession('b');
  store.saveDelta('b', [reply('after ordinary clear')]);
  expect(store.loadLatest('a', 10)).toEqual([]);
  expect(store.loadLatest('b', 10)).toEqual([reply('after ordinary clear')]);
});

it('recovers interrupted Project deletion by canonical ownership before importing legacy messages', () => {
  store.stageProjectCleanup('existing-project', ['still-owned']);
  store.stageProjectCleanup('removed-project', ['reassigned', 'interrupted']);
  for (const sessionId of ['still-owned', 'reassigned', 'interrupted', 'unrelated']) {
    store.saveDelta(sessionId, [reply(sessionId)]);
  }

  store.close();
  store = openAgentHistoryStore(file);
  const projectIds = new Set(['existing-project', 'new-owner']);
  const sessionIds = new Set(['still-owned', 'reassigned']);
  store.recoverProjectCleanup(projectIds, sessionIds);

  // A second restart before the migration marker must still skip the removed session.
  store.close();
  store = openAgentHistoryStore(file);
  store.recoverProjectCleanup(projectIds, sessionIds);
  store.importIdbBatch([{ sessionId: 'interrupted', message: reply('legacy') }]);
  store.markIdbMigrated();
  expect(store.loadLatest('interrupted', 10)).toEqual([]);
  for (const sessionId of ['still-owned', 'reassigned', 'unrelated']) {
    expect(store.loadLatest(sessionId, 10)).toEqual([reply(sessionId)]);
  }
});
