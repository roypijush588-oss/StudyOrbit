import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatWeekRange,
  getISOWeekday,
  getWeekBounds,
  getWeeklyStudySummary,
  msUntilNextLocalMidnight,
  resolveSessionDate,
  shiftCalendarDate,
  toISODateInTimeZone,
} from '../src/utils/weeklyCycle';
import type { FocusSession } from '../src/utils/storage';

const makeSession = (
  date: string,
  minutes: number,
  at: string = `${date}T12:00:00.000Z`,
  subject = 'Mathematics'
): FocusSession => ({ date, minutes, at, subject, topic: '' });

test('getISOWeekday maps Monday to 1 and Sunday to 7', () => {
  assert.equal(getISOWeekday('2026-12-28'), 1); // Monday
  assert.equal(getISOWeekday('2026-12-29'), 2); // Tuesday
  assert.equal(getISOWeekday('2026-12-30'), 3); // Wednesday
  assert.equal(getISOWeekday('2026-12-31'), 4); // Thursday
  assert.equal(getISOWeekday('2027-01-01'), 5); // Friday
  assert.equal(getISOWeekday('2027-01-02'), 6); // Saturday
  assert.equal(getISOWeekday('2027-01-03'), 7); // Sunday
});

test('getWeekBounds returns strict Monday–Sunday boundaries across year rollover', () => {
  const expectedDates = [
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ];

  // Every day within Mon 2026-12-28 .. Sun 2027-01-03 shares the exact same cycle
  for (const day of expectedDates) {
    const bounds = getWeekBounds(day);
    assert.equal(bounds.weekStart, '2026-12-28');
    assert.equal(bounds.weekEnd, '2027-01-03');
    assert.deepEqual(bounds.dates, expectedDates);
  }

  // Next Monday starts a brand-new cycle
  const nextWeek = getWeekBounds('2027-01-04');
  assert.equal(nextWeek.weekStart, '2027-01-04');
  assert.equal(nextWeek.weekEnd, '2027-01-10');
});

test('shiftCalendarDate and getWeekBounds handle leap years and DST transitions cleanly', () => {
  assert.equal(shiftCalendarDate('2024-02-28', 1), '2024-02-29');
  assert.equal(shiftCalendarDate('2024-02-29', 1), '2024-03-01');
  assert.deepEqual(getWeekBounds('2024-02-29').dates, [
    '2024-02-26',
    '2024-02-27',
    '2024-02-28',
    '2024-02-29',
    '2024-03-01',
    '2024-03-02',
    '2024-03-03',
  ]);

  // US DST spring-forward Sunday (2026-03-08) and fall-back Sunday (2026-11-01)
  const springBounds = getWeekBounds('2026-03-08');
  assert.equal(springBounds.weekStart, '2026-03-02');
  assert.equal(springBounds.weekEnd, '2026-03-08');
  assert.equal(new Set(springBounds.dates).size, 7);

  const fallBounds = getWeekBounds('2026-11-01');
  assert.equal(fallBounds.weekStart, '2026-10-26');
  assert.equal(fallBounds.weekEnd, '2026-11-01');
  assert.equal(new Set(fallBounds.dates).size, 7);
});

test('resolveSessionDate aligns instants accurately across timezones at Monday boundary', () => {
  // 2026-12-27 22:00 UTC:
  // - Still Sunday 2026-12-27 in UTC and America/New_York (17:00 EST)
  // - Already Monday 2026-12-28 in Asia/Kolkata (03:30 IST)
  const lateSundayUtc = makeSession('2026-12-27', 45, '2026-12-27T22:00:00.000Z');
  assert.equal(resolveSessionDate(lateSundayUtc, 'UTC'), '2026-12-27');
  assert.equal(resolveSessionDate(lateSundayUtc, 'America/New_York'), '2026-12-27');
  assert.equal(resolveSessionDate(lateSundayUtc, 'Asia/Kolkata'), '2026-12-28');

  // 2026-12-28 02:00 UTC:
  // - Already Monday 2026-12-28 in UTC
  // - Still Sunday 2026-12-27 in America/New_York (21:00 EST)
  const earlyMondayUtc = makeSession('2026-12-28', 30, '2026-12-28T02:00:00.000Z');
  assert.equal(resolveSessionDate(earlyMondayUtc, 'UTC'), '2026-12-28');
  assert.equal(resolveSessionDate(earlyMondayUtc, 'America/New_York'), '2026-12-27');

  // Synthetic noon-UTC fallback keeps stored date even in Pacific/Auckland (UTC+13)
  const legacyNoon = makeSession('2026-12-28', 25, '2026-12-28T12:00:00.000Z');
  assert.equal(resolveSessionDate(legacyNoon, 'Pacific/Auckland'), '2026-12-28');
});

