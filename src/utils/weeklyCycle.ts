import type { FocusSession } from './storage';

const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const DAY_SHORT_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_WITH_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

export interface WeeklyDayBucket {
  date: string;
  /** ISO 8601 weekday index: 1 = Monday, ..., 7 = Sunday */
  dayIndex: number;
  label: string;
  shortName: string;
  minutes: number;
  sessionCount: number;
  isToday: boolean;
}

export interface WeeklyStudySummary {
  today: string;
  /** Monday of the active cycle (YYYY-MM-DD, day index 1) */
  weekStart: string;
  /** Sunday of the active cycle (YYYY-MM-DD, day index 7) */
  weekEnd: string;
  /** Exactly 7 buckets ordered Monday (index 1) through Sunday (index 7) */
  days: WeeklyDayBucket[];
  /** Sessions belonging to the active Monday–Sunday cycle */
  sessions: FocusSession[];
  /** Accumulated minutes strictly within [weekStart, weekEnd] */
  totalMinutes: number;
  /** Number of sessions strictly within [weekStart, weekEnd] */
  sessionCount: number;
  /** Historical minutes from sessions strictly before weekStart (archive preserved) */
  archivedMinutes: number;
}

export interface WeekBounds {
  weekStart: string;
  weekEnd: string;
  dates: string[];
}

export function parseISODateParts(iso: string): { y: number; m: number; d: number } | null {
  if (typeof iso !== 'string') return null;
  const match = ISO_DATE_RE.exec(iso.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return { y, m, d };
}

function formatUTCCalendarDate(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toISODateInTimeZone(date: Date, timeZone?: string): string {
  if (!timeZone) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (!year || !month || !day) {
      return toISODateInTimeZone(date);
    }
    return `${year}-${month}-${day}`;
  } catch {
    return toISODateInTimeZone(date);
  }
}

/**
 * Pure UTC calendar arithmetic avoids DST 23h/25h transitions and timezone drift.
 */
export function shiftCalendarDate(iso: string, deltaDays: number): string {
  const parts = parseISODateParts(iso);
  if (!parts) return iso;
  const dt = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + deltaDays));
  return formatUTCCalendarDate(dt);
}

/**
 * Returns ISO 8601 day index: Monday = 1, Tuesday = 2, ..., Sunday = 7.
 */
export function getISOWeekday(iso: string): number {
  const parts = parseISODateParts(iso);
  if (!parts) return 1;
  const jsDay = new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

/**
 * Computes the strict Monday (index 1) through Sunday (index 7) bounds for a given date.
 */
export function getWeekBounds(referenceISO: string): WeekBounds {
  const normalized = parseISODateParts(referenceISO)
    ? referenceISO.trim()
    : toISODateInTimeZone(new Date());
  const dayIndex = getISOWeekday(normalized);
  const weekStart = shiftCalendarDate(normalized, -(dayIndex - 1));
  const dates = Array.from({ length: 7 }, (_, i) => shiftCalendarDate(weekStart, i));
  return {
    weekStart,
    weekEnd: dates[6],
    dates,
  };
}

/**
 * Resolves a study session's calendar date in the target timezone (local by default).
 * Uses `session.at` when it is an explicit timezone-aware instant so sessions logged
 * near midnight align accurately across timezones, while preserving `session.date`
 * for legacy/imported records that carry the synthetic noon-UTC fallback timestamp.
 */
export function resolveSessionDate(
  session: Pick<FocusSession, 'date' | 'at'>,
  timeZone?: string
): string | null {
  const fallbackDate = typeof session.date === 'string' ? session.date.trim() : '';
  const hasValidDate = parseISODateParts(fallbackDate) !== null;
  const at = typeof session.at === 'string' ? session.at.trim() : '';

  const isSyntheticNoonFallback = hasValidDate && at === `${fallbackDate}T12:00:00.000Z`;
  if (!isSyntheticNoonFallback && at && ISO_TIMESTAMP_WITH_TZ_RE.test(at)) {
    const parsed = new Date(at);
    if (!Number.isNaN(parsed.getTime())) {
      return toISODateInTimeZone(parsed, timeZone);
    }
  }

  return hasValidDate ? fallbackDate : null;
}

/**
 * Aggregates study session durations strictly inside the Monday–Sunday weekly cycle
 * containing `referenceISO`, without mutating or discarding historical archive logs.
 */
export function getWeeklyStudySummary(
  sessions: readonly FocusSession[],
  referenceISO: string,
  timeZone?: string
): WeeklyStudySummary {
  const today = parseISODateParts(referenceISO)
    ? referenceISO.trim()
    : toISODateInTimeZone(new Date(), timeZone);
  const { weekStart, weekEnd, dates } = getWeekBounds(today);

  const days: WeeklyDayBucket[] = dates.map((date, idx) => ({
    date,
    dayIndex: idx + 1,
    label: DAY_LABELS[idx],
    shortName: DAY_SHORT_NAMES[idx],
    minutes: 0,
    sessionCount: 0,
    isToday: date === today,
  }));
  const dayByDate = new Map<string, WeeklyDayBucket>(days.map((d) => [d.date, d]));

  const currentWeekSessions: FocusSession[] = [];
  let totalMinutes = 0;
  let archivedMinutes = 0;

  for (const session of sessions) {
    if (!session || typeof session.minutes !== 'number' || !Number.isFinite(session.minutes)) {
      continue;
    }
    const mins = Math.round(session.minutes);
    if (mins <= 0) continue;

    const resolvedDate = resolveSessionDate(session, timeZone);
    if (!resolvedDate) continue;

    if (resolvedDate >= weekStart && resolvedDate <= weekEnd) {
      const bucket = dayByDate.get(resolvedDate);
      if (bucket) {
        bucket.minutes += mins;
        bucket.sessionCount += 1;
      }
      currentWeekSessions.push(session);
      totalMinutes += mins;
    } else if (resolvedDate < weekStart) {
      archivedMinutes += mins;
    }
  }

  return {
    today,
    weekStart,
    weekEnd,
    days,
    sessions: currentWeekSessions,
    totalMinutes,
    sessionCount: currentWeekSessions.length,
    archivedMinutes,
  };
}

/**
 * Formats a Monday–Sunday date range concisely (e.g. "7–13 Dec", "28 Sep – 4 Oct",
 * or "28 Dec 2026 – 3 Jan 2027").
 */
export function formatWeekRange(weekStart: string, weekEnd: string): string {
  const s = parseISODateParts(weekStart);
  const e = parseISODateParts(weekEnd);
  if (!s || !e) return '';
  const sMon = MONTH_SHORT_NAMES[s.m - 1];
  const eMon = MONTH_SHORT_NAMES[e.m - 1];
  if (s.y === e.y && s.m === e.m) {
    return `${s.d}–${e.d} ${sMon}`;
  }
  if (s.y === e.y) {
    return `${s.d} ${sMon} – ${e.d} ${eMon}`;
  }
  return `${s.d} ${sMon} ${s.y} – ${e.d} ${eMon} ${e.y}`;
}

/**
 * Computes milliseconds until the next local midnight (+100ms cushion) so the app
 * cleanly rolls over when a new day — and especially a new Monday — begins.
 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 100);
  return Math.max(1000, next.getTime() - now.getTime());
}
