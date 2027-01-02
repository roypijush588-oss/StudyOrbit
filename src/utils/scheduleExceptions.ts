import type { DayKey, DayPlanData } from '../data/studySystem';
import { getISOWeekday, parseISODateParts } from './weeklyCycle';

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ISO_DAY_TO_KEY: Record<number, DayKey> = {
  1: 'monday',
  2: 'tuesday',
  3: 'wednesday',
  4: 'thursday',
  5: 'friday',
  6: 'saturday',
  7: 'sunday',
};

const DAY_KEY_META: Record<DayKey, { shortLabel: string; label: string }> = {
  monday: { shortLabel: 'Mon', label: 'Monday' },
  tuesday: { shortLabel: 'Tue', label: 'Tuesday' },
  wednesday: { shortLabel: 'Wed', label: 'Wednesday' },
  thursday: { shortLabel: 'Thu', label: 'Thursday' },
  friday: { shortLabel: 'Fri', label: 'Friday' },
  saturday: { shortLabel: 'Sat', label: 'Saturday' },
  sunday: { shortLabel: 'Sun', label: 'Sunday' },
};

export interface ResolvedDaySchedule {
  plan: DayPlanData;
  isException: boolean;
  exceptionDate?: string;
}

export function isBlockedExceptionKey(key: string): boolean {
  return BLOCKED_KEYS.has(key);
}

export function isValidExceptionDate(iso?: string): iso is string {
  if (typeof iso !== 'string') return false;
  const trimmed = iso.trim();
  if (isBlockedExceptionKey(trimmed)) return false;
  return parseISODateParts(trimmed) !== null;
}

/**
 * Computes the weekday DayKey using pure UTC calendar arithmetic so DST and
 * local timezone offsets never shift a calendar date to the wrong weekday.
 */
export function getDayKeyForCalendarDate(iso: string): DayKey {
  if (!isValidExceptionDate(iso)) return 'monday';
  return ISO_DAY_TO_KEY[getISOWeekday(iso.trim())] || 'monday';
}

/**
 * Loads the effective schedule for an exact calendar date:
 * 1. First checks if an active one-off exception exists for that exact YYYY-MM-DD date.
 * 2. Otherwise falls back to the recurring weekly template for that date's weekday.
 */
export function resolveScheduleForDate(
  dateISO: string,
  weeklySystem: Record<DayKey, DayPlanData>,
  scheduleExceptions?: Readonly<Record<string, DayPlanData>>
): ResolvedDaySchedule {
  const normalizedDate = typeof dateISO === 'string' ? dateISO.trim() : '';
  const hasValidDate = isValidExceptionDate(normalizedDate);
  const fallbackKey = hasValidDate ? getDayKeyForCalendarDate(normalizedDate) : 'monday';

  if (
    hasValidDate &&
    scheduleExceptions &&
    !isBlockedExceptionKey(normalizedDate) &&
    Object.prototype.hasOwnProperty.call(scheduleExceptions, normalizedDate)
  ) {
    const exception = scheduleExceptions[normalizedDate];
    if (exception && Array.isArray(exception.slots) && exception.slots.length > 0) {
      const meta = DAY_KEY_META[fallbackKey];
      return {
        plan: {
          ...exception,
          key: fallbackKey,
          date: normalizedDate,
          shortLabel: exception.shortLabel || meta.shortLabel,
          label: exception.label || meta.label,
        },
        isException: true,
        exceptionDate: normalizedDate,
      };
    }
  }

  return {
    plan: weeklySystem[fallbackKey],
    isException: false,
  };
}

export interface ApplyResult {
  ok: boolean;
  appliedKeys: string[];
  appliedRecurringCount: number;
  appliedExceptionCount: number;
  addedTaskCount: number;
  skippedCount: number;
  secondaryAdded?: boolean;
  error?: string;
}

/**
 * Applies incoming routine updates while strictly isolating one-off date exceptions
 * (`day.date` present) from the recurring weekly template (`day.date` omitted).
 * Never mutates either input map.
 */
