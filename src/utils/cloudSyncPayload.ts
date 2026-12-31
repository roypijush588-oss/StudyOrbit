import type { DayKey, DayPlanData, ExamItem, PhaseInfo, RoutineSlot } from '../data/studySystem';
import type { ChatMemory, ChatSession, StoredMessage } from './chatStore';
import { getDayKeyForCalendarDate, isValidExceptionDate } from './scheduleExceptions';
import type { AppState, FocusSession, SecondaryExam, StudyTask } from './storage';
import { sanitizeAlarmSoundId } from './alarmSounds';

export const VALID_DAY_KEYS = new Set<DayKey>([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
]);

export const VALID_SLOT_CATEGORIES = new Set<string>([
  'routine',
  'study',
  'break',
  'tuition',
  'health',
  'recall',
  'error',
  'prep',
]);

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const ID_SAFE_RE = /^[a-zA-Z0-9_\-]+$/;

export const MAX_TASKS = 300;
export const MAX_SESSIONS = 300;
export const MAX_EXCEPTIONS = 120;
export const MAX_MEMORY = 30;
export const MAX_CHECKS = 120;
export const MAX_SLOTS_PER_DAY = 30;
export const MAX_CHECK_SLOTS = 40;
export const MAX_EXAM_CHECKLIST = 120;
export const MAX_CUSTOM_EXAMS = 24;
export const MAX_CUSTOM_PHASES = 10;
export const MAX_SECONDARY_EXAMS = 40;
export const MAX_CHAT_SESSIONS = 30;
export const MAX_CHAT_MESSAGES = 60;
export const MAX_CHAT_MSG_CHARS = 4000;

export const clampStr = (val: unknown, maxLen: number, fallback = ''): string => {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
};

export const toSafeId = (raw: string, maxLen = 128): string => {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '');
  const base = cleaned || 'item';
  return base.slice(0, maxLen);
};

export const toSafeMemoryKey = (rawKey: string): string => {
  const cleaned = rawKey.trim().replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 64);
};

export const toSafeCheckKey = (localKey: string): {
  docId: string;
  date: string;
  dayKey: DayKey;
} | null => {
  const sepIdx = localKey.indexOf(':');
  if (sepIdx <= 0) return null;
  const date = localKey.slice(0, sepIdx).trim();
  const rawDay = localKey.slice(sepIdx + 1).trim().toLowerCase() as DayKey;
  if (!DATE_RE.test(date) || !VALID_DAY_KEYS.has(rawDay)) return null;
  return {
    docId: `${date}_${rawDay}`,
    date,
    dayKey: rawDay,
  };
};

export const fromCheckDocKey = (date: string, dayKey: string): string => `${date}:${dayKey}`;

// Deterministic dual 32-bit FNV-1a hex hash for stable immutable session IDs & diff digests.
export const hashStringHex = (seed: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
};

export const payloadDigest = (payload: unknown): string => hashStringHex(JSON.stringify(payload));

export const sessionDocId = (session: FocusSession): string =>
  `s_${hashStringHex(`${session.date}|${session.at}|${session.subject}|${session.minutes}|${session.topic}`)}`;

export const taskDocId = (task: StudyTask): string => {
  const num = Math.max(1, Math.min(9999999999999, Math.round(task.id)));
  return `t_${num}`;
};

export interface PreferencesPayload {
  ownerId: string;
  reminderTime: string;
  dailyReminderEnabled: boolean;
  motivationalNotificationsEnabled: boolean;
  alarmSoundId: string;
  examStartDate: string;
  examName: string;
}

export function buildPreferencesPayload(ownerId: string, state: AppState): PreferencesPayload {
  const reminderTime = TIME_RE.test(state.reminderTime) ? state.reminderTime : '19:00';
  const alarmSoundId = clampStr(sanitizeAlarmSoundId(state.alarmSoundId), 64, 'classic_chime') || 'classic_chime';
  const rawExamDate = clampStr(state.examStartDate, 10, '');
  const examStartDate = DATE_RE.test(rawExamDate) && isValidExceptionDate(rawExamDate) ? rawExamDate : '';
  return {
    ownerId,
    reminderTime,
    dailyReminderEnabled: state.dailyReminderEnabled !== false,
    motivationalNotificationsEnabled: state.motivationalNotificationsEnabled !== false,
    alarmSoundId,
    examStartDate,
    examName: clampStr(state.examName, 60, ''),
  };
}

export interface ExamDataPayload {
  ownerId: string;
  examChecklist: Record<string, boolean>;
  customExams: ExamItem[];
  customPhases: PhaseInfo[];
  secondaryExams: SecondaryExam[];
}

