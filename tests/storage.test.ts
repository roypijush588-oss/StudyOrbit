import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEmptyAppState,
  mergeAppStates,
  normalizeAppState,
} from '../src/utils/storage.ts';

test('normalizeAppState clamps session minutes to <= 1440 to match Firestore rules', () => {
  const normalized = normalizeAppState({
    sessions: [
      {
        date: '2026-12-01',
        minutes: 2000,
        subject: 'Math',
        topic: 'Marathon',
        at: '2026-12-01T10:00:00.000Z',
      },
      {
        date: '2026-12-01',
        minutes: 45,
        subject: 'Physics',
        topic: 'Optics',
        at: '2026-12-01T11:00:00.000Z',
      },
      {
        date: '2026-12-01',
        minutes: 0,
        subject: 'History',
        topic: 'Skip me',
        at: '2026-12-01T12:00:00.000Z',
      },
    ],
  });

  assert.ok(normalized);
  assert.equal(normalized.sessions.length, 2);
  assert.equal(normalized.sessions[0].minutes, 1440);
  assert.equal(normalized.sessions[1].minutes, 45);
});

test('mergeAppStates preserves distinct-topic sessions at the same timestamp and deduplicates identical ones', () => {
  const base = createEmptyAppState();
  base.sessions = [
    {
      date: '2026-12-01',
      at: '2026-12-01T10:00:00.000Z',
      subject: 'Math',
      minutes: 30,
      topic: 'Algebra',
    },
  ];

  const extra = createEmptyAppState();
  extra.sessions = [
    {
      date: '2026-12-01',
      at: '2026-12-01T10:00:00.000Z',
      subject: 'Math',
      minutes: 30,
      topic: 'Algebra',
    },
    {
      date: '2026-12-01',
      at: '2026-12-01T10:00:00.000Z',
      subject: 'Math',
      minutes: 30,
      topic: 'Geometry',
    },
  ];

  const merged = mergeAppStates(base, extra);
  assert.equal(merged.sessions.length, 2);
  assert.deepEqual(
    merged.sessions.map((s) => s.topic).sort(),
    ['Algebra', 'Geometry']
  );
});
