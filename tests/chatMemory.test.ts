import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeChatSessions } from '../src/utils/accountIsolation.ts';
import { applyMemoryUpdate } from '../src/utils/chatStore.ts';

test('a full memory never forgets the routine basics', () => {
  let memory = applyMemoryUpdate({}, { set: { wake_time: '4:00 AM', class_level: '10' } });
  for (let i = 0; i < 100; i++) memory = applyMemoryUpdate(memory, { set: { [`fact_${i}`]: 'x' } });
  assert.equal(memory.wake_time, '4:00 AM');
  assert.equal(memory.class_level, '10');
  assert.equal(memory.fact_99, 'x');
});

test('a fact that was just updated is not the next one dropped', () => {
  let memory = applyMemoryUpdate({}, { set: { coach: 'A' } });
  for (let i = 0; i < 59; i++) memory = applyMemoryUpdate(memory, { set: { [`fact_${i}`]: 'x' } });
  memory = applyMemoryUpdate(memory, { set: { coach: 'B' } });
  memory = applyMemoryUpdate(memory, { set: { extra: 'y' } });
  assert.equal(memory.coach, 'B');
});

test('cloud sync keeps this device chat notes', () => {
  const msg = { id: 'm', role: 'user' as const, text: 'hi', createdAt: 1 };
  const [merged] = mergeChatSessions(
    [{ id: 'c', title: 't', summary: 'notes', updatedAt: 5, messages: [msg] }],
    [{ id: 'c', title: 't', updatedAt: 5, messages: [msg] }]
  );
  assert.equal(merged.summary, 'notes');

  const [mergedNewerBase] = mergeChatSessions(
    [{ id: 'c', title: 't', updatedAt: 10, messages: [msg] }],
    [{ id: 'c', title: 't', summary: 'local notes', topic: 'Optics', updatedAt: 5, messages: [msg] }]
  );
  assert.equal(mergedNewerBase.summary, 'local notes');
  assert.equal(mergedNewerBase.topic, 'Optics');
});

test('normalizes alias and Bengali memory keys and lets set override remove', () => {
  let memory = applyMemoryUpdate({}, { set: { 'Wake Time': '5:00 AM', bedtime: '11:00 PM', 'ক্লাস': '10' } });
  assert.deepEqual(memory, { wake_time: '5:00 AM', bed_time: '11:00 PM', class_level: '10' });

  memory = applyMemoryUpdate(memory, {
    set: { wake_up_time: '4:00 AM', weak_subjects: 'Physics' },
    remove: ['wake_time', 'bedtime'],
  });
  assert.deepEqual(memory, { wake_time: '4:00 AM', class_level: '10', weak_subject: 'Physics' });
});

