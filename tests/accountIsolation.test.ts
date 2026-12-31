import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearStoredCloudOwnerUid,
  getStoredCloudOwnerUid,
  loadAccountSnapshot,
  mergeChatSessions,
  planAccountTransition,
  setStoredCloudOwnerUid,
  stashAccountSnapshot,
  type StorageLike,
} from '../src/utils/accountIsolation.ts';
import { createEmptyAppState } from '../src/utils/storage.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test('planAccountTransition distinguishes claim_local, same, and switch_account', () => {
  assert.equal(planAccountTransition({ previousOwnerUid: null, nextUid: 'uid_a' }), 'claim_local');
  assert.equal(planAccountTransition({ previousOwnerUid: '   ', nextUid: 'uid_a' }), 'claim_local');
  assert.equal(planAccountTransition({ previousOwnerUid: 'uid_a', nextUid: 'uid_a' }), 'same');
  assert.equal(planAccountTransition({ previousOwnerUid: 'uid_a', nextUid: 'uid_b' }), 'switch_account');
});

test('per-account snapshot stashing isolates User A and User B cleanly', () => {
  const storage = createMemoryStorage();

  const stateA = createEmptyAppState();
  stateA.tasks = [{ id: 1, date: '2026-12-31', subject: 'Math', title: 'User A task', duration: 30, done: false }];
  const memA = { wake_time: '04:00' };
  const chatsA = [
    {
      id: 'chat_a1',
      title: 'A chat',
      updatedAt: 1000,
      messages: [{ id: 'm1', role: 'user' as const, text: 'Private to A', createdAt: 1000 }],
    },
  ];

  // User A signs in and later signs out (owner UID remains uid_a so offline view persists)
  setStoredCloudOwnerUid('uid_a', storage);
  stashAccountSnapshot('uid_a', { state: stateA, memory: memA, sessions: chatsA }, storage);
  assert.equal(getStoredCloudOwnerUid(storage), 'uid_a');

  // User B signs in on the same device -> must NOT receive User A's snapshot
  assert.equal(planAccountTransition({ previousOwnerUid: getStoredCloudOwnerUid(storage), nextUid: 'uid_b' }), 'switch_account');
  assert.equal(loadAccountSnapshot('uid_b', storage), null);

  // User B creates their own data and switches out
  const stateB = createEmptyAppState();
  stateB.tasks = [{ id: 2, date: '2026-12-31', subject: 'Science', title: 'User B task', duration: 45, done: true }];
  stashAccountSnapshot('uid_b', { state: stateB, memory: { wake_time: '06:00' }, sessions: [] }, storage);
  setStoredCloudOwnerUid('uid_b', storage);

  // Switching back to User A restores ONLY User A's data
  const restoredA = loadAccountSnapshot('uid_a', storage);
  assert.ok(restoredA);
  assert.equal(restoredA.state.tasks.length, 1);
  assert.equal(restoredA.state.tasks[0].title, 'User A task');
  assert.equal(restoredA.memory.wake_time, '04:00');
  assert.equal(restoredA.sessions.length, 1);
  assert.equal(restoredA.sessions[0].messages[0].text, 'Private to A');

  // Clearing local data while signed out drops the stored owner UID
  clearStoredCloudOwnerUid(storage);
  assert.equal(getStoredCloudOwnerUid(storage), null);
});

test('mergeChatSessions keeps newer copy per ID, drops empty sessions, and sorts newest first', () => {
  const merged = mergeChatSessions(
    [
      {
        id: 'c1',
        title: 'Old title',
        updatedAt: 100,
        messages: [{ id: 'm1', role: 'user', text: 'First', createdAt: 100 }],
      },
      {
        id: 'empty',
        title: 'Empty',
        updatedAt: 500,
        messages: [],
      },
    ],
    [
      {
        id: 'c1',
        title: 'New title',
        updatedAt: 200,
        messages: [
          { id: 'm1', role: 'user', text: 'First', createdAt: 100 },
          { id: 'm2', role: 'assistant', text: 'Reply', createdAt: 200 },
        ],
      },
      {
        id: 'c2',
        title: 'Second chat',
        updatedAt: 300,
        messages: [{ id: 'm3', role: 'user', text: 'Hello', createdAt: 300 }],
      },
    ]
  );

  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'c2');
  assert.equal(merged[1].id, 'c1');
  assert.equal(merged[1].title, 'New title');
  assert.equal(merged[1].messages.length, 2);
});