test('getWeeklyStudySummary accumulates Mon–Sun durations, resets on Monday, and preserves archive', () => {
  const history: FocusSession[] = [
    makeSession('2026-12-21', 60, '2026-12-21T10:00:00.000Z'), // prev Mon
    makeSession('2026-12-27', 40, '2026-12-27T09:00:00.000Z'), // prev Sun morning
    makeSession('2026-12-27', 20, '2026-12-27T20:00:00.000Z'), // prev Sun evening (UTC)
    makeSession('2026-12-27', 35, '2026-12-27T22:00:00.000Z'), // prev Sun 22:00 UTC = Mon 03:30 IST
    makeSession('2026-12-28', 50, '2026-12-28T08:00:00.000Z'), // new Mon
  ];
  const snapshotBefore = JSON.stringify(history);

  // On Sunday 2026-12-27 in UTC: prev week contains 60 + 40 + 20 + 35 = 155 min
  const sundayUtc = getWeeklyStudySummary(history, '2026-12-27', 'UTC');
  assert.equal(sundayUtc.weekStart, '2026-12-21');
  assert.equal(sundayUtc.weekEnd, '2026-12-27');
  assert.equal(sundayUtc.totalMinutes, 155);
  assert.equal(sundayUtc.sessionCount, 4);
  assert.equal(sundayUtc.archivedMinutes, 0);
  assert.equal(sundayUtc.days[0].dayIndex, 1);
  assert.equal(sundayUtc.days[0].label, 'M');
  assert.equal(sundayUtc.days[0].minutes, 60);
  assert.equal(sundayUtc.days[6].dayIndex, 7);
  assert.equal(sundayUtc.days[6].label, 'S');
  assert.equal(sundayUtc.days[6].minutes, 95);
  assert.equal(sundayUtc.days[6].isToday, true);

  // On Monday 2026-12-28 in UTC: resets to new week, prev week moves to archive
  const mondayUtc = getWeeklyStudySummary(history, '2026-12-28', 'UTC');
  assert.equal(mondayUtc.weekStart, '2026-12-28');
  assert.equal(mondayUtc.weekEnd, '2027-01-03');
  assert.equal(mondayUtc.totalMinutes, 50);
  assert.equal(mondayUtc.sessionCount, 1);
  assert.equal(mondayUtc.archivedMinutes, 155);
  assert.equal(mondayUtc.days[0].minutes, 50);
  assert.equal(mondayUtc.days[0].isToday, true);
  assert.deepEqual(
    mondayUtc.days.slice(1).map((d) => d.minutes),
    [0, 0, 0, 0, 0, 0]
  );

  // On Monday 2026-12-28 in Asia/Kolkata (UTC+5:30):
  // both 20:00 UTC Sunday (01:30 IST Mon) and 22:00 UTC Sunday (03:30 IST Mon) belong to Monday!
  const mondayIst = getWeeklyStudySummary(history, '2026-12-28', 'Asia/Kolkata');
  assert.equal(mondayIst.totalMinutes, 105); // 20 + 35 + 50
  assert.equal(mondayIst.sessionCount, 3);
  assert.equal(mondayIst.archivedMinutes, 100); // 60 + 40

  // Original historical array is never mutated or truncated
  assert.equal(JSON.stringify(history), snapshotBefore);
});

test('getWeeklyStudySummary resets to zero on empty new Monday while keeping archive intact', () => {
  const prevWeekOnly: FocusSession[] = [
    makeSession('2026-12-27', 90, '2026-12-27T18:00:00.000Z'),
  ];
  const mondayEmpty = getWeeklyStudySummary(prevWeekOnly, '2026-12-28', 'UTC');
  assert.equal(mondayEmpty.totalMinutes, 0);
  assert.equal(mondayEmpty.sessionCount, 0);
  assert.equal(mondayEmpty.archivedMinutes, 90);
  assert.equal(mondayEmpty.days.length, 7);
  assert.ok(mondayEmpty.days.every((d) => d.minutes === 0));
});

test('getWeeklyStudySummary ignores invalid/non-positive sessions', () => {
  const noisy: FocusSession[] = [
    makeSession('bad-date', 60, 'not-a-date'),
    makeSession('2026-12-28', 0),
    makeSession('2026-12-28', -15),
    makeSession('2026-12-28', Number.NaN),
    makeSession('2026-12-28', 24.6),
  ];
  const summary = getWeeklyStudySummary(noisy, '2026-12-28', 'UTC');
  assert.equal(summary.totalMinutes, 25);
  assert.equal(summary.sessionCount, 1);
});

test('formatWeekRange handles same-month, cross-month, and cross-year spans', () => {
  assert.equal(formatWeekRange('2026-12-07', '2026-12-13'), '7–13 Dec');
  assert.equal(formatWeekRange('2026-09-28', '2026-10-04'), '28 Sep – 4 Oct');
  assert.equal(formatWeekRange('2026-12-28', '2027-01-03'), '28 Dec 2026 – 3 Jan 2027');
});

test('msUntilNextLocalMidnight returns positive delay until next day start', () => {
  const late = new Date(2026, 11, 27, 23, 59, 0, 0);
  const ms = msUntilNextLocalMidnight(late);
  assert.ok(ms >= 60_000 && ms <= 61_000);
});

test('toISODateInTimeZone falls back safely on invalid timezone strings', () => {
  const d = new Date(2026, 11, 27, 12, 0, 0);
  assert.equal(toISODateInTimeZone(d, 'Invalid/Timezone'), '2026-12-27');
});