export function applyRoutineUpdates(
  weeklySystem: Partial<Record<DayKey, DayPlanData>> | undefined,
  scheduleExceptions: Readonly<Record<string, DayPlanData>> | undefined,
  updates: readonly DayPlanData[]
): {
  customWeeklySystem: Partial<Record<DayKey, DayPlanData>>;
  scheduleExceptions: Record<string, DayPlanData>;
  appliedRecurring: DayPlanData[];
  appliedExceptions: DayPlanData[];
  rejectedCount: number;
} {
  const nextWeekly: Partial<Record<DayKey, DayPlanData>> = { ...(weeklySystem || {}) };
  const nextExceptions: Record<string, DayPlanData> = { ...(scheduleExceptions || {}) };
  const appliedRecurring: DayPlanData[] = [];
  const appliedExceptions: DayPlanData[] = [];
  let rejectedCount = 0;

  for (const rawDay of updates) {
    if (!rawDay || !Array.isArray(rawDay.slots) || rawDay.slots.length === 0) {
      rejectedCount += 1;
      continue;
    }
    const validSlots = rawDay.slots.filter(
      (s) =>
        s &&
        typeof s.start === 'string' &&
        s.start.trim().length > 0 &&
        typeof s.title === 'string' &&
        s.title.trim().length > 0
    );
    if (validSlots.length === 0) {
      rejectedCount += 1;
      continue;
    }

    if (rawDay.date !== undefined) {
      // Explicit date field MUST be a valid calendar date; never fall back to mutating the weekly template.
      if (!isValidExceptionDate(rawDay.date)) {
        rejectedCount += 1;
        continue;
      }
      const date = rawDay.date.trim();
      const key = getDayKeyForCalendarDate(date);
      const meta = DAY_KEY_META[key];
      const normalized: DayPlanData = {
        ...rawDay,
        key,
        date,
        shortLabel: meta.shortLabel,
        label: meta.label,
        slots: validSlots,
      };
      nextExceptions[date] = normalized;
      appliedExceptions.push(normalized);
      continue;
    }

    if (!(rawDay.key in DAY_KEY_META)) {
      rejectedCount += 1;
      continue;
    }
    const cleanRecurring: DayPlanData = { ...rawDay, slots: validSlots };
    delete cleanRecurring.date;
    nextWeekly[cleanRecurring.key] = cleanRecurring;
    appliedRecurring.push(cleanRecurring);
  }

  return {
    customWeeklySystem: nextWeekly,
    scheduleExceptions: nextExceptions,
    appliedRecurring,
    appliedExceptions,
    rejectedCount,
  };
}

/**
 * Removes a single one-off date exception without altering the recurring weekly template.
 */
export function removeDateException(
  scheduleExceptions: Readonly<Record<string, DayPlanData>> | undefined,
  dateISO: string
): Record<string, DayPlanData> {
  const next: Record<string, DayPlanData> = {};
  if (!scheduleExceptions) return next;
  const target = dateISO.trim();
  for (const [k, v] of Object.entries(scheduleExceptions)) {
    if (isBlockedExceptionKey(k) || k === target) continue;
    next[k] = v;
  }
  return next;
}

export function getSortedExceptionDates(
  scheduleExceptions: Readonly<Record<string, DayPlanData>> | undefined
): string[] {
  if (!scheduleExceptions) return [];
  return Object.keys(scheduleExceptions)
    .filter((k) => isValidExceptionDate(k) && (scheduleExceptions[k]?.slots?.length ?? 0) > 0)
    .sort((a, b) => a.localeCompare(b));
}

export function getRoutineProposalKey(day: Pick<DayPlanData, 'key' | 'date'>): string {
  return isValidExceptionDate(day.date) ? `date:${day.date.trim()}` : day.key;
}

export function isRoutineProposalApplied(
  appliedKeys: readonly string[] | undefined,
  day: Pick<DayPlanData, 'key' | 'date'>
): boolean {
  if (!appliedKeys || appliedKeys.length === 0) return false;
  return appliedKeys.includes(getRoutineProposalKey(day));
}
