import type { User } from 'firebase/auth';
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  where,
  writeBatch,
  type WriteBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { DayKey, DayPlanData, ExamItem, PhaseInfo, RoutineSlot, SlotCategory } from '../data/studySystem';
import type { ChatMemory, ChatSession, StoredMessage } from './chatStore';
import { getDayKeyForCalendarDate, isValidExceptionDate } from './scheduleExceptions';
import { createEmptyAppState, type AppState, type SecondaryExam } from './storage';
import { sanitizeAlarmSoundId } from './alarmSounds';
import {
  DATE_RE,
  MAX_CHAT_MESSAGES,
  MAX_CHAT_SESSIONS,
  MAX_CHECKS,
  MAX_CUSTOM_EXAMS,
  MAX_CUSTOM_PHASES,
  MAX_EXCEPTIONS,
  MAX_MEMORY,
  MAX_SECONDARY_EXAMS,
  MAX_SESSIONS,
  MAX_SLOTS_PER_DAY,
  MAX_TASKS,
  TIME_RE,
  VALID_DAY_KEYS,
  VALID_SLOT_CATEGORIES,
  buildChatSessionPayload,
  buildExamDataPayload,
  buildMemoryEntryPayload,
  buildPreferencesPayload,
  buildRoutineCheckPayload,
  buildRoutineDayPayload,
  buildScheduleExceptionPayload,
  buildSessionPayload,
  buildTaskPayload,
  clampStr,
  computeSyncFingerprint,
  fromCheckDocKey,
  payloadDigest,
  planCollectionDiff,
  sessionDocId,
  taskDocId,
} from './cloudSyncPayload';

export { computeSyncFingerprint };

const MAX_BATCH_OPS = 420;

export interface CloudSnapshotMeta {
  preferencesDigest: string | null;
  examDataDigest: string | null;
  tasks: Map<string, string>;
  sessions: Map<string, string>;
  routineTemplates: Map<string, string>;
  scheduleExceptions: Map<string, string>;
  memory: Map<string, string>;
  checks: Map<string, string>;
  chatSessions: Map<string, string>;
  complete: {
    tasks: boolean;
    sessions: boolean;
    routineTemplates: boolean;
    scheduleExceptions: boolean;
    memory: boolean;
    checks: boolean;
    chatSessions: boolean;
  };
}

export interface CloudPullResult {
  state: AppState;
  memory: ChatMemory;
  chatSessions: ChatSession<StoredMessage>[];
  meta: CloudSnapshotMeta;
}

const cloneMeta = (meta: CloudSnapshotMeta): CloudSnapshotMeta => ({
  preferencesDigest: meta.preferencesDigest,
  examDataDigest: meta.examDataDigest,
  tasks: new Map(meta.tasks),
  sessions: new Map(meta.sessions),
  routineTemplates: new Map(meta.routineTemplates),
  scheduleExceptions: new Map(meta.scheduleExceptions),
  memory: new Map(meta.memory),
  checks: new Map(meta.checks),
  chatSessions: new Map(meta.chatSessions),
  complete: { ...meta.complete },
});