export function buildExamDataPayload(ownerId: string, state: AppState): ExamDataPayload {
  const examChecklist: Record<string, boolean> = {};
  let checkCount = 0;
  for (const [key, val] of Object.entries(state.examChecklist || {})) {
    if (checkCount >= MAX_EXAM_CHECKLIST) break;
    if (typeof val !== 'boolean') continue;
    const safeKey = clampStr(key, 120);
    if (!safeKey) continue;
    examChecklist[safeKey] = val;
    checkCount += 1;
  }

  const customExams: ExamItem[] = (state.customExams || [])
    .filter((item) => item && DATE_RE.test(item.date) && isValidExceptionDate(item.date) && item.subject.trim())
    .slice(0, MAX_CUSTOM_EXAMS)
    .map((item) => ({
      date: item.date.trim(),
      day: clampStr(item.day, 20, ''),
      subject: clampStr(item.subject, 80, 'Exam'),
    }));

  const customPhases: PhaseInfo[] = (state.customPhases || [])
    .filter((item) => item && typeof item.title === 'string' && item.title.trim())
    .slice(0, MAX_CUSTOM_PHASES)
    .map((item, idx) => ({
      phase: typeof item.phase === 'number' && Number.isFinite(item.phase) ? Math.round(item.phase) : idx + 1,
      period: clampStr(item.period, 60, ''),
      title: clampStr(item.title, 80, 'Phase'),
      mission: clampStr(item.mission, 140, ''),
      tagline: clampStr(item.tagline, 180, ''),
      bullets: Array.isArray(item.bullets)
        ? item.bullets
            .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
            .slice(0, 8)
            .map((b) => b.trim().slice(0, 180))
        : [],
    }));

  const secondaryExams: SecondaryExam[] = (state.secondaryExams || [])
    .filter((item) => item && item.title.trim() && DATE_RE.test(item.date) && isValidExceptionDate(item.date))
    .slice(0, MAX_SECONDARY_EXAMS)
    .map((item, idx) => {
      const syllabus = clampStr(item.syllabus, 200);
      const marks =
        typeof item.marks === 'number' && Number.isFinite(item.marks) && item.marks > 0
          ? Math.min(1000, Math.round(item.marks))
          : undefined;
      const papers = Array.isArray(item.papers)
        ? item.papers
            .filter((p) => p && DATE_RE.test(p.date) && isValidExceptionDate(p.date) && p.subject.trim())
            .slice(0, MAX_CUSTOM_EXAMS)
            .map((p) => ({
              date: p.date.trim(),
              day: clampStr(p.day, 20, ''),
              subject: clampStr(p.subject, 80, 'Exam'),
            }))
        : [];
      return {
        id: toSafeId(item.id || `sec_${idx + 1}`, 64),
        title: clampStr(item.title, 100, 'Exam'),
        date: item.date.trim(),
        subject: clampStr(item.subject, 60, 'Multiple'),
        ...(syllabus ? { syllabus } : {}),
        ...(marks ? { marks } : {}),
        source: item.source === 'ai' ? 'ai' : 'manual',
        ...(papers.length > 0 ? { papers } : {}),
      };
    });

  return {
    ownerId,
    examChecklist,
    customExams,
    customPhases,
    secondaryExams,
  };
}

export interface TaskPayload {
  ownerId: string;
  taskId: number;
  date: string;
  time?: string;
  subject: string;
  title: string;
  duration: number;
  done: boolean;
}

export function buildTaskPayload(ownerId: string, task: StudyTask): TaskPayload | null {
  const date = clampStr(task.date, 10);
  const title = clampStr(task.title, 180);
  if (!DATE_RE.test(date) || !title) return null;
  const taskId = Number.isFinite(task.id) ? Math.round(task.id) : 0;
  if (taskId <= 0 || taskId > 9999999999999) return null;
  const subject = clampStr(task.subject, 60, 'Other') || 'Other';
  const duration = Math.max(1, Math.min(1440, Math.round(Number(task.duration) || 25)));
  const rawTime = clampStr(task.time, 5);
  const time = rawTime && TIME_RE.test(rawTime) ? rawTime : undefined;
  return {
    ownerId,
    taskId,
    date,
    ...(time ? { time } : {}),
    subject,
    title,
    duration,
    done: Boolean(task.done),
  };
}

export interface SessionPayload {
  ownerId: string;
  date: string;
  minutes: number;
  subject: string;
  topic: string;
  at: string;
}

