import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRoutineUpdates,
  getDayKeyForCalendarDate,
  getRoutineProposalKey,
  getSortedExceptionDates,
  isRoutineProposalApplied,
  isValidExceptionDate,
  removeDateException,
  resolveScheduleForDate,
} from '../src/utils/scheduleExceptions';
import { normalizeAppState, mergeAppStates } from '../src/utils/storage';
import type { AddressInfo } from 'node:net';
import { DAY_ORDER, type DayKey, type DayPlanData } from '../src/data/studySystem';

const makeDay = (
  key: DayKey,
  subtitle: string,
  title: string,
  date?: string
): DayPlanData => ({
  key,
  ...(date !== undefined ? { date } : {}),
  shortLabel: key.slice(0, 3),
  label: key.charAt(0).toUpperCase() + key.slice(1),
  subtitle,
  primaryFocus: 'Focus',
  selfStudyTarget: '4 h',
  specialRuleText: date ? 'One-off only' : 'Regular day',
  tuitionSummary: 'Standard',
  slots: [
    {
      id: `${key.slice(0, 3)}-1`,
      start: '6:00 AM',
      end: '7:00 AM',
      title,
      meta: 'Study',
      category: 'study',
    },
  ],
});

const makeWeeklySystem = (): Record<DayKey, DayPlanData> => {
  const sys = {} as Record<DayKey, DayPlanData>;
  for (const key of DAY_ORDER) {
    sys[key] = makeDay(key, `Regular ${key}`, `Regular ${key} block`);
  }
  return sys;
};

test('date-specific exception overrides only its exact calendar date and leaves recurring Fridays untouched', () => {
  const weekly = makeWeeklySystem();
  const jan1Exception = makeDay('friday', 'New Year Holiday Plan', 'Light revision', '2027-01-01');

  const applied = applyRoutineUpdates(weekly, {}, [jan1Exception]);

  // Recurring Friday template MUST remain unchanged
  assert.equal(applied.customWeeklySystem.friday?.subtitle, 'Regular friday');
  assert.equal(applied.customWeeklySystem.friday?.slots[0].title, 'Regular friday block');
  assert.equal(applied.appliedRecurring.length, 0);
  assert.equal(applied.appliedExceptions.length, 1);

  // Loading Jan 1, 2027 (Friday) returns the exception
  const jan1 = resolveScheduleForDate(
    '2027-01-01',
    applied.customWeeklySystem as Record<DayKey, DayPlanData>,
    applied.scheduleExceptions
  );
  assert.equal(jan1.isException, true);
  assert.equal(jan1.exceptionDate, '2027-01-01');
  assert.equal(jan1.plan.subtitle, 'New Year Holiday Plan');
  assert.equal(jan1.plan.slots[0].title, 'Light revision');

  // Loading the previous Friday (Dec 25, 2026) and next Friday (Jan 8, 2027) falls back to recurring template
  const prevFri = resolveScheduleForDate(
    '2026-12-25',
    applied.customWeeklySystem as Record<DayKey, DayPlanData>,
    applied.scheduleExceptions
  );
  assert.equal(prevFri.isException, false);
  assert.equal(prevFri.plan.subtitle, 'Regular friday');

  const nextFri = resolveScheduleForDate(
    '2027-01-08',
    applied.customWeeklySystem as Record<DayKey, DayPlanData>,
    applied.scheduleExceptions
  );
  assert.equal(nextFri.isException, false);
  assert.equal(nextFri.plan.subtitle, 'Regular friday');
});

test('removing an exception restores the recurring template without mutating weekly routine', () => {
  const weekly = makeWeeklySystem();
  const applied = applyRoutineUpdates(weekly, {}, [
    makeDay('friday', 'Holiday Plan', 'Holiday block', '2027-01-01'),
  ]);
  const afterRemove = removeDateException(applied.scheduleExceptions, '2027-01-01');

  assert.deepEqual(getSortedExceptionDates(afterRemove), []);
  const jan1After = resolveScheduleForDate('2027-01-01', weekly, afterRemove);
  assert.equal(jan1After.isException, false);
  assert.equal(jan1After.plan.subtitle, 'Regular friday');
});

test('malformed exception dates and prototype keys are rejected without overwriting weekly template', () => {
  const weekly = makeWeeklySystem();
  const badUpdates: DayPlanData[] = [
    makeDay('friday', 'Invalid date', 'Should be ignored', '2027-02-30'),
    makeDay('friday', 'Non-ISO date', 'Should be ignored', 'Jan 1'),
    makeDay('friday', 'Empty date', 'Should be ignored', ''),
  ];
  const applied = applyRoutineUpdates(weekly, {}, badUpdates);
  assert.equal(applied.customWeeklySystem.friday?.subtitle, 'Regular friday');
  assert.deepEqual(applied.scheduleExceptions, {});
  assert.equal(isValidExceptionDate('__proto__'), false);
  assert.equal(isValidExceptionDate('constructor'), false);
  assert.equal(isValidExceptionDate('2027-01-01'), true);
  assert.equal(getDayKeyForCalendarDate('2027-01-01'), 'friday');

  const protoCheck = resolveScheduleForDate('__proto__', weekly, {});
  assert.equal(protoCheck.isException, false);
});

