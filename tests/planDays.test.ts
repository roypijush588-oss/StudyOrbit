import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockMinutes, currentSlotIndex, formatDayText, orderPlanDays, startDayIndex, studyMinutes } from '../src/utils/planDays.ts';
import { generatePersonalizedPlan } from '../src/utils/examPlan.ts';
import type { DayPlanData } from '../src/data/studySystem.ts';

const day = (key: DayPlanData['key'], extra: Partial<DayPlanData> = {}): DayPlanData => ({
  key, label: key, shortLabel: key.slice(0, 3), subtitle: '', primaryFocus: 'Math',
  selfStudyTarget: '3 h', specialRuleText: '', tuitionSummary: '',
  slots: [
    { id: 'a', start: '4:00 AM', end: '5:00 AM', title: 'Wake', meta: '', category: 'routine' },
    { id: 'b', start: '5:00 AM', end: '6:30 AM', title: 'Optics', meta: '', category: 'study' },
    { id: 'c', start: '11:30 PM', end: '12:15 AM', title: 'Recall', meta: '', category: 'recall' },
  ],
  ...extra,
});

test('orders days Monday to Sunday, one-off dates first', () => {
  const days = orderPlanDays([day('sunday'), day('monday'), day('friday', { date: '2027-01-08' })]);
  assert.deepEqual(days.map((d) => d.key), ['friday', 'monday', 'sunday']);
});

test('opens on today', () => {
  const days = [day('monday'), day('saturday'), day('sunday')];
  assert.equal(startDayIndex(days, '2027-01-02'), 1); // a Saturday
  assert.equal(startDayIndex([day('monday')], '2027-01-02'), 0);
});

test('adds up study time, including a block that crosses midnight', () => {
  assert.equal(studyMinutes(day('monday')), 135);
});

test('finds the block running now', () => {
  const { slots } = day('monday');
  assert.equal(currentSlotIndex(slots, 5 * 60 + 10), 1);
  assert.equal(currentSlotIndex(slots, 5), 2);
  assert.equal(currentSlotIndex(slots, 12 * 60), -1);
});

test('writes a day as shareable text', () => {
  assert.match(formatDayText(day('monday')), /^monday · Math\n4:00 AM – 5:00 AM  Wake\n/);
});

test('clockMinutes rejects out-of-range hours and minutes', () => {
  assert.equal(clockMinutes('12:00 AM'), 0);
  assert.equal(clockMinutes('12:00 PM'), 720);
  assert.equal(clockMinutes('23:59'), 1439);
  assert.equal(clockMinutes('25:99'), null);
  assert.equal(clockMinutes('12:60'), null);
  assert.equal(clockMinutes('13:00 PM'), null);
  assert.equal(clockMinutes('0:30 AM'), null);
});

test('generatePersonalizedPlan falls back cleanly when todayISO is invalid', () => {
  const plan = generatePersonalizedPlan({
    todayISO: 'not-a-date',
    examStartDate: '2027-03-02',
    examName: 'Test Exam',
    includeMilestoneTasks: true,
  });
  assert.ok(plan.phases.length > 0);
  assert.ok(plan.phases.every((p) => !p.period.includes('NaN')));
  assert.ok(plan.milestoneTasks.every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.date)));
});
