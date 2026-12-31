import type { User } from 'firebase/auth';
import {
  collection,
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
import type { DayKey, DayPlanData, RoutineSlot, SlotCategory } from '../data/studySystem';
import type { ChatMemory } from './chatStore';
import { getDayKeyForCalendarDate, isValidExceptionDate } from './scheduleExceptions';
import { createEmptyAppState, type AppState } from './storage';
import { sanitizeAlarmSoundId } from './alarmSounds';
import {
  DATE_RE,
  MAX_CHECKS,
  MAX_EXCEPTIONS,
  MAX_MEMORY,
  MAX_SESSIONS,
  MAX_SLOTS_PER_DAY,
  MAX_TASKS,
  TIME_RE,
  VALID_DAY_KEYS,
  VALID_SLOT_CATEGORIES,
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
  sessionDocId,
  taskDocId,
} from './cloudSyncPayload';

export { computeSyncFingerprint };

const MAX_BATCH_OPS = 420;

export interface CloudPullResult {
  state: AppState;
  memory: ChatMemory;
  existingIds: {
    preferences: boolean;
    tasks: Set<string>;
    sessions: Set<string>;
    routineTemplates: Set<string>;
    scheduleExceptions: Set<string>;
    memory: Set<string>;
    checks: Set<string>;
  };
}

export async function ensureOwnerDocs(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const uid = user.uid;
  const profileRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'account');
  const displayName = clampStr(user.displayName, 100, '');

  try {
    const profileSnap = await getDoc(profileRef);
    if (!profileSnap.exists()) {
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
  const existingIds = {
    preferences: false,
    tasks: new Set<string>(),
    sessions: new Set<string>(),
    routineTemplates: new Set<string>(),
    scheduleExceptions: new Set<string>(),
    memory: new Set<string>(),
    checks: new Set<string>(),
  };

  try {
    const [prefSnap, taskSnap, sessSnap, tplSnap, excSnap, memSnap, chkSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid, 'preferences', 'settings')),
      getDocs(query(collection(db, 'users', uid, 'tasks'), where('ownerId', '==', uid), limit(MAX_TASKS))),
      getDocs(query(collection(db, 'users', uid, 'sessions'), where('ownerId', '==', uid), limit(MAX_SESSIONS))),
      getDocs(query(collection(db, 'users', uid, 'routineTemplates'), where('ownerId', '==', uid), limit(7))),
      getDocs(query(collection(db, 'users', uid, 'scheduleExceptions'), where('ownerId', '==', uid), limit(MAX_EXCEPTIONS))),
      getDocs(query(collection(db, 'users', uid, 'memory'), where('ownerId', '==', uid), limit(MAX_MEMORY))),
      getDocs(query(collection(db, 'users', uid, 'checks'), where('ownerId', '==', uid), limit(MAX_CHECKS))),
    ]);

    if (prefSnap.exists()) {
      existingIds.preferences = true;
      const d = prefSnap.data();
      if (typeof d.reminderTime === 'string' && TIME_RE.test(d.reminderTime)) {
        resultState.reminderTime = d.reminderTime;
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
    }

    taskSnap.forEach((docSnap) => {
      existingIds.tasks.add(docSnap.id);
      const d = docSnap.data();
      if (typeof d.taskId === 'number' && typeof d.date === 'string' && typeof d.title === 'string') {
        resultState.tasks.push({
          id: d.taskId,
          date: d.date,
          ...(typeof d.time === 'string' && TIME_RE.test(d.time) ? { time: d.time } : {}),
          subject: typeof d.subject === 'string' ? d.subject : 'Other',
          title: d.title,
          duration: typeof d.duration === 'number' ? d.duration : 25,
          done: Boolean(d.done),
        });
      }
    });

    sessSnap.forEach((docSnap) => {
      existingIds.sessions.add(docSnap.id);
      const d = docSnap.data();
      if (typeof d.date === 'string' && typeof d.minutes === 'number' && typeof d.at === 'string') {
        resultState.sessions.push({
          date: d.date,
          minutes: d.minutes,
          subject: typeof d.subject === 'string' ? d.subject : 'Other',
          topic: typeof d.topic === 'string' ? d.topic : '',
          at: d.at,
        });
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
      existingIds.routineTemplates.add(docSnap.id);
      const d = docSnap.data();
      const key = String(d.key || docSnap.id) as DayKey;
      if (!VALID_DAY_KEYS.has(key)) return;
      const plan = parseDayPlan(d, key);
      if (plan) resultState.customWeeklySystem![key] = plan;
    });

    resultState.scheduleExceptions = {};
    excSnap.forEach((docSnap) => {
      existingIds.scheduleExceptions.add(docSnap.id);
      const d = docSnap.data();
      const dateISO = String(d.date || docSnap.id);
      if (!isValidExceptionDate(dateISO)) return;
      const key = getDayKeyForCalendarDate(dateISO);
      const plan = parseDayPlan(d, key, dateISO);
      if (plan) resultState.scheduleExceptions![dateISO] = plan;
    });

    memSnap.forEach((docSnap) => {
      existingIds.memory.add(docSnap.id);
      const d = docSnap.data();
      if (typeof d.key === 'string' && typeof d.value === 'string' && d.value.trim()) {
        memory[d.key] = d.value;
      }
    });

    chkSnap.forEach((docSnap) => {
      existingIds.checks.add(docSnap.id);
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
        resultState.routineChecks[fromCheckDocKey(d.date, d.dayKey)] = cleanSlots;
      }
    });

    return { state: resultState, memory, existingIds };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
  }
}

