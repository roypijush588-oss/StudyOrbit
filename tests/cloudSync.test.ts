import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMemoryEntryPayload,
  buildPreferencesPayload,
  buildRoutineCheckPayload,
  buildRoutineDayPayload,
  buildScheduleExceptionPayload,
  buildSessionPayload,
  buildTaskPayload,
  computeSyncFingerprint,
  fromCheckDocKey,
  sessionDocId,
  taskDocId,
  toSafeCheckKey,
  toSafeMemoryKey,
} from '../src/utils/cloudSyncPayload.ts';
import type { DayPlanData } from '../src/data/studySystem.ts';
import { createEmptyAppState } from '../src/utils/storage.ts';

const makeDay = (overrides: Partial<DayPlanData> = {}): DayPlanData => ({
  key: 'friday',
  shortLabel: 'Fri',
  label: 'Friday',
  subtitle: 'Balanced Day',
  primaryFocus: 'Math and Physics',
  selfStudyTarget: '5 h',
  specialRuleText: 'Take short breaks.',
  tuitionSummary: 'Math at 5 PM',
  slots: [
    {
      id: 'fri-1',
      start: '06:00',
      end: '07:30',
      title: 'Algebra practice',
      meta: '90 min',
      category: 'study',
    },
  ],
  ...overrides,
});

test('buildPreferencesPayload validates time, date, and string bounds', () => {
  const state = createEmptyAppState();
  state.reminderTime = 'bad-time';
  state.examStartDate = '2026-02-31';
  state.examName = 'X'.repeat(90);
  const payload = buildPreferencesPayload('user_1', state);
  assert.equal(payload.reminderTime, '19:00');
  assert.equal(payload.examStartDate, '');
  assert.equal(payload.examName.length, 60);
  assert.equal(payload.ownerId, 'user_1');
});

test('buildTaskPayload clamps durations, strips invalid times, and rejects empty title or bad date', () => {
  assert.equal(
    buildTaskPayload('user_1', {
      id: 1,
      date: 'not-a-date',
      subject: 'Math',
      title: 'Revise',
      duration: 30,
      done: false,
    }),
    null
  );
  assert.equal(
    buildTaskPayload('user_1', {
      id: 1,
      date: '2026-01-15',
      subject: 'Math',
      title: '   ',
      duration: 30,
      done: false,
    }),
    null
  );

  const built = buildTaskPayload('user_1', {
    id: 42,
    date: '2026-01-15',
    time: '99:99',
    subject: 'M'.repeat(80),
    title: 'T'.repeat(250),
    duration: 9999,
    done: true,
  });
  assert.ok(built);
  assert.equal(built.time, undefined);
  assert.equal(built.duration, 1440);
  assert.equal(built.subject.length, 60);
  assert.equal(built.title.length, 180);
  assert.equal(taskDocId({ id: 42, date: '2026-01-15', subject: 'Math', title: 'X', duration: 20, done: false }), 't_42');
});

test('buildSessionPayload enforces minutes bounds and deterministic session IDs', () => {
  assert.equal(
    buildSessionPayload('user_1', { date: '2026-01-15', minutes: 0, subject: 'Math', topic: '', at: '2026-01-15T10:00:00Z' }),
    null
  );
  const s = { date: '2026-01-15', minutes: 45, subject: 'Physics', topic: 'Optics', at: '2026-01-15T10:00:00.000Z' };
  const p = buildSessionPayload('user_1', s);
  assert.ok(p);
  assert.equal(p.minutes, 45);
  assert.equal(sessionDocId(s), sessionDocId({ ...s }));
  assert.match(sessionDocId(s), /^s_[0-9a-f]{16}$/);
});

test('buildRoutineDayPayload caps slots at 30 and buildScheduleExceptionPayload rejects invalid dates', () => {
  const manySlots = Array.from({ length: 35 }, (_, i) => ({
    id: `s-${i}`,
    start: '06:00',
    end: '06:15',
    title: `Block ${i}`,
    meta: '15 min',
    category: 'study' as const,
  }));
  const day = buildRoutineDayPayload('user_1', 'friday', makeDay({ slots: manySlots }));
  assert.ok(day);
  assert.equal(day.slots.length, 30);

  assert.equal(buildScheduleExceptionPayload('user_1', '2026-02-30', makeDay()), null);
  const exc = buildScheduleExceptionPayload('user_1', '2026-01-01', makeDay());
  assert.ok(exc);
  assert.equal(exc.date, '2026-01-01');
  assert.equal(exc.key, 'thursday');
});

test('memory and routine check keys normalize cleanly to Firestore-safe IDs', () => {
  assert.equal(toSafeMemoryKey('preferred wake time!'), 'preferred_wake_time');
  const mem = buildMemoryEntryPayload('user_1', 'wake time', '04:00 AM');
  assert.ok(mem);
  assert.equal(mem.key, 'wake_time');

  assert.equal(toSafeCheckKey('invalid-key'), null);
  const chkKey = toSafeCheckKey('2026-12-31:thursday');
  assert.deepEqual(chkKey, { docId: '2026-12-31_thursday', date: '2026-12-31', dayKey: 'thursday' });
  assert.equal(fromCheckDocKey('2026-12-31', 'thursday'), '2026-12-31:thursday');

  const rawSlots: Record<string, boolean> = {};
  for (let i = 0; i < 50; i++) rawSlots[`slot_${i}`] = i % 2 === 0;
  const chk = buildRoutineCheckPayload('user_1', '2026-12-31:thursday', rawSlots);
  assert.ok(chk);
  assert.equal(Object.keys(chk.slots).length, 40);
});

test('computeSyncFingerprint detects task and memory edits but ignores device-local alarm URI', () => {
  const a = createEmptyAppState();
  const b = createEmptyAppState();
  b.customAlarmSoundUri = 'content://media/audio/123';
  assert.equal(computeSyncFingerprint(a, {}), computeSyncFingerprint(b, {}));

  b.tasks.push({ id: 1, date: '2026-12-31', subject: 'Math', title: 'Test', duration: 25, done: false });
  assert.notEqual(computeSyncFingerprint(a, {}), computeSyncFingerprint(b, {}));
  assert.notEqual(computeSyncFingerprint(a, {}), computeSyncFingerprint(a, { wake_time: '04:00' }));
});