export function buildSessionPayload(ownerId: string, session: FocusSession): SessionPayload | null {
  const date = clampStr(session.date, 10);
  if (!DATE_RE.test(date)) return null;
  const minutes = Math.round(Number(session.minutes) || 0);
  if (minutes <= 0 || minutes > 1440) return null;
  const subject = clampStr(session.subject, 60, 'Other') || 'Other';
  const topic = clampStr(session.topic, 180, '');
  let at = clampStr(session.at, 40, '');
  if (at.length < 10) at = `${date}T12:00:00.000Z`;
  return {
    ownerId,
    date,
    minutes,
    subject,
    topic,
    at,
  };
}

const sanitizeSlotMap = (slot: RoutineSlot, fallbackId: string): Record<string, string> => {
  const category = VALID_SLOT_CATEGORIES.has(slot.category) ? slot.category : 'study';
  const out: Record<string, string> = {
    id: clampStr(slot.id, 48, fallbackId) || fallbackId,
    start: clampStr(slot.start, 32, '08:00') || '08:00',
    title: clampStr(slot.title, 180, 'Study') || 'Study',
    meta: clampStr(slot.meta, 100, 'Scheduled') || 'Scheduled',
    category,
  };
  const end = clampStr(slot.end, 32);
  if (end) out.end = end;
  return out;
};

export interface RoutineDayPayload {
  ownerId: string;
  key: DayKey;
  shortLabel: string;
  label: string;
  subtitle: string;
  primaryFocus: string;
  selfStudyTarget: string;
  specialRuleTitle?: string;
  specialRuleText: string;
  tuitionSummary: string;
  slots: Record<string, string>[];
}

export function buildRoutineDayPayload(
  ownerId: string,
  dayKey: DayKey,
  plan: DayPlanData
): RoutineDayPayload | null {
  if (!VALID_DAY_KEYS.has(dayKey) || !Array.isArray(plan.slots)) return null;
  const slots = plan.slots
    .slice(0, MAX_SLOTS_PER_DAY)
    .map((s, idx) => sanitizeSlotMap(s, `${dayKey.slice(0, 3)}-${idx + 1}`));
  const specialRuleTitle = clampStr(plan.specialRuleTitle, 100);
  return {
    ownerId,
    key: dayKey,
    shortLabel: clampStr(plan.shortLabel, 12, dayKey.slice(0, 3)),
    label: clampStr(plan.label, 20, dayKey),
    subtitle: clampStr(plan.subtitle, 80, ''),
    primaryFocus: clampStr(plan.primaryFocus, 160, ''),
    selfStudyTarget: clampStr(plan.selfStudyTarget, 40, ''),
    ...(specialRuleTitle ? { specialRuleTitle } : {}),
    specialRuleText: clampStr(plan.specialRuleText, 240, ''),
    tuitionSummary: clampStr(plan.tuitionSummary, 160, ''),
    slots,
  };
}

export interface ScheduleExceptionPayload extends RoutineDayPayload {
  date: string;
}

export function buildScheduleExceptionPayload(
  ownerId: string,
  dateISO: string,
  plan: DayPlanData
): ScheduleExceptionPayload | null {
  if (!isValidExceptionDate(dateISO)) return null;
  const derivedKey = getDayKeyForCalendarDate(dateISO);
  const base = buildRoutineDayPayload(ownerId, derivedKey, plan);
  if (!base) return null;
  return {
    ...base,
    date: dateISO,
  };
}

export interface MemoryEntryPayload {
  ownerId: string;
  key: string;
  value: string;
}

export function buildMemoryEntryPayload(
  ownerId: string,
  rawKey: string,
  rawValue: string
): MemoryEntryPayload | null {
  const key = toSafeMemoryKey(rawKey);
  const value = clampStr(rawValue, 200);
  if (!key || !ID_SAFE_RE.test(key) || !value) return null;
  return { ownerId, key, value };
}

export interface RoutineCheckPayload {
  ownerId: string;
  docId: string;
  date: string;
  dayKey: DayKey;
  slots: Record<string, boolean>;
}

export function buildRoutineCheckPayload(
  ownerId: string,
  localKey: string,
  rawSlots: Record<string, boolean>
): RoutineCheckPayload | null {
  const parsed = toSafeCheckKey(localKey);
  if (!parsed) return null;
  const slots: Record<string, boolean> = {};
  let count = 0;
  for (const [slotId, val] of Object.entries(rawSlots)) {
    if (count >= MAX_CHECK_SLOTS) break;
    if (typeof val !== 'boolean') continue;
    const safeSlot = clampStr(slotId, 64);
    if (!safeSlot) continue;
    slots[safeSlot] = val;
    count += 1;
  }
  return {
    ownerId,
    docId: parsed.docId,
    date: parsed.date,
    dayKey: parsed.dayKey,
    slots,
  };
}

