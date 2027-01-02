import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  LEGACY_CHAT_KEY, applyMemoryUpdate, clearChatData, loadMemory, loadSessions, saveMemory, saveSessions, sessionTitle,
} from '../src/utils/chatStore.ts';

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
beforeEach(() => store.clear());

const msg = (text: string) => ({ id: 'u1', role: 'user' as const, text, createdAt: 5 });

test('moves the old single chat into history', () => {
  store.set(LEGACY_CHAT_KEY, JSON.stringify([msg('I sleep 5.5 hours')]));
  const sessions = loadSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].title, 'I sleep 5.5 hours');
  saveSessions(sessions);
  assert.equal(store.has(LEGACY_CHAT_KEY), false);
  assert.equal(loadSessions().length, 1);
});

test('keeps several chats, newest first, and skips empty ones', () => {
  const s = (id: string, updatedAt: number, messages = [msg(id)]) => ({ id, title: id, updatedAt, messages });
  saveSessions([s('old', 1), s('empty', 3, []), s('new', 2)]);
  assert.deepEqual(loadSessions().map((x) => x.id), ['new', 'old']);
});

test('merges preference updates and clears everything on reset', () => {
  saveMemory(applyMemoryUpdate({ day_nap: '1 h' }, { set: { wake_time: '4:00 AM' }, remove: ['day_nap'] }));
  assert.deepEqual(loadMemory(), { wake_time: '4:00 AM' });
  clearChatData();
  assert.deepEqual(loadMemory(), {});
  assert.equal(sessionTitle([]), 'New chat');
});

test('keeps the newest 60 facts when memory fills up', () => {
  const old = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, 'v']));
  const next = applyMemoryUpdate(old, { set: { weak_subject: 'Physics' } });
  assert.equal(Object.keys(next).length, 60);
  assert.equal(next.weak_subject, 'Physics');
  assert.equal(next.k0, undefined);
});

test('sanitizes corrupted sessions, missing timestamps, and sorts newest first', () => {
  store.set('studyorbit-chats-v1', JSON.stringify([
    { id: 's-old', title: '', updatedAt: NaN, messages: [{ id: 'u1', role: 'user', text: 'First chat', createdAt: 100 }] },
    { id: 's-empty', title: 'Empty', updatedAt: 999, messages: [] },
    { id: 's-new', topic: '  Optics  ', updatedAt: 500, messages: [{ id: 'u2', role: 'user', text: 'Second chat', createdAt: 500 }] },
  ]));
  const loaded = loadSessions();
  assert.deepEqual(loaded.map((s) => s.id), ['s-new', 's-old']);
  assert.equal(loaded[0].topic, 'Optics');
  assert.equal(loaded[1].title, 'First chat');
  assert.equal(loaded[1].updatedAt, 100);
  assert.deepEqual(applyMemoryUpdate({ a: '1' }, { remove: [' a ', '__proto__'] }), {});
});

test('ignores prototype keys and non-string or blank values in memory updates', async () => {
  const next = applyMemoryUpdate(
    { wake_time: '05:00 AM' },
    {
      set: {
        constructor: 'bad',
        prototype: 'bad',
        toString: 'bad',
        empty: '   ',
        num: 42 as unknown as string,
        bed_time: '10:00 PM',
      },
      remove: ['constructor', 'toString'],
    }
  );
  assert.deepEqual(next, { wake_time: '05:00 AM', bed_time: '10:00 PM' });

  const { generatePersonalizedPlan } = await import('../src/utils/examPlan.ts');
  const plan = generatePersonalizedPlan({
    examName: 'Unit Test',
    examStartDate: '2026-05-10',
    todayISO: '2026-05-01',
    includeMilestoneTasks: false,
  });
  assert.equal(plan.phases.length, 2);
  assert.notEqual(plan.phases[0].period.split('–').pop()?.trim(), plan.phases[1].period.split('–')[0]?.trim());
});
