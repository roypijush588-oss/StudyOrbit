// Pure deterministic routine & memory-conflict validator shared by client and server.
// Zero browser or Node-specific imports.

export interface ValidatableSlot {
  id?: string;
  start: string;
  end?: string;
  title: string;
  meta?: string;
  category?: string;
}

export interface ValidatableDay {
  key: string;
  date?: string;
  label?: string;
  slots: ValidatableSlot[];
}

export interface ValidationIssue {
  code:
    | 'INVALID_TIME'
    | 'OVERLAP'
    | 'BEFORE_WAKE_TIME'
    | 'AFTER_BED_TIME'
    | 'CONFLICTS_WITH_SCHOOL'
    | 'CONFLICTS_WITH_TUITION'
    | 'GENERIC_TITLE'
    | 'LONG_STUDY_BLOCK'
    | 'MISSING_SLOTS';
  severity: 'error' | 'warning';
  message: string;
  slotTitle?: string;
}

export interface DayValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  issues: ValidationIssue[];
}

const BENGALI_DIGITS = '০১২৩৪৫৬৭৮৯';
const DEVANAGARI_DIGITS = '०१२३४५६७८९';

function normDigits(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const bn = BENGALI_DIGITS.indexOf(ch);
    if (bn !== -1) {
      out += String(bn);
      continue;
    }
    const hi = DEVANAGARI_DIGITS.indexOf(ch);
    if (hi !== -1) {
      out += String(hi);
      continue;
    }
    out += ch;
  }
  return out;
}

export function parseClockMinutes(time: string | undefined): number | null {
  if (!time) return null;
  const cleaned = normDigits(time).trim();
  const m = cleaned.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) {
    const mShort = cleaned.match(/^(\d{1,2})\s*(AM|PM)$/i);
    if (!mShort) return null;
    const h = Number(mShort[1]);
    const mer = mShort[2].toUpperCase();
    if (h < 1 || h > 12) return null;
    return ((h % 12) + (mer === 'PM' ? 12 : 0)) * 60;
  }
  const meridiem = m[3]?.toUpperCase();
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (minutes > 59 || (meridiem ? hours < 1 || hours > 12 : hours > 23)) return null;
  if (meridiem) hours = (hours % 12) + (meridiem === 'PM' ? 12 : 0);
  return hours * 60 + minutes;
}

export function parseTimeRangeMinutes(raw: string | undefined): { start: number; end: number } | null {
  if (!raw) return null;
  const cleaned = normDigits(raw).trim();
  const m = cleaned.match(
    /(\d{1,2}(?::\d{2})?\s*(?:AM|PM)?)\s*(?:–|-|to|থেকে)\s*(\d{1,2}(?::\d{2})?\s*(?:AM|PM)?)/i
  );
  if (!m) return null;
  let startStr = m[1].trim();
  let endStr = m[2].trim();
  const endMer = endStr.match(/(AM|PM)$/i)?.[1];
  const startMer = startStr.match(/(AM|PM)$/i)?.[1];
  if (!startMer && endMer) {
    startStr = `${startStr} ${endMer}`;
  } else if (startMer && !endMer) {
    endStr = `${endStr} ${startMer}`;
  }
  const start = parseClockMinutes(startStr);
  const end = parseClockMinutes(endStr);
  if (start === null || end === null || start === end) return null;
  return { start, end };
}

