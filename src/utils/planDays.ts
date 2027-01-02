// Small helpers for showing a proposed plan day by day.
import type { DayPlanData, RoutineSlot } from '../data/studySystem';
import { getDayKeyForCalendarDate } from './scheduleExceptions';

const WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const STUDY = new Set(['study', 'recall', 'error', 'prep']);

export const clockMinutes = (time?: string): number | null => {
  const m = time?.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  const rawH = Number(m[1]);
  const mins = Number(m[2]);
  const half = m[3]?.toUpperCase();
  if (mins > 59 || (half ? rawH < 1 || rawH > 12 : rawH > 23)) return null;
  const hours = half ? (rawH % 12) + (half === 'PM' ? 12 : 0) : rawH;
  return hours * 60 + mins;
};

const slotLength = (slot: RoutineSlot): number => {
  const start = clockMinutes(slot.start);
  const end = clockMinutes(slot.end);
  return start === null || end === null ? 0 : (end - start + 1440) % 1440;
};

export const orderPlanDays = (days: DayPlanData[]): DayPlanData[] =>
  [...days].sort((a, b) => {
    if (a.date || b.date) return (a.date || '9999').localeCompare(b.date || '9999');
    return WEEK.indexOf(a.key) - WEEK.indexOf(b.key);
  });

export const isToday = (day: DayPlanData, todayISO: string): boolean =>
  day.date ? day.date === todayISO : day.key === getDayKeyForCalendarDate(todayISO);

export const startDayIndex = (days: DayPlanData[], todayISO: string): number =>
  Math.max(0, days.findIndex((d) => isToday(d, todayISO)));

export const studyMinutes = (day: DayPlanData): number =>
  day.slots.filter((s) => STUDY.has(s.category)).reduce((sum, s) => sum + slotLength(s), 0);

export const formatMinutes = (total: number): string => {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ') || '0m';
};

export const currentSlotIndex = (slots: RoutineSlot[], nowMinutes: number): number =>
  slots.findIndex((slot) => {
    const start = clockMinutes(slot.start);
    return start !== null && (nowMinutes - start + 1440) % 1440 < slotLength(slot);
  });

export const formatDayText = (day: DayPlanData): string =>
  [
    day.primaryFocus ? `${day.label} · ${day.primaryFocus}` : day.label,
    ...day.slots.map((s) => `${s.start}${s.end ? ` – ${s.end}` : ''}  ${s.title}`),
  ].join('\n');
