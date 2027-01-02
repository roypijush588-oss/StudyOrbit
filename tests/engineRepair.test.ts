import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test-secret-key';
process.env.RATE_LIMIT_PER_MINUTE = '100';

// Minimal in-memory localStorage mock for persistence & reload tests (Test B & K).
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, String(v));
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;

const realFetch = globalThis.fetch;
let lastRequestBody: Record<string, unknown> = {};
let mockReplyText = 'ok';
let mockStatusQueue: number[] = [];

globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const rawBody = init?.body ? String(init.body) : typeof input === 'object' && input && 'clone' in input ? await (input as Request).clone().text() : '{}';
  lastRequestBody = JSON.parse(rawBody || '{}');
  const forcedStatus = mockStatusQueue.shift();
  if (forcedStatus && forcedStatus >= 400) {
    return new Response(JSON.stringify({ error: { message: 'Temporary overload' } }), {
      status: forcedStatus,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(
    JSON.stringify({
      id: 'mock-id',
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: mockReplyText }] }],
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}) as typeof fetch;

const { app } = await import('../server/app.ts');
app.locals.verifyToken = async () => 'test-user';

import {
  extractExplicitPreferences,
  mergeChatNotes,
  mergeMemoryWithProvenance,
} from '../src/utils/memoryEngine.ts';
import {
  applyMemoryUpdateWithMeta,
  loadMemory,
  loadMemoryMeta,
  normalizeMemoryKey,
  saveMemory,
  saveMemoryMeta,
} from '../src/utils/chatStore.ts';
import { analyzeExamQuery, resolveRelativeExamDates } from '../src/utils/examContextEngine.ts';
import { detectMemoryConflicts, validateRoutineDay } from '../src/utils/routineValidator.ts';
import {
  applyExamPlanToAppState,
  applyRoutineDaysToAppState,
} from '../src/utils/examApplyEngine.ts';
import { createEmptyAppState, normalizeAppState } from '../src/utils/storage.ts';
import type { DayPlanData } from '../src/data/studySystem.ts';