test('proposal keys keep one-off date exceptions and recurring weekdays distinct', () => {
  const weeklyFri = makeDay('friday', 'Weekly Friday', 'Math');
  const jan1Fri = makeDay('friday', 'Jan 1 Exception', 'Rest', '2027-01-01');

  assert.equal(getRoutineProposalKey(weeklyFri), 'friday');
  assert.equal(getRoutineProposalKey(jan1Fri), 'date:2027-01-01');

  const appliedKeys = [getRoutineProposalKey(jan1Fri)];
  assert.equal(isRoutineProposalApplied(appliedKeys, jan1Fri), true);
  assert.equal(isRoutineProposalApplied(appliedKeys, weeklyFri), false);
});

test('storage normalizes, validates, and merges scheduleExceptions cleanly', () => {
  const normalized = normalizeAppState({
    customWeeklySystem: {
      friday: makeDay('friday', 'Weekly Friday', 'Regular math'),
    },
    scheduleExceptions: {
      '2027-01-01': makeDay('monday', 'Wrong key auto-fixed', 'Holiday review', '2027-01-01'),
      '2027-02-30': makeDay('tuesday', 'Bad date dropped', 'Invalid'),
      constructor: makeDay('monday', 'Blocked key dropped', 'Bad'),
    },
  });

  assert.ok(normalized);
  assert.equal(normalized.customWeeklySystem?.friday?.subtitle, 'Weekly Friday');
  assert.deepEqual(Object.keys(normalized.scheduleExceptions || {}), ['2027-01-01']);
  // Key is normalized from calendar date (2027-01-01 is Friday)
  assert.equal(normalized.scheduleExceptions?.['2027-01-01']?.key, 'friday');

  const merged = mergeAppStates(normalized, {
    ...normalized,
    customWeeklySystem: {},
    scheduleExceptions: {
      '2027-01-15': makeDay('friday', 'Another one-off', 'Mock day', '2027-01-15'),
    },
  });
  assert.deepEqual(getSortedExceptionDates(merged.scheduleExceptions), ['2027-01-01', '2027-01-15']);
  assert.equal(merged.customWeeklySystem?.friday?.subtitle, 'Weekly Friday');
});

test('server preserves both recurring Friday and Jan 1 exception in one routine-json and drops invalid dates', async () => {
  process.env.GEMINI_API_KEY = 'test-secret-key';
  process.env.RATE_LIMIT_PER_MINUTE = '50';
  const realFetch = globalThis.fetch;
  const replyText = [
    'Done.',
    '```routine-json',
    JSON.stringify({
      summary: 'Weekly Friday + Jan 1 exception',
      days: [
        {
          key: 'friday',
          subtitle: 'Recurring Friday',
          slots: [{ start: '6:00 AM', title: 'Normal Friday Math' }],
        },
        {
          date: '2027-01-01',
          key: 'monday', // deliberately wrong; server must normalize to friday
          subtitle: 'New Year Special',
          slots: [{ start: '9:00 AM', title: 'Light holiday recap' }],
        },
        {
          date: '2027-02-30', // invalid date; must be dropped, never overwrite recurring template
          key: 'tuesday',
          subtitle: 'Invalid date',
          slots: [{ start: '6:00 AM', title: 'Should drop' }],
        },
      ],
    }),
    '```',
  ].join('\n');

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        id: 'x',
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: replyText }] }],
      }),
      { headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  const { app } = await import('../server/app.ts');
  app.locals.verifyToken = async () => 'test-user';
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await realFetch(`http://127.0.0.1:${port}/api/ai/routine-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
      body: JSON.stringify({
        messages: [{ role: 'user', text: 'Give me a special schedule for Jan 1, 2027 only.' }],
        todayISO: '2026-12-31',
      }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as any;
    assert.ok(data.routineProposal);
    assert.equal(data.routineProposal.days.length, 2);

    const recurring = data.routineProposal.days.find((d: DayPlanData) => !d.date);
    const exception = data.routineProposal.days.find((d: DayPlanData) => d.date === '2027-01-01');
    assert.equal(recurring?.key, 'friday');
    assert.equal(recurring?.subtitle, 'Recurring Friday');
    assert.equal(exception?.date, '2027-01-01');
    assert.equal(exception?.key, 'friday');
    assert.equal(exception?.subtitle, 'New Year Special');
  } finally {
    globalThis.fetch = realFetch;
    server.close();
    server.closeAllConnections();
  }
});
