import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentSlotIndex, formatDayText, orderPlanDays, startDayIndex, studyMinutes } from '../src/utils/planDays.ts';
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