function parseHoursValue(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = normDigits(raw).match(/(\d{1,2}(?:\.\d)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n <= 20 ? n : null;
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const norm = (s: number, e: number): Array<[number, number]> => {
    if (e > s) return [[s, e]];
    // Crosses midnight
    return [[s, 1440], [0, e]];
  };
  for (const [as, ae] of norm(aStart, aEnd)) {
    for (const [bs, be] of norm(bStart, bEnd)) {
      if (as < be && bs < ae) return true;
    }
  }
  return false;
}

const STUDY_LIKE_CATEGORIES = new Set(['study', 'prep', 'recall', 'error']);

const GENERIC_TITLES = new Set([
  'study',
  'studying',
  'study session',
  'self study',
  'self-study',
  'read',
  'reading',
  'revision',
  'revise',
  'practice',
  'পড়া',
  'পড়া',
  'পড়াশোনা',
  'পড়াশোনা',
  'রিভিশন',
]);

function isGenericTitle(title: string): boolean {
  const clean = title.trim().toLowerCase().replace(/[.:!?,]+$/g, '').trim();
  return GENERIC_TITLES.has(clean);
}

/**
 * Checks confirmed student memory entries for impossible/conflicting commitments
 * so the AI explains the conflict and asks for clarification instead of guessing.
 */
export function detectMemoryConflicts(memory: Record<string, string>): string[] {
  const conflicts: string[] = [];
  const school = parseTimeRangeMinutes(memory.school_time);
  const tuition = parseTimeRangeMinutes(memory.tuition_time);
  if (school && tuition && rangesOverlap(school.start, school.end, tuition.start, tuition.end)) {
    conflicts.push(
      `School time (${memory.school_time}) overlaps with tuition time (${memory.tuition_time}).`
    );
  }

  const wake = parseClockMinutes(memory.wake_time);
  const bed = parseClockMinutes(memory.bed_time);
  const totalSleep = parseHoursValue(memory.total_sleep);
  if (wake !== null && bed !== null && totalSleep !== null) {
    const nightHours = ((wake - bed + 1440) % 1440) / 60;
    const napRaw = memory.day_nap || '';
    let napHours = 0;
    const napMin = normDigits(napRaw).match(/(\d{1,3})\s*min/i);
    const napHr = normDigits(napRaw).match(/(\d(?:\.\d)?)\s*h/i);
    if (napMin) napHours = Number(napMin[1]) / 60;
    else if (napHr) napHours = Number(napHr[1]);
    const actualSleep = nightHours + napHours;
    if (Math.abs(actualSleep - totalSleep) > 1.0 && nightHours < 14) {
      conflicts.push(
        `Wake time (${memory.wake_time}) and bedtime (${memory.bed_time}) give ~${actualSleep.toFixed(1)} h sleep, which conflicts with confirmed total sleep (${memory.total_sleep}).`
      );
    }
  }

  return conflicts;
}

/**
 * Deterministically validates a proposed routine day against confirmed student memory
 * (wake time, bed time, school/tuition windows), overlaps, generic titles, and block lengths.
 */
export function validateRoutineDay(
  day: ValidatableDay,
  memory: Record<string, string> = {}
): DayValidationResult {
  const issues: ValidationIssue[] = [];
  if (!day || !Array.isArray(day.slots) || day.slots.length === 0) {
    issues.push({
      code: 'MISSING_SLOTS',
      severity: 'error',
      message: `${day?.label || day?.key || 'Day'} has no scheduled blocks.`,
    });
    return {
      valid: false,
      errors: issues.map((i) => i.message),
      warnings: [],
      issues,
    };
  }

  const confirmedWake = parseClockMinutes(memory.wake_time);
  const confirmedBed = parseClockMinutes(memory.bed_time);
  const schoolRange = parseTimeRangeMinutes(memory.school_time);
  const tuitionRange = parseTimeRangeMinutes(memory.tuition_time);
  const dayStartRef = confirmedWake !== null ? (confirmedWake - 60 + 1440) % 1440 : 3 * 60;
  const toPos = (mins: number) => (mins - dayStartRef + 1440) % 1440;

  const parsedSlots = day.slots.map((s) => {
    const start = parseClockMinutes(s.start);
    const end = parseClockMinutes(s.end);
    return { slot: s, start, end };
  });

  // 1. Validate clock times and chronological overlaps
  for (let i = 0; i < parsedSlots.length; i++) {
    const { slot, start, end } = parsedSlots[i];
    const cat = (slot.category || 'study').toLowerCase();

    if (start === null) {
      issues.push({
        code: 'INVALID_TIME',
        severity: 'error',
        message: `Unreadable start time "${slot.start}" for "${slot.title}".`,
        slotTitle: slot.title,
      });
      continue;
    }

    if (slot.end && end === null) {
      issues.push({
        code: 'INVALID_TIME',
        severity: 'warning',
        message: `Unreadable end time "${slot.end}" for "${slot.title}".`,
        slotTitle: slot.title,
      });
    }

    // 2. Wake-time guard: never place study/prep/recall/error before confirmed wake time
    if (confirmedWake !== null && STUDY_LIKE_CATEGORIES.has(cat)) {
      const startFromWake = (start - confirmedWake + 1440) % 1440;
      // Treat 0..180 min before wake (e.g. 3:00 AM when wake is 4:00 AM) as a wake violation.
      if (startFromWake >= 1440 - 180) {
        issues.push({
          code: 'BEFORE_WAKE_TIME',
          severity: 'error',
          message: `"${slot.title}" starts at ${slot.start}, before your confirmed wake-up time (${memory.wake_time}).`,
          slotTitle: slot.title,
        });
      }
    }

    // 3. Bedtime guard (only when bedtime is an evening/late-night time)
    if (confirmedBed !== null && end !== null && STUDY_LIKE_CATEGORIES.has(cat)) {
      const bedPos = toPos(confirmedBed);
      const endPos = toPos(end);
      if (bedPos > 180 && endPos > bedPos + 15) {
        issues.push({
          code: 'AFTER_BED_TIME',
          severity: 'warning',
          message: `"${slot.title}" ends at ${slot.end}, after your confirmed bedtime (${memory.bed_time}).`,
          slotTitle: slot.title,
        });
      }
    }

    // 4. School / tuition overlap guard for self-study blocks
    if (end !== null && STUDY_LIKE_CATEGORIES.has(cat)) {
      const isSchoolTitle = /school|স্কুল/i.test(slot.title);
      const isTuitionTitle = /tuition|coaching|টিউশন|কোচিং/i.test(slot.title);
      if (schoolRange && !isSchoolTitle && rangesOverlap(start, end, schoolRange.start, schoolRange.end)) {
        issues.push({
          code: 'CONFLICTS_WITH_SCHOOL',
          severity: 'error',
          message: `"${slot.title}" (${slot.start}–${slot.end}) overlaps with your school hours (${memory.school_time}).`,
          slotTitle: slot.title,
        });
      }
      if (tuitionRange && !isTuitionTitle && rangesOverlap(start, end, tuitionRange.start, tuitionRange.end)) {
        issues.push({
          code: 'CONFLICTS_WITH_TUITION',
          severity: 'error',
          message: `"${slot.title}" (${slot.start}–${slot.end}) overlaps with your tuition hours (${memory.tuition_time}).`,
          slotTitle: slot.title,
        });
      }
    }

    // 5. Generic title warning
    if (STUDY_LIKE_CATEGORIES.has(cat) && isGenericTitle(slot.title)) {
      issues.push({
        code: 'GENERIC_TITLE',
        severity: 'warning',
        message: `Generic block title "${slot.title}" lacks a specific subject or chapter.`,
        slotTitle: slot.title,
      });
    }

    // 6. Unbroken long study block warning (> 120 min)
    if (end !== null && STUDY_LIKE_CATEGORIES.has(cat)) {
      const durationMin = (end - start + 1440) % 1440;
      if (durationMin > 120 && durationMin < 720) {
        issues.push({
          code: 'LONG_STUDY_BLOCK',
          severity: 'warning',
          message: `"${slot.title}" runs ${durationMin} min continuously; consider splitting with a short break.`,
          slotTitle: slot.title,
        });
      }
    }

    // 7. Overlap with next slot
    if (i < parsedSlots.length - 1) {
      const next = parsedSlots[i + 1];
      if (next.start !== null && end !== null) {
        const curEndPos = toPos(end);
        const curStartPos = toPos(start);
        const nextStartPos = toPos(next.start);
        if (curEndPos > curStartPos && curEndPos > nextStartPos) {
          issues.push({
            code: 'OVERLAP',
            severity: 'error',
            message: `"${slot.title}" (${slot.start}–${slot.end}) overlaps with "${next.slot.title}" (${next.slot.start}).`,
            slotTitle: slot.title,
          });
        }
      }
    }
  }

  const errors = issues.filter((i) => i.severity === 'error').map((i) => i.message);
  const warnings = issues.filter((i) => i.severity === 'warning').map((i) => i.message);
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    issues,
  };
}
