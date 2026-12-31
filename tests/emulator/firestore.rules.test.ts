import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'diesel-ocean-xs7sz';
const RULES = fs.readFileSync('firestore.rules', 'utf8');

let testEnv: RulesTestEnvironment;

const verifiedUserA = () =>
  testEnv.authenticatedContext('user_a', {
    email: 'student.a@example.com',
    email_verified: true,
  });

const verifiedUserB = () =>
  testEnv.authenticatedContext('user_b', {
    email: 'student.b@example.com',
    email_verified: true,
  });

const unverifiedUserA = () =>
  testEnv.authenticatedContext('user_a', {
    email: 'student.a@example.com',
    email_verified: false,
  });

async function seedOwnerDocs(uid: string, email: string) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', uid), {
      ownerId: uid,
      displayName: `Student ${uid}`,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'users', uid, 'private', 'account'), {
      ownerId: uid,
      email,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: RULES,
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
});

test('first-time getDoc on non-existent owner docs succeeds for owner and fails for other users', async () => {
  const dbA = verifiedUserA().firestore();
  const dbB = verifiedUserB().firestore();
  const dbAnon = testEnv.unauthenticatedContext().firestore();

  await assertSucceeds(getDoc(doc(dbA, 'users', 'user_a')));
  await assertSucceeds(getDoc(doc(dbA, 'users', 'user_a', 'preferences', 'settings')));
  await assertSucceeds(getDoc(doc(dbA, 'users', 'user_a', 'examData', 'current')));

  await assertFails(getDoc(doc(dbB, 'users', 'user_a')));
  await assertFails(getDoc(doc(dbAnon, 'users', 'user_a')));
  await assertFails(getDoc(doc(dbA, 'test', 'connection')));
});