export async function ensureOwnerDocs(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const uid = user.uid;
  const profileRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'account');
  const displayName = clampStr(user.displayName, 100, '');

  try {
    const profileSnap = await getDoc(profileRef);
    if (!profileSnap.exists()) {
      // Atomic registration: Firestore rules use existsAfter/getAfter to validate both docs together.
      const batch = writeBatch(db);
      batch.set(profileRef, {
        ownerId: uid,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (user.email) {
        batch.set(privateRef, {
          ownerId: uid,
          email: clampStr(user.email, 254),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return;
    }

    const existingName = clampStr(profileSnap.data()?.displayName, 100, '');
    if (existingName !== displayName) {
      const batch = writeBatch(db);
      batch.update(profileRef, {
        displayName,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    }

    if (user.email) {
      const privSnap = await getDoc(privateRef);
      const cleanEmail = clampStr(user.email, 254);
      if (!privSnap.exists()) {
        const batch = writeBatch(db);
        batch.set(privateRef, {
          ownerId: uid,
          email: cleanEmail,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
      } else if (clampStr(privSnap.data()?.email, 254) !== cleanEmail) {
        const batch = writeBatch(db);
        batch.update(privateRef, {
          email: cleanEmail,
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }
}

export async function pullCloudState(uid: string): Promise<CloudPullResult> {
  const resultState = createEmptyAppState();
  const memory: ChatMemory = {};
  const chatSessions: ChatSession<StoredMessage>[] = [];
  const meta: CloudSnapshotMeta = {
    preferencesDigest: null,
    examDataDigest: null,
    tasks: new Map(),
    sessions: new Map(),
    routineTemplates: new Map(),
    scheduleExceptions: new Map(),
    memory: new Map(),
    checks: new Map(),
    chatSessions: new Map(),
    complete: {
      tasks: false,
      sessions: false,
      routineTemplates: false,
      scheduleExceptions: false,
      memory: false,
      checks: false,
      chatSessions: false,
    },
  };

  try {
    const [
      prefSnap,
      examSnap,
      taskSnap,
      sessSnap,
      tplSnap,
      excSnap,
      memSnap,
      chkSnap,
      chatSnap,
    ] = await Promise.all([
      getDoc(doc(db, 'users', uid, 'preferences', 'settings')),
      getDoc(doc(db, 'users', uid, 'examData', 'current')),
      getDocs(query(collection(db, 'users', uid, 'tasks'), where('ownerId', '==', uid), limit(MAX_TASKS))),
      getDocs(query(collection(db, 'users', uid, 'sessions'), where('ownerId', '==', uid), limit(MAX_SESSIONS))),
      getDocs(query(collection(db, 'users', uid, 'routineTemplates'), where('ownerId', '==', uid), limit(7))),
      getDocs(query(collection(db, 'users', uid, 'scheduleExceptions'), where('ownerId', '==', uid), limit(MAX_EXCEPTIONS))),
      getDocs(query(collection(db, 'users', uid, 'memory'), where('ownerId', '==', uid), limit(MAX_MEMORY))),
      getDocs(query(collection(db, 'users', uid, 'checks'), where('ownerId', '==', uid), limit(MAX_CHECKS))),
      getDocs(query(collection(db, 'users', uid, 'chatSessions'), where('ownerId', '==', uid), limit(MAX_CHAT_SESSIONS))),
    ]);

    // If size < limit, we know we retrieved the full collection (safe for deletes later).
    // Note: routineTemplates only ever has 7 weekdays (monday-sunday).
    meta.complete.tasks = taskSnap.size < MAX_TASKS;
    meta.complete.sessions = sessSnap.size < MAX_SESSIONS;
    meta.complete.routineTemplates = true;
    meta.complete.scheduleExceptions = excSnap.size < MAX_EXCEPTIONS;
    meta.complete.memory = memSnap.size < MAX_MEMORY;
    meta.complete.checks = chkSnap.size < MAX_CHECKS;
    meta.complete.chatSessions = chatSnap.size < MAX_CHAT_SESSIONS;

    if (prefSnap.exists()) {
      const d = prefSnap.data();
      if (typeof d.reminderTime === 'string' && TIME_RE.test(d.reminderTime)) {
        resultState.reminderTime = d.reminderTime;
      }
      if (typeof d.dailyReminderEnabled === 'boolean') {
        resultState.dailyReminderEnabled = d.dailyReminderEnabled;
      }
      if (typeof d.motivationalNotificationsEnabled === 'boolean') {
        resultState.motivationalNotificationsEnabled = d.motivationalNotificationsEnabled;
      }
      if (typeof d.alarmSoundId === 'string') {
        resultState.alarmSoundId = sanitizeAlarmSoundId(d.alarmSoundId);
      }
      if (typeof d.examStartDate === 'string' && isValidExceptionDate(d.examStartDate)) {
        resultState.examStartDate = d.examStartDate;
      }
      if (typeof d.examName === 'string') {
        resultState.examName = d.examName.slice(0, 60);
      }
      meta.preferencesDigest = payloadDigest(buildPreferencesPayload(uid, resultState));
    }

    if (examSnap.exists()) {
      const d = examSnap.data();
      if (d.examChecklist && typeof d.examChecklist === 'object' && !Array.isArray(d.examChecklist)) {
        const clean: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(d.examChecklist as Record<string, unknown>)) {
          if (typeof v === 'boolean') clean[k] = v;
        }
        resultState.examChecklist = clean;
      }
      if (Array.isArray(d.customExams)) {
        resultState.customExams = d.customExams
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .slice(0, MAX_CUSTOM_EXAMS)
          .filter((item) => typeof item.date === 'string' && isValidExceptionDate(item.date) && typeof item.subject === 'string')
          .map((item): ExamItem => ({
            date: String(item.date),
            day: clampStr(item.day, 20, ''),
            subject: clampStr(item.subject, 80, 'Exam'),
          }));
      }
      if (Array.isArray(d.customPhases)) {
        resultState.customPhases = d.customPhases
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .slice(0, MAX_CUSTOM_PHASES)
          .filter((item) => typeof item.title === 'string' && item.title.trim().length > 0)
          .map((item, idx): PhaseInfo => ({
            phase: typeof item.phase === 'number' ? Math.round(item.phase) : idx + 1,
            period: clampStr(item.period, 60, ''),
            title: clampStr(item.title, 80, 'Phase'),
            mission: clampStr(item.mission, 140, ''),
            tagline: clampStr(item.tagline, 180, ''),
            bullets: Array.isArray(item.bullets)
              ? item.bullets.filter((b): b is string => typeof b === 'string').slice(0, 8)
              : [],
          }));
      }
      if (Array.isArray(d.secondaryExams)) {
        resultState.secondaryExams = d.secondaryExams
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .slice(0, MAX_SECONDARY_EXAMS)
          .filter(
            (item) =>
              typeof item.title === 'string' &&
              item.title.trim().length > 0 &&
              typeof item.date === 'string' &&
              isValidExceptionDate(item.date)
          )
          .map((item, idx): SecondaryExam => ({
            id: clampStr(item.id, 64, `sec_${idx + 1}`),
            title: clampStr(item.title, 100, 'Exam'),
            date: String(item.date),
            subject: clampStr(item.subject, 60, 'Multiple'),
            ...(typeof item.syllabus === 'string' && item.syllabus.trim()
              ? { syllabus: item.syllabus.trim().slice(0, 200) }
              : {}),
            ...(typeof item.marks === 'number' && Number.isFinite(item.marks) && item.marks > 0
              ? { marks: Math.min(1000, Math.round(item.marks)) }
              : {}),
            source: item.source === 'ai' ? 'ai' : 'manual',
            ...(Array.isArray(item.papers) && item.papers.length > 0
              ? {
                  papers: item.papers
                    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
                    .filter((p) => typeof p.date === 'string' && isValidExceptionDate(p.date))
                    .map((p): ExamItem => ({
                      date: String(p.date),
                      day: clampStr(p.day, 20, ''),
                      subject: clampStr(p.subject, 80, 'Exam'),
                    })),
                }
              : {}),
          }));
      }
      meta.examDataDigest = payloadDigest(buildExamDataPayload(uid, resultState));
    }

    taskSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.taskId === 'number' && typeof d.date === 'string' && typeof d.title === 'string') {
        const task = {
          id: d.taskId,
          date: d.date,
          ...(typeof d.time === 'string' && TIME_RE.test(d.time) ? { time: d.time } : {}),
          subject: typeof d.subject === 'string' ? d.subject : 'Other',
          title: d.title,
          duration: typeof d.duration === 'number' ? d.duration : 25,
          done: Boolean(d.done),
        };
        resultState.tasks.push(task);
        const p = buildTaskPayload(uid, task);
        meta.tasks.set(docSnap.id, p ? payloadDigest(p) : '');
      }
    });

    sessSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.date === 'string' && typeof d.minutes === 'number' && typeof d.at === 'string') {
        const sess = {
          date: d.date,
          minutes: d.minutes,
          subject: typeof d.subject === 'string' ? d.subject : 'Other',
          topic: typeof d.topic === 'string' ? d.topic : '',
          at: d.at,
        };
        resultState.sessions.push(sess);
        const p = buildSessionPayload(uid, sess);
        meta.sessions.set(docSnap.id, p ? payloadDigest(p) : '');
      }
    });

    const parseDayPlan = (d: Record<string, unknown>, key: DayKey, date?: string): DayPlanData | null => {
      if (!Array.isArray(d.slots)) return null;
      const slots: RoutineSlot[] = d.slots
        .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object')
        .slice(0, MAX_SLOTS_PER_DAY)
        .map((s, idx) => ({
          id: clampStr(s.id, 48, `${key.slice(0, 3)}-${idx + 1}`),
          start: clampStr(s.start, 32, '08:00'),
          ...(typeof s.end === 'string' && s.end.trim() ? { end: s.end.trim().slice(0, 32) } : {}),
          title: clampStr(s.title, 180, 'Study'),
          meta: clampStr(s.meta, 100, 'Scheduled'),
          category: (VALID_SLOT_CATEGORIES.has(String(s.category)) ? String(s.category) : 'study') as SlotCategory,
        }));
      return {
        key,
        ...(date ? { date } : {}),
        shortLabel: clampStr(d.shortLabel, 12, key.slice(0, 3)),
        label: clampStr(d.label, 20, key),
        subtitle: clampStr(d.subtitle, 80, ''),
        primaryFocus: clampStr(d.primaryFocus, 160, ''),
        selfStudyTarget: clampStr(d.selfStudyTarget, 40, ''),
        ...(typeof d.specialRuleTitle === 'string' && d.specialRuleTitle.trim()
          ? { specialRuleTitle: d.specialRuleTitle.trim().slice(0, 100) }
          : {}),
        specialRuleText: clampStr(d.specialRuleText, 240, ''),
        tuitionSummary: clampStr(d.tuitionSummary, 160, ''),
        slots,
      };
    };

    resultState.customWeeklySystem = {};
    tplSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const key = String(d.key || docSnap.id) as DayKey;
      if (!VALID_DAY_KEYS.has(key)) return;
      const plan = parseDayPlan(d, key);
      if (plan) {
        resultState.customWeeklySystem![key] = plan;
        const p = buildRoutineDayPayload(uid, key, plan);
        meta.routineTemplates.set(docSnap.id, p ? payloadDigest(p) : '');
      }
    });

    resultState.scheduleExceptions = {};
    excSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const dateISO = String(d.date || docSnap.id);
      if (!isValidExceptionDate(dateISO)) return;
      const key = getDayKeyForCalendarDate(dateISO);
      const plan = parseDayPlan(d, key, dateISO);
      if (plan) {
        resultState.scheduleExceptions![dateISO] = plan;
        const p = buildScheduleExceptionPayload(uid, dateISO, plan);
        meta.scheduleExceptions.set(docSnap.id, p ? payloadDigest(p) : '');
      }
    });

    memSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.key === 'string' && typeof d.value === 'string' && d.value.trim()) {
        memory[d.key] = d.value;
        const p = buildMemoryEntryPayload(uid, d.key, d.value);
        meta.memory.set(docSnap.id, p ? payloadDigest(p) : '');
      }
    });

    chkSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (
        typeof d.date === 'string' &&
        typeof d.dayKey === 'string' &&
        DATE_RE.test(d.date) &&
        VALID_DAY_KEYS.has(d.dayKey as DayKey) &&
        d.slots &&
        typeof d.slots === 'object'
      ) {
        const cleanSlots: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(d.slots as Record<string, unknown>)) {
          if (typeof v === 'boolean') cleanSlots[k] = v;
        }
        const localKey = fromCheckDocKey(d.date, d.dayKey);
        resultState.routineChecks[localKey] = cleanSlots;
        const p = buildRoutineCheckPayload(uid, localKey, cleanSlots);
        meta.checks.set(docSnap.id, p ? payloadDigest(p) : '');
      }
    });

    chatSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (!Array.isArray(d.messages) || d.messages.length === 0) return;
      const messages: StoredMessage[] = d.messages
        .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
        .slice(-MAX_CHAT_MESSAGES)
        .map((m, idx) => ({
          id: clampStr(m.id, 64, `m_${idx + 1}`),
          role: m.role === 'assistant' ? 'assistant' : 'user',
          text: String(m.text),
          createdAt: typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) ? m.createdAt : Date.now(),
        }));
      if (messages.length === 0) return;
      const session: ChatSession<StoredMessage> = {
        id: clampStr(d.sessionId, 128, docSnap.id),
        title: clampStr(d.title, 80, 'New chat'),
        ...(typeof d.topic === 'string' && d.topic.trim() ? { topic: d.topic.trim().slice(0, 80) } : {}),
        updatedAt:
          typeof d.updatedAtMs === 'number' && Number.isFinite(d.updatedAtMs)
            ? d.updatedAtMs
            : messages[messages.length - 1].createdAt,
        messages,
      };
      chatSessions.push(session);
      const p = buildChatSessionPayload(uid, session);
      meta.chatSessions.set(docSnap.id, p ? payloadDigest(p) : '');
    });
    chatSessions.sort((a, b) => b.updatedAt - a.updatedAt);

    return { state: resultState, memory, chatSessions, meta };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
  }
}