class ChunkedBatchWriter {
  private batch: WriteBatch = writeBatch(db);
  private ops = 0;
  private commits: Promise<void>[] = [];

  private ensureRoom(): void {
    if (this.ops >= MAX_BATCH_OPS) {
      this.commits.push(this.batch.commit());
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
      this.commits.push(this.batch.commit());
      this.ops = 0;
    }
    if (this.commits.length > 0) {
      await Promise.all(this.commits);
    }
  }
}

export async function pushCloudState(
  user: User,
  state: AppState,
  memory: ChatMemory,
  knownIds: CloudPullResult['existingIds']
): Promise<CloudPullResult['existingIds']> {
  if (!user.emailVerified) {
    return knownIds;
  }
  const uid = user.uid;
  const writer = new ChunkedBatchWriter();
  const nextIds: CloudPullResult['existingIds'] = {
    preferences: knownIds.preferences,
    tasks: new Set(knownIds.tasks),
    sessions: new Set(knownIds.sessions),
    routineTemplates: new Set(knownIds.routineTemplates),
    scheduleExceptions: new Set(knownIds.scheduleExceptions),
    memory: new Set(knownIds.memory),
    checks: new Set(knownIds.checks),
  };

  try {
    // 1. Preferences
    const prefPayload = buildPreferencesPayload(uid, state);
    const prefRef = doc(db, 'users', uid, 'preferences', 'settings');
    if (knownIds.preferences) {
      writer.update(prefRef, {
        reminderTime: prefPayload.reminderTime,
        motivationalNotificationsEnabled: prefPayload.motivationalNotificationsEnabled,
        alarmSoundId: prefPayload.alarmSoundId,
        examStartDate: prefPayload.examStartDate,
        examName: prefPayload.examName,
        updatedAt: serverTimestamp(),
      });
    } else {
      writer.set(prefRef, {
        ...prefPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      nextIds.preferences = true;
    }

    // 2. Tasks
    const activeTaskIds = new Set<string>();
    for (const task of state.tasks.slice(0, MAX_TASKS)) {
      const payload = buildTaskPayload(uid, task);
      if (!payload) continue;
      const id = taskDocId(task);
      activeTaskIds.add(id);
      const ref = doc(db, 'users', uid, 'tasks', id);
      if (knownIds.tasks.has(id)) {
        writer.update(ref, {
          date: payload.date,
          ...(payload.time !== undefined ? { time: payload.time } : {}),
          subject: payload.subject,
          title: payload.title,
          duration: payload.duration,
          done: payload.done,
          updatedAt: serverTimestamp(),
        });
      } else {
        writer.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        nextIds.tasks.add(id);
      }
    }
    for (const oldId of knownIds.tasks) {
      if (!activeTaskIds.has(oldId)) {
        writer.delete(doc(db, 'users', uid, 'tasks', oldId));
        nextIds.tasks.delete(oldId);
      }
    }

    // 3. Immutable focus sessions (create only new, never update)
    const activeSessionIds = new Set<string>();
    for (const session of state.sessions.slice(-MAX_SESSIONS)) {
      const payload = buildSessionPayload(uid, session);
      if (!payload) continue;
      const id = sessionDocId(session);
      if (activeSessionIds.has(id)) continue;
      activeSessionIds.add(id);
      if (!knownIds.sessions.has(id)) {
        writer.set(doc(db, 'users', uid, 'sessions', id), {
          ...payload,
          createdAt: serverTimestamp(),
        });
        nextIds.sessions.add(id);
      }
    }
    for (const oldId of knownIds.sessions) {
      if (!activeSessionIds.has(oldId)) {
        writer.delete(doc(db, 'users', uid, 'sessions', oldId));
        nextIds.sessions.delete(oldId);
      }
    }

    // 4. Recurring weekday templates
    const activeTplKeys = new Set<string>();
    for (const [rawKey, plan] of Object.entries(state.customWeeklySystem || {})) {
      if (!plan) continue;
      const key = rawKey as DayKey;
      const payload = buildRoutineDayPayload(uid, key, plan);
      if (!payload) continue;
      activeTplKeys.add(key);
      const ref = doc(db, 'users', uid, 'routineTemplates', key);
      if (knownIds.routineTemplates.has(key)) {
        writer.update(ref, {
          shortLabel: payload.shortLabel,
          label: payload.label,
          subtitle: payload.subtitle,
          primaryFocus: payload.primaryFocus,
          selfStudyTarget: payload.selfStudyTarget,
          ...(payload.specialRuleTitle !== undefined ? { specialRuleTitle: payload.specialRuleTitle } : {}),
          specialRuleText: payload.specialRuleText,
          tuitionSummary: payload.tuitionSummary,
          slots: payload.slots,
          updatedAt: serverTimestamp(),
        });
      } else {
        writer.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        nextIds.routineTemplates.add(key);
      }
    }
    for (const oldKey of knownIds.routineTemplates) {
      if (!activeTplKeys.has(oldKey)) {
        writer.delete(doc(db, 'users', uid, 'routineTemplates', oldKey));
        nextIds.routineTemplates.delete(oldKey);
      }
    }

    // 5. One-off date-specific schedule exceptions
    const activeExcDates = new Set<string>();
    for (const [dateISO, plan] of Object.entries(state.scheduleExceptions || {}).slice(0, MAX_EXCEPTIONS)) {
      if (!plan) continue;
      const payload = buildScheduleExceptionPayload(uid, dateISO, plan);
      if (!payload) continue;
      activeExcDates.add(payload.date);
      const ref = doc(db, 'users', uid, 'scheduleExceptions', payload.date);
      if (knownIds.scheduleExceptions.has(payload.date)) {
        writer.update(ref, {
          key: payload.key,
          shortLabel: payload.shortLabel,
          label: payload.label,
          subtitle: payload.subtitle,
          primaryFocus: payload.primaryFocus,
          selfStudyTarget: payload.selfStudyTarget,
          ...(payload.specialRuleTitle !== undefined ? { specialRuleTitle: payload.specialRuleTitle } : {}),
          specialRuleText: payload.specialRuleText,
          tuitionSummary: payload.tuitionSummary,
          slots: payload.slots,
          updatedAt: serverTimestamp(),
        });
      } else {
        writer.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        nextIds.scheduleExceptions.add(payload.date);
      }
    }
    for (const oldDate of knownIds.scheduleExceptions) {
      if (!activeExcDates.has(oldDate)) {
        writer.delete(doc(db, 'users', uid, 'scheduleExceptions', oldDate));
        nextIds.scheduleExceptions.delete(oldDate);
      }
    }

    // 6. Persistent AI memory
    const activeMemKeys = new Set<string>();
    for (const [rawKey, rawVal] of Object.entries(memory).slice(0, MAX_MEMORY)) {
      const payload = buildMemoryEntryPayload(uid, rawKey, rawVal);
      if (!payload) continue;
      activeMemKeys.add(payload.key);
      const ref = doc(db, 'users', uid, 'memory', payload.key);
      if (knownIds.memory.has(payload.key)) {
        writer.update(ref, {
          value: payload.value,
          updatedAt: serverTimestamp(),
        });
      } else {
        writer.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        nextIds.memory.add(payload.key);
      }
    }
    for (const oldKey of knownIds.memory) {
      if (!activeMemKeys.has(oldKey)) {
        writer.delete(doc(db, 'users', uid, 'memory', oldKey));
        nextIds.memory.delete(oldKey);
      }
    }

    // 7. Routine completion checks
    const activeCheckIds = new Set<string>();
    for (const [localKey, rawSlots] of Object.entries(state.routineChecks).slice(-MAX_CHECKS)) {
      const payload = buildRoutineCheckPayload(uid, localKey, rawSlots);
      if (!payload) continue;
      activeCheckIds.add(payload.docId);
      const ref = doc(db, 'users', uid, 'checks', payload.docId);
      if (knownIds.checks.has(payload.docId)) {
        writer.update(ref, {
          slots: payload.slots,
          updatedAt: serverTimestamp(),
        });
      } else {
        writer.set(ref, {
          ownerId: payload.ownerId,
          date: payload.date,
          dayKey: payload.dayKey,
          slots: payload.slots,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        nextIds.checks.add(payload.docId);
      }
    }
    for (const oldId of knownIds.checks) {
      if (!activeCheckIds.has(oldId)) {
        writer.delete(doc(db, 'users', uid, 'checks', oldId));
        nextIds.checks.delete(oldId);
      }
    }

    await writer.flush();
    return nextIds;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }
}
