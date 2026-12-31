import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChatSessionPayload,
  buildExamDataPayload,
  buildMemoryEntryPayload,
  buildPreferencesPayload,
  buildRoutineCheckPayload,
  buildRoutineDayPayload,
  buildScheduleExceptionPayload,
  buildSessionPayload,
  buildTaskPayload,
  computeSyncFingerprint,
  fromCheckDocKey,
  payloadDigest,
  planCollectionDiff,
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

test('buildPreferencesPayload validates time, date, dailyReminderEnabled, and string bounds', () => {
  const state = createEmptyAppState();
  state.reminderTime = 'bad-time';
  state.dailyReminderEnabled = false;
  state.examStartDate = '2026-02-31';
  state.examName = 'X'.repeat(90);
  const payload = buildPreferencesPayload('user_1', state);
  assert.equal(payload.reminderTime, '19:00');
  assert.equal(payload.dailyReminderEnabled, false);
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

test('buildExamDataPayload sanitizes checklists, exams, phases, and secondary exams', () => {
  const state = createEmptyAppState();
  state.examChecklist = { 'Algebra ch 1': true, 'Geometry': false };
  state.customExams = [
    { date: '2027-02-15', day: 'Mon', subject: 'Bengali' },
    { date: '2027-02-31', day: 'Invalid', subject: 'Bad Date' },
  ];
  state.customPhases = [
    { phase: 1, period: 'Nov-Dec', title: 'Foundation', mission: 'Build basics', tagline: 'Go steady', bullets: ['Revise'] },
    { phase: 2, period: 'Jan', title: '   ', mission: 'Skip', tagline: '', bullets: [] },
  ];
  state.secondaryExams = [
    { id: 'sec_1', title: 'Unit Test', date: '2027-01-20', subject: 'Math', marks: 50, source: 'manual' },
    { id: 'sec_bad', title: 'Bad Exam', date: 'not-a-date', subject: 'Science', source: 'ai' },
  ];

  const payload = buildExamDataPayload('user_1', state);
  assert.equal(payload.ownerId, 'user_1');
  assert.equal(payload.examChecklist['Algebra ch 1'], true);
  assert.equal(payload.customExams.length, 1);
  assert.equal(payload.customExams[0].subject, 'Bengali');
  assert.equal(payload.customPhases.length, 1);
  assert.equal(payload.customPhases[0].title, 'Foundation');
  assert.equal(payload.secondaryExams.length, 1);
  assert.equal(payload.secondaryExams[0].title, 'Unit Test');
});

test('buildChatSessionPayload rejects empty sessions and sanitizes messages', () => {
  assert.equal(
    buildChatSessionPayload('user_1', { id: 'c1', title: 'Empty', updatedAt: 1000, messages: [] }),
    null
  );
  const built = buildChatSessionPayload('user_1', {
    id: 'chat/with spaces!',
    title: '  Revision plan  ',
    topic: 'Math',
    updatedAt: 1700000000000,
    messages: [
      { id: 'm1', role: 'user', text: 'Plan my week', createdAt: 1700000000000 },
      { id: 'm2', role: 'assistant', text: '   ', createdAt: 1700000000001 },
      { id: 'm3', role: 'assistant', text: 'Here is your plan.', createdAt: 1700000000002 },
    ],
  });
  assert.ok(built);
  assert.equal(built.ownerId, 'user_1');
  assert.match(built.sessionId, /^[A-Za-z0-9_-]+$/);
  assert.equal(built.title, 'Revision plan');
  assert.equal(built.topic, 'Math');
  assert.equal(built.messages.length, 2);
});

test('payloadDigest is deterministic and planCollectionDiff prevents destructive deletes', () => {
  const p1 = payloadDigest({ a: 1, b: 'x' });
  const p2 = payloadDigest({ a: 1, b: 'x' });
  const p3 = payloadDigest({ a: 2, b: 'x' });
  assert.equal(p1, p2);
  assert.notEqual(p1, p3);

  const active = new Map([
    ['keep', 'd1'],
    ['update', 'd2_new'],
    ['create', 'd3'],
  ]);
  const known = new Map([
    ['keep', 'd1'],
    ['update', 'd2_old'],
    ['removed', 'd4'],
  ]);

  const fullDiff = planCollectionDiff({
    activePayloads: active,
    knownDigests: known,
    collectionComplete: true,
    allowDeletes: true,
  });
  assert.deepEqual(fullDiff.toCreate, ['create']);
  assert.deepEqual(fullDiff.toUpdate, ['update']);
  assert.deepEqual(fullDiff.toSkip, ['keep']);
  assert.deepEqual(fullDiff.toDelete, ['removed']);

  // Incomplete pull must NEVER delete cloud documents
  const partialDiff = planCollectionDiff({
    activePayloads: active,
    knownDigests: known,
    collectionComplete: false,
    allowDeletes: true,
  });
  assert.deepEqual(partialDiff.toDelete, []);

  // Explicit allowDeletes: false (initial merge / switch) must NEVER delete cloud documents
  const mergeDiff = planCollectionDiff({
    activePayloads: active,
    knownDigests: known,
    collectionComplete: true,
    allowDeletes: false,
  });
  assert.deepEqual(mergeDiff.toDelete, []);
});

test('computeSyncFingerprint detects task, memory, examData, and chatSessions edits but ignores alarm URI', () => {
  const a = createEmptyAppState();
  const b = createEmptyAppState();
  b.customAlarmSoundUri = 'content://media/audio/123';
  assert.equal(computeSyncFingerprint(a, {}), computeSyncFingerprint(b, {}));

  b.tasks.push({ id: 1, date: '2026-12-31', subject: 'Math', title: 'Test', duration: 25, done: false });
  assert.notEqual(computeSyncFingerprint(a, {}), computeSyncFingerprint(b, {}));
  assert.notEqual(computeSyncFingerprint(a, {}), computeSyncFingerprint(a, { wake_time: '04:00' }));

  const c = createEmptyAppState();
  c.examChecklist = { 'Chapter 1': true };
  assert.notEqual(computeSyncFingerprint(a, {}), computeSyncFingerprint(c, {}));

  const sessions = [
    {
      id: 'c1',
      title: 'Sleep schedule',
      updatedAt: 1700000000000,
      messages: [{ id: 'm1', role: 'user' as const, text: 'I wake up at 4 AM', createdAt: 1700000000000 }],
    },
  ];
  assert.notEqual(computeSyncFingerprint(a, {}, []), computeSyncFingerprint(a, {}, sessions));
});