class ChunkedBatchWriter {
  private batch: WriteBatch = writeBatch(db);
  private ops = 0;
  private queuedBatches: WriteBatch[] = [];

  private ensureRoom(): void {
    if (this.ops >= MAX_BATCH_OPS) {
      this.queuedBatches.push(this.batch);
      this.batch = writeBatch(db);
      this.ops = 0;
    }
  }

  set(ref: ReturnType<typeof doc>, data: Record<string, unknown>): void {
    this.ensureRoom();
    this.batch.set(ref, data);
    this.ops += 1;
  }

  update(ref: ReturnType<typeof doc>, data: Record<string, unknown>): void {
    this.ensureRoom();
    this.batch.update(ref, data);
    this.ops += 1;
  }

  delete(ref: ReturnType<typeof doc>): void {
    this.ensureRoom();
    this.batch.delete(ref);
    this.ops += 1;
  }

  async flush(): Promise<void> {
    if (this.ops > 0) {
      this.queuedBatches.push(this.batch);
      this.batch = writeBatch(db);
      this.ops = 0;
    }
    for (const queued of this.queuedBatches) {
      await queued.commit();
    }
    this.queuedBatches = [];
  }
}

export async function pushCloudState(
  user: User,
  state: AppState,
  memory: ChatMemory,
  chatSessions: ChatSession<StoredMessage>[],
  prevMeta: CloudSnapshotMeta,
  options: { allowDeletes?: boolean } = {}
): Promise<CloudSnapshotMeta> {
  if (!user.emailVerified) {
    return prevMeta;
  }
  const allowDeletes = options.allowDeletes !== false;
  const uid = user.uid;
  const writer = new ChunkedBatchWriter();
  const nextMeta = cloneMeta(prevMeta);

  try {
    // 1. Preferences (only write if changed)
    const prefPayload = buildPreferencesPayload(uid, state);
    const prefDigest = payloadDigest(prefPayload);
    const prefRef = doc(db, 'users', uid, 'preferences', 'settings');
    if (prevMeta.preferencesDigest === null) {
      writer.set(prefRef, {
        ...prefPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.preferencesDigest = prefDigest;
    } else if (prevMeta.preferencesDigest !== prefDigest) {
      writer.update(prefRef, {
        reminderTime: prefPayload.reminderTime,
        dailyReminderEnabled: prefPayload.dailyReminderEnabled,
        motivationalNotificationsEnabled: prefPayload.motivationalNotificationsEnabled,
        alarmSoundId: prefPayload.alarmSoundId,
        examStartDate: prefPayload.examStartDate,
        examName: prefPayload.examName,
        updatedAt: serverTimestamp(),
      });
      nextMeta.preferencesDigest = prefDigest;
    }

    // 2. Exam data (checklist, customExams, customPhases, secondaryExams)
    const examPayload = buildExamDataPayload(uid, state);
    const examDigest = payloadDigest(examPayload);
    const examRef = doc(db, 'users', uid, 'examData', 'current');
    if (prevMeta.examDataDigest === null) {
      writer.set(examRef, {
        ...examPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.examDataDigest = examDigest;
    } else if (prevMeta.examDataDigest !== examDigest) {
      writer.update(examRef, {
        examChecklist: examPayload.examChecklist,
        customExams: examPayload.customExams,
        customPhases: examPayload.customPhases,
        secondaryExams: examPayload.secondaryExams,
        updatedAt: serverTimestamp(),
      });
      nextMeta.examDataDigest = examDigest;
    }

    // 3. Study tasks (diff-only + safe delete guard)
    const taskPayloads = new Map<string, ReturnType<typeof buildTaskPayload>>();
    const taskDigests = new Map<string, string>();
    for (const task of state.tasks.slice(0, MAX_TASKS)) {
      const payload = buildTaskPayload(uid, task);
      if (!payload) continue;
      const id = taskDocId(task);
      taskPayloads.set(id, payload);
      taskDigests.set(id, payloadDigest(payload));
    }
    const taskDiff = planCollectionDiff({
      activePayloads: taskDigests,
      knownDigests: prevMeta.tasks,
      collectionComplete: prevMeta.complete.tasks && state.tasks.length <= MAX_TASKS,
      allowDeletes,
    });
    for (const id of taskDiff.toCreate) {
      const p = taskPayloads.get(id)!;
      writer.set(doc(db, 'users', uid, 'tasks', id), {
        ...p,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.tasks.set(id, taskDigests.get(id)!);
    }
    for (const id of taskDiff.toUpdate) {
      const p = taskPayloads.get(id)!;
      writer.update(doc(db, 'users', uid, 'tasks', id), {
        date: p.date,
        time: p.time !== undefined ? p.time : deleteField(),
        subject: p.subject,
        title: p.title,
        duration: p.duration,
        done: p.done,
        updatedAt: serverTimestamp(),
      });
      nextMeta.tasks.set(id, taskDigests.get(id)!);
    }
    for (const id of taskDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'tasks', id));
      nextMeta.tasks.delete(id);
    }

    // 4. Immutable focus sessions (create new only, never update, safe delete guard)
    const sessPayloads = new Map<string, ReturnType<typeof buildSessionPayload>>();
    const sessDigests = new Map<string, string>();
    for (const session of state.sessions.slice(-MAX_SESSIONS)) {
      const payload = buildSessionPayload(uid, session);
      if (!payload) continue;
      const id = sessionDocId(session);
      if (sessPayloads.has(id)) continue;
      sessPayloads.set(id, payload);
      sessDigests.set(id, payloadDigest(payload));
    }
    const sessDiff = planCollectionDiff({
      activePayloads: sessDigests,
      knownDigests: prevMeta.sessions,
      collectionComplete: prevMeta.complete.sessions && state.sessions.length <= MAX_SESSIONS,
      allowDeletes,
    });
    for (const id of sessDiff.toCreate) {
      const p = sessPayloads.get(id)!;
      writer.set(doc(db, 'users', uid, 'sessions', id), {
        ...p,
        createdAt: serverTimestamp(),
      });
      nextMeta.sessions.set(id, sessDigests.get(id)!);
    }
    for (const id of sessDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'sessions', id));
      nextMeta.sessions.delete(id);
    }

    // 5. Recurring weekday templates
    const tplPayloads = new Map<string, NonNullable<ReturnType<typeof buildRoutineDayPayload>>>();
    const tplDigests = new Map<string, string>();
    for (const [rawKey, plan] of Object.entries(state.customWeeklySystem || {})) {
      if (!plan) continue;
      const payload = buildRoutineDayPayload(uid, rawKey as DayKey, plan);
      if (!payload) continue;
      tplPayloads.set(payload.key, payload);
      tplDigests.set(payload.key, payloadDigest(payload));
    }
    const tplDiff = planCollectionDiff({
      activePayloads: tplDigests,
      knownDigests: prevMeta.routineTemplates,
      collectionComplete: prevMeta.complete.routineTemplates,
      allowDeletes,
    });
    for (const key of tplDiff.toCreate) {
      const p = tplPayloads.get(key)!;
      writer.set(doc(db, 'users', uid, 'routineTemplates', key), {
        ...p,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.routineTemplates.set(key, tplDigests.get(key)!);
    }
    for (const key of tplDiff.toUpdate) {
      const p = tplPayloads.get(key)!;
      writer.update(doc(db, 'users', uid, 'routineTemplates', key), {
        shortLabel: p.shortLabel,
        label: p.label,
        subtitle: p.subtitle,
        primaryFocus: p.primaryFocus,
        selfStudyTarget: p.selfStudyTarget,
        specialRuleTitle: p.specialRuleTitle !== undefined ? p.specialRuleTitle : deleteField(),
        specialRuleText: p.specialRuleText,
        tuitionSummary: p.tuitionSummary,
        slots: p.slots,
        updatedAt: serverTimestamp(),
      });
      nextMeta.routineTemplates.set(key, tplDigests.get(key)!);
    }
    for (const key of tplDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'routineTemplates', key));
      nextMeta.routineTemplates.delete(key);
    }

    // 6. One-off date-specific schedule exceptions
    const excEntries = Object.entries(state.scheduleExceptions || {});
    const excPayloads = new Map<string, NonNullable<ReturnType<typeof buildScheduleExceptionPayload>>>();
    const excDigests = new Map<string, string>();
    for (const [dateISO, plan] of excEntries.slice(0, MAX_EXCEPTIONS)) {
      if (!plan) continue;
      const payload = buildScheduleExceptionPayload(uid, dateISO, plan);
      if (!payload) continue;
      excPayloads.set(payload.date, payload);
      excDigests.set(payload.date, payloadDigest(payload));
    }
    const excDiff = planCollectionDiff({
      activePayloads: excDigests,
      knownDigests: prevMeta.scheduleExceptions,
      collectionComplete: prevMeta.complete.scheduleExceptions && excEntries.length <= MAX_EXCEPTIONS,
      allowDeletes,
    });
    for (const dateISO of excDiff.toCreate) {
      const p = excPayloads.get(dateISO)!;
      writer.set(doc(db, 'users', uid, 'scheduleExceptions', dateISO), {
        ...p,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.scheduleExceptions.set(dateISO, excDigests.get(dateISO)!);
    }
    for (const dateISO of excDiff.toUpdate) {
      const p = excPayloads.get(dateISO)!;
      writer.update(doc(db, 'users', uid, 'scheduleExceptions', dateISO), {
        shortLabel: p.shortLabel,
        label: p.label,
        subtitle: p.subtitle,
        primaryFocus: p.primaryFocus,
        selfStudyTarget: p.selfStudyTarget,
        specialRuleTitle: p.specialRuleTitle !== undefined ? p.specialRuleTitle : deleteField(),
        specialRuleText: p.specialRuleText,
        tuitionSummary: p.tuitionSummary,
        slots: p.slots,
        updatedAt: serverTimestamp(),
      });
      nextMeta.scheduleExceptions.set(dateISO, excDigests.get(dateISO)!);
    }
    for (const dateISO of excDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'scheduleExceptions', dateISO));
      nextMeta.scheduleExceptions.delete(dateISO);
    }

    // 7. Persistent AI memory
    const memEntries = Object.entries(memory);
    const memPayloads = new Map<string, NonNullable<ReturnType<typeof buildMemoryEntryPayload>>>();
    const memDigests = new Map<string, string>();
    for (const [rawKey, rawVal] of memEntries.slice(0, MAX_MEMORY)) {
      const payload = buildMemoryEntryPayload(uid, rawKey, rawVal);
      if (!payload) continue;
      memPayloads.set(payload.key, payload);
      memDigests.set(payload.key, payloadDigest(payload));
    }
    const memDiff = planCollectionDiff({
      activePayloads: memDigests,
      knownDigests: prevMeta.memory,
      collectionComplete: prevMeta.complete.memory && memEntries.length <= MAX_MEMORY,
      allowDeletes,
    });
    for (const key of memDiff.toCreate) {
      const p = memPayloads.get(key)!;
      writer.set(doc(db, 'users', uid, 'memory', key), {
        ...p,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.memory.set(key, memDigests.get(key)!);
    }
    for (const key of memDiff.toUpdate) {
      const p = memPayloads.get(key)!;
      writer.update(doc(db, 'users', uid, 'memory', key), {
        value: p.value,
        updatedAt: serverTimestamp(),
      });
      nextMeta.memory.set(key, memDigests.get(key)!);
    }
    for (const key of memDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'memory', key));
      nextMeta.memory.delete(key);
    }

    // 8. Routine completion checks
    const chkEntries = Object.entries(state.routineChecks);
    const chkPayloads = new Map<string, NonNullable<ReturnType<typeof buildRoutineCheckPayload>>>();
    const chkDigests = new Map<string, string>();
    for (const [localKey, rawSlots] of chkEntries.slice(-MAX_CHECKS)) {
      const payload = buildRoutineCheckPayload(uid, localKey, rawSlots);
      if (!payload) continue;
      chkPayloads.set(payload.docId, payload);
      chkDigests.set(payload.docId, payloadDigest(payload));
    }
    const chkDiff = planCollectionDiff({
      activePayloads: chkDigests,
      knownDigests: prevMeta.checks,
      collectionComplete: prevMeta.complete.checks && chkEntries.length <= MAX_CHECKS,
      allowDeletes,
    });
    for (const docId of chkDiff.toCreate) {
      const p = chkPayloads.get(docId)!;
      writer.set(doc(db, 'users', uid, 'checks', docId), {
        ownerId: p.ownerId,
        date: p.date,
        dayKey: p.dayKey,
        slots: p.slots,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.checks.set(docId, chkDigests.get(docId)!);
    }
    for (const docId of chkDiff.toUpdate) {
      const p = chkPayloads.get(docId)!;
      writer.update(doc(db, 'users', uid, 'checks', docId), {
        slots: p.slots,
        updatedAt: serverTimestamp(),
      });
      nextMeta.checks.set(docId, chkDigests.get(docId)!);
    }
    for (const docId of chkDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'checks', docId));
      nextMeta.checks.delete(docId);
    }

    // 9. Multi-conversation AI chat history
    const chatPayloads = new Map<string, NonNullable<ReturnType<typeof buildChatSessionPayload>>>();
    const chatDigests = new Map<string, string>();
    for (const session of chatSessions.slice(0, MAX_CHAT_SESSIONS)) {
      const payload = buildChatSessionPayload(uid, session);
      if (!payload) continue;
      chatPayloads.set(payload.sessionId, payload);
      chatDigests.set(payload.sessionId, payloadDigest(payload));
    }
    const chatDiff = planCollectionDiff({
      activePayloads: chatDigests,
      knownDigests: prevMeta.chatSessions,
      collectionComplete: prevMeta.complete.chatSessions && chatSessions.length <= MAX_CHAT_SESSIONS,
      allowDeletes,
    });
    for (const id of chatDiff.toCreate) {
      const p = chatPayloads.get(id)!;
      writer.set(doc(db, 'users', uid, 'chatSessions', id), {
        ...p,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextMeta.chatSessions.set(id, chatDigests.get(id)!);
    }
    for (const id of chatDiff.toUpdate) {
      const p = chatPayloads.get(id)!;
      writer.update(doc(db, 'users', uid, 'chatSessions', id), {
        title: p.title,
        topic: p.topic !== undefined ? p.topic : deleteField(),
        updatedAtMs: p.updatedAtMs,
        messages: p.messages,
        updatedAt: serverTimestamp(),
      });
      nextMeta.chatSessions.set(id, chatDigests.get(id)!);
    }
    for (const id of chatDiff.toDelete) {
      writer.delete(doc(db, 'users', uid, 'chatSessions', id));
      nextMeta.chatSessions.delete(id);
    }

    await writer.flush();
    return nextMeta;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }
}