export interface ChatSessionPayload {
  ownerId: string;
  sessionId: string;
  title: string;
  topic?: string;
  updatedAtMs: number;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    text: string;
    createdAt: number;
  }>;
}

export function buildChatSessionPayload<M extends StoredMessage>(
  ownerId: string,
  session: ChatSession<M>
): ChatSessionPayload | null {
  if (!session || !Array.isArray(session.messages) || session.messages.length === 0) return null;
  const sessionId = toSafeId(session.id || '', 128);
  if (!sessionId || !ID_SAFE_RE.test(sessionId)) return null;

  const messages = session.messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
    .slice(-MAX_CHAT_MESSAGES)
    .map((m, idx) => ({
      id: toSafeId(m.id || `m_${idx + 1}`, 64),
      role: m.role,
      text: m.text.slice(0, MAX_CHAT_MSG_CHARS),
      createdAt:
        typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) && m.createdAt > 0
          ? Math.round(m.createdAt)
          : Date.now(),
    }));

  if (messages.length === 0) return null;
  const title = clampStr(session.title, 80, 'New chat') || 'New chat';
  const topic = clampStr(session.topic, 80);
  const updatedAtMs =
    typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) && session.updatedAt > 0
      ? Math.round(session.updatedAt)
      : messages[messages.length - 1].createdAt;

  return {
    ownerId,
    sessionId,
    title,
    ...(topic ? { topic } : {}),
    updatedAtMs,
    messages,
  };
}

export function computeSyncFingerprint(
  state: AppState,
  memory: ChatMemory,
  chatSessions: ChatSession<StoredMessage>[] = []
): string {
  const compact = {
    reminderTime: state.reminderTime,
    dailyReminderEnabled: state.dailyReminderEnabled !== false,
    motivationalNotificationsEnabled: state.motivationalNotificationsEnabled !== false,
    alarmSoundId: state.alarmSoundId || 'classic_chime',
    examStartDate: state.examStartDate || '',
    examName: state.examName || '',
    examChecklist: state.examChecklist || {},
    customExams: state.customExams || [],
    customPhases: state.customPhases || [],
    secondaryExams: state.secondaryExams || [],
    tasks: state.tasks.map((t) => [t.id, t.date, t.time || '', t.subject, t.title, t.duration, t.done ? 1 : 0]),
    sessions: state.sessions.map((s) => [s.date, s.minutes, s.subject, s.topic, s.at]),
    routineChecks: state.routineChecks,
    customWeeklySystem: state.customWeeklySystem || {},
    scheduleExceptions: state.scheduleExceptions || {},
    memory,
    chatSessions: chatSessions.slice(0, MAX_CHAT_SESSIONS).map((s) => [
      s.id,
      s.title,
      s.topic || '',
      s.updatedAt,
      s.messages.length,
      s.messages[s.messages.length - 1]?.id || '',
      s.messages[s.messages.length - 1]?.text.slice(0, 120) || '',
    ]),
  };
  return JSON.stringify(compact);
}

/**
 * Computes which document IDs should be created, updated, skipped, or deleted
 * safely. Deletions are strictly skipped when `collectionComplete` is false so
 * partial downloads or query caps can never wipe existing cloud records.
 */
export function planCollectionDiff(params: {
  activePayloads: Map<string, string>; // docId -> digest
  knownDigests: Map<string, string>; // docId -> digest from last pull/push
  collectionComplete: boolean;
  allowDeletes?: boolean;
}): {
  toCreate: string[];
  toUpdate: string[];
  toSkip: string[];
  toDelete: string[];
} {
  const toCreate: string[] = [];
  const toUpdate: string[] = [];
  const toSkip: string[] = [];
  const toDelete: string[] = [];

  for (const [id, digest] of params.activePayloads) {
    const prev = params.knownDigests.get(id);
    if (prev === undefined) {
      toCreate.push(id);
    } else if (prev !== digest) {
      toUpdate.push(id);
    } else {
      toSkip.push(id);
    }
  }

  if (params.collectionComplete && params.allowDeletes !== false) {
    for (const oldId of params.knownDigests.keys()) {
      if (!params.activePayloads.has(oldId)) {
        toDelete.push(oldId);
      }
    }
  }

  return { toCreate, toUpdate, toSkip, toDelete };
}