let base = '';
let server: ReturnType<typeof app.listen>;
before(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

const postChat = async (body: Record<string, unknown>) =>
  (
    await realFetch(`${base}/api/ai/routine-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
      body: JSON.stringify(body),
    })
  ).json();

const makeDay = (overrides: Partial<DayPlanData> = {}): DayPlanData => ({
  key: 'monday',
  shortLabel: 'Mon',
  label: 'Monday',
  subtitle: 'Study Day',
  primaryFocus: 'Physics + Math',
  selfStudyTarget: '5 h',
  specialRuleText: 'Take short breaks.',
  tuitionSummary: '5:00 PM – 7:00 PM',
  slots: [
    { id: 's1', start: '4:00 AM', end: '4:20 AM', title: 'Wake up and freshen up', meta: 'Routine · 20 min', category: 'routine' },
    { id: 's2', start: '4:20 AM', end: '5:40 AM', title: 'Physics: Optics numericals', meta: 'Study · 80 min', category: 'study' },
    { id: 's3', start: '5:40 AM', end: '5:55 AM', title: 'Short break', meta: 'Break · 15 min', category: 'break' },
    { id: 's4', start: '5:00 PM', end: '7:00 PM', title: 'Tuition class', meta: 'Tuition · 120 min', category: 'tuition' },
  ],
  ...overrides,
});

// Test A: Bengali/Banglish/Hindi/English explicit extraction + ignoring questions/hypotheticals
test('A: extracts explicit wake_time from Bengali/Banglish/Hindi/English and ignores questions', () => {
  assert.deepEqual(extractExplicitPreferences('আমি ভোর ৪টায় উঠব।'), { wake_time: '4:00 AM' });
  assert.deepEqual(extractExplicitPreferences('আমি প্রতিদিন ভোর ৪টায় উঠতে চাই।'), { wake_time: '4:00 AM' });
  assert.deepEqual(extractExplicitPreferences('ami roj bhor 4tay uthte chai'), { wake_time: '4:00 AM' });
  assert.deepEqual(extractExplicitPreferences('main subah 5 baje uthunga'), { wake_time: '5:00 AM' });
  assert.deepEqual(extractExplicitPreferences('I wake up at 4:30 AM and sleep at 11 PM'), {
    wake_time: '4:30 AM',
    bed_time: '11:00 PM',
  });
  assert.deepEqual(extractExplicitPreferences('বিকেল ৫টা থেকে ৭টা টিউশন'), {
    tuition_time: '5:00 PM – 7:00 PM',
  });
  assert.deepEqual(extractExplicitPreferences('স্কুল সকাল ১০টা থেকে বিকেল ৪টা'), {
    school_time: '10:00 AM – 4:00 PM',
  });
  assert.deepEqual(extractExplicitPreferences('দিনে ৬ ঘণ্টা পড়ব'), {
    study_hours: '6 hours',
  });
  // Questions and hypotheticals must NOT be saved as preferences
  assert.deepEqual(extractExplicitPreferences('কখন উঠা উচিত?'), {});
  assert.deepEqual(extractExplicitPreferences('What time should I wake up?'), {});
  assert.deepEqual(extractExplicitPreferences('If I wake up at 4 am will I be tired?'), {});
  assert.deepEqual(extractExplicitPreferences('আমার আগামী রবিবারে টেস্ট আছে।'), {});
});

// Test B: Reload/restart persistence + migration of legacy flat memory
test('B: persists wake_time and provenance metadata across reload and migrates legacy flat memory', () => {
  store.clear();
  // Simulate legacy flat storage without metadata key
  store.set('studyorbit-chat-memory-v1', JSON.stringify({ wake_time: '4:00 AM' }));
  const migratedMem = loadMemory();
  const migratedMeta = loadMemoryMeta(migratedMem);
  assert.equal(migratedMem.wake_time, '4:00 AM');
  assert.equal(migratedMeta.wake_time.source, 'manual');

  // AI assumption must NOT overwrite migrated confirmed memory
  const blocked = applyMemoryUpdateWithMeta(
    migratedMem,
    migratedMeta,
    { set: { wake_time: '6:00 AM', weak_subject: 'Optics' } },
    'ai_inferred'
  );
  assert.equal(blocked.memory.wake_time, '4:00 AM');
  assert.equal(blocked.memory.weak_subject, 'Optics');
  assert.equal(blocked.meta.weak_subject.source, 'ai_inferred');

  saveMemory(blocked.memory);
  saveMemoryMeta(blocked.meta);

  // Reload from storage
  const reloadedMem = loadMemory();
  const reloadedMeta = loadMemoryMeta(reloadedMem);
  assert.equal(reloadedMem.wake_time, '4:00 AM');
  assert.equal(reloadedMeta.wake_time.source, 'manual');
  assert.equal(reloadedMem.weak_subject, 'Optics');
});

// Test C: New chat still sends 4:00 AM [confirmed] in AI context, and server guards against AI overwrite
test('C: new chat sends confirmed 4:00 AM to AI and blocks silent AI overwrite to 6:00 AM', async () => {
  mockReplyText =
    'Routine ready.\n```memory-json\n{"set":{"wake_time":"6:00 AM","weak_subject":"Physics"},"remove":["wake_time"]}\n```';
  const out = await postChat({
    todayISO: '2027-01-02',
    memory: { wake_time: '4:00 AM' },
    memoryMeta: { wake_time: { source: 'user_explicit', updatedAt: Date.now() } },
    messages: [{ role: 'user', text: 'আমার আগামীকালের রুটিন তৈরি করো।' }],
  });
  const sys = String(lastRequestBody.system_instruction || '');
  assert.match(sys, /wake_time: 4:00 AM \[confirmed\]/);
  // Server stripped unauthorized AI overwrite & removal of wake_time
  assert.deepEqual(out.memoryUpdate, { set: { weak_subject: 'Physics' }, remove: [] });
});

// Test D: Explicit user correction overrides 4:00 AM -> 5:00 AM
test('D: user correction to 5:00 AM overrides confirmed 4:00 AM', async () => {
  const start = mergeMemoryWithProvenance(
    { wake_time: '4:00 AM' },
    { wake_time: { source: 'user_explicit', updatedAt: 1 } },
    { set: extractExplicitPreferences('এখন থেকে আমি সকাল ৫টায় উঠব।') },
    'user_explicit',
    normalizeMemoryKey
  );
  assert.equal(start.memory.wake_time, '5:00 AM');

  mockReplyText = 'Updated wake time to 5:00 AM.';
  const out = await postChat({
    todayISO: '2027-01-02',
    memory: { wake_time: '4:00 AM' },
    memoryMeta: { wake_time: { source: 'user_explicit', updatedAt: 1 } },
    messages: [{ role: 'user', text: 'Actually change my wake time to 5:00 AM.' }],
  });
  const sys = String(lastRequestBody.system_instruction || '');
  assert.match(sys, /wake_time: 5:00 AM \[confirmed\]/);
  assert.deepEqual(out.confirmedMemoryUpdate, { set: { wake_time: '5:00 AM' }, remove: [] });
});

// Test E: Upcoming local test "next Sunday" resolves exact date and asks for missing details
test('E: resolves exact upcoming Sunday for local test and asks for missing subjects/chapters', async () => {
  // 2027-01-02 is Saturday -> upcoming Sunday is 2027-01-03 (1 day left)
  const resolved = resolveRelativeExamDates('আমার আগামী রবিবারে টেস্ট আছে।', '2027-01-02');
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].dateISO, '2027-01-03');
  assert.equal(resolved[0].weekday, 'Sunday');
  assert.equal(resolved[0].daysLeft, 1);

  const analysis = analyzeExamQuery({
    userText: 'আমার আগামী রবিবারে টেস্ট আছে।',
    todayISO: '2027-01-02',
  });
  assert.equal(analysis.isLocalTest, true);
  assert.equal(analysis.needsClarification, true);
  assert.ok(analysis.missingInfo.includes('subject(s)'));
  assert.ok(analysis.missingInfo.includes('chapter(s) or syllabus'));

  mockReplyText = 'Which subjects and chapters are in your Sunday test (2027-01-03)?';
  await postChat({
    todayISO: '2027-01-02',
    messages: [{ role: 'user', text: 'আমার আগামী রবিবারে টেস্ট আছে।' }],
  });
  const sys = String(lastRequestBody.system_instruction || '');
  assert.match(sys, /2027-01-03/);
  assert.match(sys, /DO NOT invent subjects, chapters, syllabus/i);
});

// Test F: Once subjects & chapters are provided, clarification guard clears
test('F: after subjects and chapters are supplied, exam plan context allows structured daily prep plan', () => {
  const analysis = analyzeExamQuery({
    userText: 'Physics: Optics and Electricity, Math: Trigonometry chapter',
    recentUserTexts: ['I have a school test next Sunday'],
    todayISO: '2027-01-02',
  });
  assert.equal(analysis.isLocalTest, true);
  assert.equal(analysis.hasSubjects, true);
  assert.equal(analysis.hasChapters, true);
  assert.equal(analysis.needsClarification, false);
  assert.equal(analysis.resolvedDates[0].dateISO, '2027-01-03');
});

// Test G: Routine validator preserves wake time, sleep, tuition/school & flags bad blocks
test('G: deterministic validator catches pre-wake blocks, tuition overlaps, generic titles, and sleep conflicts', () => {
  const badDay = makeDay({
    slots: [
      { id: '1', start: '3:15 AM', end: '4:00 AM', title: 'Math practice', meta: 'Study', category: 'study' },
      { id: '2', start: '4:00 AM', end: '7:00 AM', title: 'Study', meta: 'Study', category: 'study' },
      { id: '3', start: '5:30 PM', end: '6:30 PM', title: 'Physics numericals', meta: 'Study', category: 'study' },
    ],
  });
  const res = validateRoutineDay(badDay, {
    wake_time: '4:00 AM',
    tuition_time: '5:00 PM – 7:00 PM',
  });
  assert.equal(res.valid, false);
  assert.ok(res.issues.some((i) => i.code === 'BEFORE_WAKE_TIME'));
  assert.ok(res.issues.some((i) => i.code === 'CONFLICTS_WITH_TUITION'));
  assert.ok(res.issues.some((i) => i.code === 'GENERIC_TITLE'));
  assert.ok(res.issues.some((i) => i.code === 'LONG_STUDY_BLOCK'));

  const goodRes = validateRoutineDay(makeDay(), {
    wake_time: '4:00 AM',
    bed_time: '10:30 PM',
    tuition_time: '5:00 PM – 7:00 PM',
  });
  assert.equal(goodRes.valid, true);

  const conflicts = detectMemoryConflicts({
    wake_time: '4:00 AM',
    bed_time: '11:30 PM',
    total_sleep: '8 hours',
    school_time: '10:00 AM – 4:00 PM',
    tuition_time: '3:00 PM – 5:00 PM',
  });
  assert.equal(conflicts.length, 2);
});

// Test H: Local exam Apply saves secondary exam, preserves main exam, saves date-specific scheduleExceptions, saves milestones
test('H: local exam apply keeps main exam & weekly routine unchanged while saving dated prep exceptions', () => {
  const initial = createEmptyAppState();
  initial.examName = 'Madhyamik 2027';
  initial.examStartDate = '2027-02-02';
  initial.customWeeklySystem = { monday: makeDay({ primaryFocus: 'Weekly Math Default' }) };

  const localProposal = {
    summary: 'Sunday Unit Test Prep',
    examType: 'local' as const,
    confidenceNote: 'Built from your test details.',
    examName: 'Physics & Math Unit Test',
    examStartDate: '2027-01-03',
    exams: [{ date: '2027-01-03', day: 'Sunday', subject: 'Physics' }],
    phases: [],
    milestoneTasks: [
      { date: '2027-01-02', subject: 'Physics', title: 'Optics numericals drill', duration: 60 },
    ],
    days: [
      makeDay({ key: 'saturday', date: '2027-01-02', primaryFocus: 'Local Test Prep Day' }),
      makeDay({ key: 'monday', primaryFocus: 'Should NOT overwrite weekly Monday' }),
    ],
  };

  const { nextState, result } = applyExamPlanToAppState(initial, localProposal, 1000);
  assert.equal(result.ok, true);
  assert.equal(result.secondaryAdded, true);
  assert.equal(result.appliedExceptionCount, 1);
  assert.equal(result.appliedRecurringCount, 0);
  assert.equal(result.addedTaskCount, 1);
  assert.equal(result.skippedCount, 1);
  // Main exam preserved
  assert.equal(nextState.examName, 'Madhyamik 2027');
  assert.equal(nextState.examStartDate, '2027-02-02');
  // Recurring weekly routine preserved
  assert.equal(nextState.customWeeklySystem?.monday?.primaryFocus, 'Weekly Math Default');
  // Date-specific prep exception saved
  assert.equal(nextState.scheduleExceptions?.['2027-01-02']?.primaryFocus, 'Local Test Prep Day');
  assert.equal(nextState.secondaryExams?.length, 1);
  assert.equal(nextState.tasks.length, 1);
});

// Test I: Weekly routine Apply stays strictly separate from date-specific exceptions
test('I: weekly routine updates and date-specific exceptions stay isolated', () => {
  const initial = createEmptyAppState();
  const r1 = applyRoutineDaysToAppState(initial, [
    makeDay({ key: 'monday', primaryFocus: 'Weekly Monday' }),
  ]);
  assert.equal(r1.result.ok, true);
  assert.equal(r1.result.appliedRecurringCount, 1);
  assert.equal(r1.result.appliedExceptionCount, 0);

  const r2 = applyRoutineDaysToAppState(r1.nextState, [
    makeDay({ key: 'monday', date: '2027-01-04', primaryFocus: 'Holiday Exception Only' }),
  ]);
  assert.equal(r2.result.ok, true);
  assert.equal(r2.result.appliedRecurringCount, 0);
  assert.equal(r2.result.appliedExceptionCount, 1);
  assert.equal(r2.nextState.customWeeklySystem?.monday?.primaryFocus, 'Weekly Monday');
  assert.equal(r2.nextState.scheduleExceptions?.['2027-01-04']?.primaryFocus, 'Holiday Exception Only');
});

// Test J: Invalid proposals do NOT get applied
test('J: invalid routine and exam proposals return ok: false and leave state untouched', () => {
  const initial = createEmptyAppState();
  const badRoutine = applyRoutineDaysToAppState(initial, [
    { ...makeDay(), slots: [] },
    { ...makeDay(), date: '2027-02-31' },
  ]);
  assert.equal(badRoutine.result.ok, false);
  assert.equal(badRoutine.result.appliedKeys.length, 0);
  assert.equal(badRoutine.nextState, initial);

  const badExam = applyExamPlanToAppState(initial, {
    summary: '',
    examType: 'local',
    confidenceNote: '',
    examName: '',
    examStartDate: 'not-a-date',
    exams: [],
    phases: [],
    milestoneTasks: [],
    days: [],
  });
  assert.equal(badExam.result.ok, false);
  assert.equal(badExam.nextState, initial);
});

// Test K: Applied schedule persists cleanly through normalization/reload
test('K: applied exceptions, weekly routine, and secondary exams survive reload normalization', () => {
  const initial = createEmptyAppState();
  const applied = applyExamPlanToAppState(
    initial,
    {
      summary: 'Test',
      examType: 'local',
      confidenceNote: 'Local',
      examName: 'Math Quiz',
      examStartDate: '2027-01-05',
      exams: [{ date: '2027-01-05', day: 'Tuesday', subject: 'Math' }],
      phases: [],
      milestoneTasks: [{ date: '2027-01-04', subject: 'Math', title: 'Trigonometry drill', duration: 45 }],
      days: [makeDay({ key: 'monday', date: '2027-01-04', primaryFocus: 'Math Quiz Prep' })],
    },
    500
  );
  const serialized = JSON.parse(JSON.stringify(applied.nextState));
  const reloaded = normalizeAppState(serialized);
  assert.ok(reloaded);
  assert.equal(reloaded!.secondaryExams?.[0]?.title, 'Math Quiz');
  assert.equal(reloaded!.scheduleExceptions?.['2027-01-04']?.primaryFocus, 'Math Quiz Prep');
  assert.equal(reloaded!.tasks[0].title, 'Trigonometry drill');
});

// Test L: Repeatedly applying same proposal creates NO duplicates
test('L: repeatedly applying the same exam plan produces zero duplicate exams or tasks', () => {
  const initial = createEmptyAppState();
  const proposal = {
    summary: 'Unit Test',
    examType: 'local' as const,
    confidenceNote: 'Local',
    examName: 'Science Test',
    examStartDate: '2027-01-08',
    exams: [{ date: '2027-01-08', day: 'Friday', subject: 'Science' }],
    phases: [],
    milestoneTasks: [
      { date: '2027-01-06', subject: 'Science', title: 'Revise chapter 3', duration: 60 },
      { date: '2027-01-07', subject: 'Science', title: 'Solve sample questions', duration: 60 },
    ],
    days: [makeDay({ key: 'wednesday', date: '2027-01-06', primaryFocus: 'Science Prep' })],
  };

  const first = applyExamPlanToAppState(initial, proposal, 100);
  const second = applyExamPlanToAppState(first.nextState, proposal, 200);
  assert.equal(first.result.addedTaskCount, 2);
  assert.equal(first.result.secondaryAdded, true);
  assert.equal(second.result.addedTaskCount, 0);
  assert.equal(second.result.secondaryAdded, false);
  assert.equal(second.nextState.secondaryExams?.length, 1);
  assert.equal(second.nextState.tasks.length, 2);
});

// Bonus: Cumulative chat notes & transparent fallback reporting
test('cumulative chat notes never drop earlier facts and fallback reports transparently', async () => {
  const merged = mergeChatNotes(
    'Optics chapter pending\nStudent wakes at 4:00 AM',
    'Solved lens formula numericals'
  );
  assert.match(merged, /Optics chapter pending/);
  assert.match(merged, /Student wakes at 4:00 AM/);
  assert.match(merged, /Solved lens formula numericals/);

  mockStatusQueue = [503];
  mockReplyText = 'Fallback reply.';
  const out = await postChat({
    model: 'gemini-helium',
    todayISO: '2027-01-02',
    messages: [{ role: 'user', text: 'Give me a quick tip' }],
  });
  assert.equal(out.requestedModel, 'gemini-helium');
  assert.equal(out.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(out.didFallback, true);
  assert.match(String(out.fallbackReason || ''), /Fast mode/i);
});