test('first-time atomic batch registration creating /users/{uid} and /private/account succeeds', async () => {
  const dbA = verifiedUserA().firestore();
  const batch = writeBatch(dbA);
  batch.set(doc(dbA, 'users', 'user_a'), {
    ownerId: 'user_a',
    displayName: 'Student A',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(dbA, 'users', 'user_a', 'private', 'account'), {
    ownerId: 'user_a',
    email: 'student.a@example.com',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());

  const profileSnap = await assertSucceeds(getDoc(doc(dbA, 'users', 'user_a')));
  assert.equal(profileSnap.data()?.displayName, 'Student A');
  const accountSnap = await assertSucceeds(getDoc(doc(dbA, 'users', 'user_a', 'private', 'account')));
  assert.equal(accountSnap.data()?.email, 'student.a@example.com');
});

test('atomic registration rejects mismatched ownerId and unverified email', async () => {
  // Unverified email rejected
  const unverifiedDb = unverifiedUserA().firestore();
  const unverifiedBatch = writeBatch(unverifiedDb);
  unverifiedBatch.set(doc(unverifiedDb, 'users', 'user_a'), {
    ownerId: 'user_a',
    displayName: 'Unverified',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  unverifiedBatch.set(doc(unverifiedDb, 'users', 'user_a', 'private', 'account'), {
    ownerId: 'user_a',
    email: 'student.a@example.com',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertFails(unverifiedBatch.commit());

  // Spoofed ownerId rejected
  const dbA = verifiedUserA().firestore();
  const spoofBatch = writeBatch(dbA);
  spoofBatch.set(doc(dbA, 'users', 'user_a'), {
    ownerId: 'user_b',
    displayName: 'Spoof',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  spoofBatch.set(doc(dbA, 'users', 'user_a', 'private', 'account'), {
    ownerId: 'user_a',
    email: 'student.a@example.com',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertFails(spoofBatch.commit());
});

test('owner can CRUD tasks, examData, routineTemplates, exceptions, memory, checks, and chatSessions', async () => {
  await seedOwnerDocs('user_a', 'student.a@example.com');
  const dbA = verifiedUserA().firestore();

  // Preferences
  await assertSucceeds(
    setDoc(doc(dbA, 'users', 'user_a', 'preferences', 'settings'), {
      ownerId: 'user_a',
      reminderTime: '19:00',
      dailyReminderEnabled: false,
      motivationalNotificationsEnabled: true,
      alarmSoundId: 'classic_chime',
      examStartDate: '2027-02-10',
      examName: 'Madhyamik',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Exam data
  await assertSucceeds(
    setDoc(doc(dbA, 'users', 'user_a', 'examData', 'current'), {
      ownerId: 'user_a',
      examChecklist: { 'Chapter 1': true },
      customExams: [],
      customPhases: [],
      secondaryExams: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Task CRUD + invalid duration rejected
  const taskRef = doc(dbA, 'users', 'user_a', 'tasks', 't_1');
  await assertSucceeds(
    setDoc(taskRef, {
      ownerId: 'user_a',
      taskId: 1,
      date: '2026-12-31',
      subject: 'Math',
      title: 'Quadratic equations',
      duration: 45,
      done: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(updateDoc(taskRef, { done: true, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(taskRef, { duration: 0, updatedAt: serverTimestamp() }));
  await assertSucceeds(
    getDocs(query(collection(dbA, 'users', 'user_a', 'tasks'), where('ownerId', '==', 'user_a')))
  );

  // Focus session immutable
  const sessRef = doc(dbA, 'users', 'user_a', 'sessions', 's_abcdef0123456789');
  await assertSucceeds(
    setDoc(sessRef, {
      ownerId: 'user_a',
      date: '2026-12-31',
      minutes: 30,
      subject: 'Physics',
      topic: 'Optics',
      at: '2026-12-31T10:00:00.000Z',
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(updateDoc(sessRef, { minutes: 90 }));

  // Schedule exception key locked on update
  const excRef = doc(dbA, 'users', 'user_a', 'scheduleExceptions', '2027-01-01');
  await assertSucceeds(
    setDoc(excRef, {
      ownerId: 'user_a',
      date: '2027-01-01',
      key: 'friday',
      shortLabel: 'Fri',
      label: 'Friday',
      subtitle: 'Holiday',
      primaryFocus: 'Revision',
      selfStudyTarget: '4 h',
      specialRuleText: '',
      tuitionSummary: '',
      slots: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(updateDoc(excRef, { key: 'monday', updatedAt: serverTimestamp() }));

  // Checks doc ID must match date + '_' + dayKey
  await assertSucceeds(
    setDoc(doc(dbA, 'users', 'user_a', 'checks', '2026-12-31_thursday'), {
      ownerId: 'user_a',
      date: '2026-12-31',
      dayKey: 'thursday',
      slots: { s1: true },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(dbA, 'users', 'user_a', 'checks', '2026-12-31_friday'), {
      ownerId: 'user_a',
      date: '2026-12-31',
      dayKey: 'thursday',
      slots: { s1: true },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Chat sessions
  const chatRef = doc(dbA, 'users', 'user_a', 'chatSessions', 'chat_1');
  await assertSucceeds(
    setDoc(chatRef, {
      ownerId: 'user_a',
      sessionId: 'chat_1',
      title: 'Sleep schedule',
      updatedAtMs: 1700000000000,
      messages: [{ id: 'm1', role: 'user', text: 'I wake up at 4 AM', createdAt: 1700000000000 }],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(deleteDoc(chatRef));
});

test('cross-account isolation denies User B and unauthenticated callers on User A data', async () => {
  await seedOwnerDocs('user_a', 'student.a@example.com');
  await seedOwnerDocs('user_b', 'student.b@example.com');
  const dbA = verifiedUserA().firestore();
  const dbB = verifiedUserB().firestore();
  const dbAnon = testEnv.unauthenticatedContext().firestore();

  const paths = [
    ['users', 'user_a', 'preferences', 'settings'],
    ['users', 'user_a', 'examData', 'current'],
    ['users', 'user_a', 'tasks', 't_10'],
    ['users', 'user_a', 'memory', 'wake_time'],
    ['users', 'user_a', 'chatSessions', 'chat_private'],
  ] as const;

  await assertSucceeds(
    setDoc(doc(dbA, ...paths[0]), {
      ownerId: 'user_a',
      reminderTime: '06:00',
      motivationalNotificationsEnabled: true,
      alarmSoundId: 'classic_chime',
      examStartDate: '',
      examName: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(dbA, ...paths[1]), {
      ownerId: 'user_a',
      examChecklist: { Physics: true },
      customExams: [],
      customPhases: [],
      secondaryExams: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(dbA, ...paths[2]), {
      ownerId: 'user_a',
      taskId: 10,
      date: '2026-12-31',
      subject: 'English',
      title: 'Private task',
      duration: 25,
      done: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(dbA, ...paths[3]), {
      ownerId: 'user_a',
      key: 'wake_time',
      value: '04:00',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(dbA, ...paths[4]), {
      ownerId: 'user_a',
      sessionId: 'chat_private',
      title: 'Private chat',
      updatedAtMs: 1700000000000,
      messages: [{ id: 'm1', role: 'user', text: 'Private', createdAt: 1700000000000 }],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // User B cannot get, list, update, or delete any User A document
  await assertFails(getDoc(doc(dbB, 'users', 'user_a')));
  await assertFails(getDoc(doc(dbB, 'users', 'user_a', 'private', 'account')));
  for (const path of paths) {
    await assertFails(getDoc(doc(dbB, path[0], path[1], path[2], path[3])));
    await assertFails(deleteDoc(doc(dbB, path[0], path[1], path[2], path[3])));
    await assertFails(getDoc(doc(dbAnon, path[0], path[1], path[2], path[3])));
  }
  await assertFails(
    getDocs(query(collection(dbB, 'users', 'user_a', 'tasks'), where('ownerId', '==', 'user_a')))
  );
  await assertFails(
    getDocs(query(collection(dbB, 'users', 'user_a', 'chatSessions'), where('ownerId', '==', 'user_a')))
  );
  await assertFails(updateDoc(doc(dbB, ...paths[2]), { done: true, updatedAt: serverTimestamp() }));
  await assertFails(
    setDoc(doc(dbB, 'users', 'user_a', 'tasks', 't_injected'), {
      ownerId: 'user_b',
      taskId: 99,
      date: '2026-12-31',
      subject: 'Math',
      title: 'Injected',
      duration: 20,
      done: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Default deny catch-all
  await assertFails(getDoc(doc(dbA, 'otherCollection', 'doc1')));
  await assertFails(setDoc(doc(dbA, 'otherCollection', 'doc1'), { x: 1 }));
});
