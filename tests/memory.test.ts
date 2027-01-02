import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test-secret-key';
process.env.RATE_LIMIT_PER_MINUTE = '50';

const realFetch = globalThis.fetch;
let sent = '';
let replyText = 'ok';
globalThis.fetch = (async (input: any, init?: any) => {
  sent = init?.body ? String(init.body) : await input.clone().text();
  return new Response(
    JSON.stringify({ id: 'x', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: replyText }] }] }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}) as typeof fetch;

const { app } = await import('../server/app.ts');
app.locals.verifyToken = async () => 'test-user';
let base = '';
let server: ReturnType<typeof app.listen>;
before(() => { server = app.listen(0); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
after(() => { server.close(); server.closeAllConnections(); });

const chat = async (body: Record<string, unknown>) =>
  (await realFetch(`${base}/api/ai/routine-chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
    body: JSON.stringify({ messages: [{ role: 'user', text: 'make my plan' }], ...body }),
  })).json();

const day = { primaryFocus: 'Math', slots: [{ start: '4:00 AM', title: 'Wake up', category: 'routine' }, { start: '9:00 PM', title: 'Sleep', category: 'health' }] };

test('sends saved routine times, saved preferences and earlier proposal to the model', async () => {
  await chat({
    currentRoutine: { monday: day },
    customDayKeys: ['monday'],
    memory: { wake_time: '4:00 AM', total_sleep: '7 hours' },
    messages: [
      { role: 'assistant', text: 'Here is a plan', planNote: 'Monday: 4:00 AM Wake up' },
      { role: 'user', text: 'adjust it' },
    ],
  });
  assert.match(sent, /9:00 PM Sleep/);
  assert.match(sent, /wake_time: 4:00 AM/);
  assert.match(sent, /total_sleep: 7 hours/);
  assert.match(sent, /Monday: 4:00 AM Wake up/);
});

test('returns preference updates and hides the block from the reply', async () => {
  replyText = 'Noted.\n```memory-json\n{"set":{"wake_time":"4:00 AM","__proto__":"x"},"remove":["day_nap"]}\n```';
  const out = await chat({});
  assert.equal(out.reply, 'Noted.');
  assert.deepEqual(out.memoryUpdate, { set: { wake_time: '4:00 AM' }, remove: ['day_nap'] });
});

test('sends the chat topic to the model and returns the new one', async () => {
  replyText = 'Sure.\n```memory-json\n{"topic":"Physics optics revision","set":{},"remove":[]}\n```';
  const out = await chat({ topic: 'Math mock test', recentTopics: ['Sleep routine'] });
  assert.match(sent, /Current topic of this chat: Math mock test/);
  assert.match(sent, /Sleep routine/);
  assert.equal(out.topic, 'Physics optics revision');
  assert.equal(out.memoryUpdate, null);
  assert.equal(out.reply, 'Sure.');
});

test('strips an unclosed trailing memory-json fence and sanitizes remove keys', async () => {
  replyText = 'Here is your tip.\n```memory-json\n{"set":{"wake_time":"5:00 AM"';
  const truncated = await chat({});
  assert.equal(truncated.reply, 'Here is your tip.');
  assert.equal(truncated.memoryUpdate, null);

  replyText = 'Removed.\n```memory-json\n{"set":{},"remove":["  day_nap  ","day_nap","__proto__",""]}\n```';
  const removed = await chat({ topic: 'Math', recentTopics: ['Math', 'Physics', 'Physics'] });
  assert.deepEqual(removed.memoryUpdate, { set: {}, remove: ['day_nap'] });
  const recentLine = sent.match(/Topics of the student's other recent chats \(background only\): ([^"]+)/);
  assert.ok(recentLine && recentLine[1].includes('Physics') && !recentLine[1].includes('Math'));
});

test('strips malformed/unclosed plan fences and deduplicates routine slot IDs', async () => {
  replyText = 'Plan notes.\n```routine-json\n{"days":[{"key":"monday","slots":[{"start":"6:00 AM","title":"A"';
  const brokenRoutine = await chat({});
  assert.equal(brokenRoutine.reply, 'Plan notes.');
  assert.equal(brokenRoutine.routineProposal, null);

  replyText = 'Exam notes.\n```exam-plan-json\n{"examName":"Finals","examStartDate":"2027-02-01"';
  const brokenExam = await chat({});
  assert.equal(brokenExam.reply, 'Exam notes.');
  assert.equal(brokenExam.examPlanProposal, null);

  replyText = 'Updated.\n```routine-json\n{"summary":"Dup test","days":[{"key":"monday","slots":[{"id":"s1","start":"6:00 AM","title":"Math"},{"id":"s1","start":"7:00 AM","title":"Science"},{"start":"8:00 AM","title":"English"}]}]}\n```';
  const deduped = await chat({});
  const ids = deduped.routineProposal.days[0].slots.map((s: any) => s.id);
  assert.equal(new Set(ids).size, 3);
});

test('tidies a proposed day: time order, missing ends, overlaps', async () => {
  const slots = [
    { start: '9:00 AM', end: '10:00 AM', title: 'School' },
    { start: '12:30 AM', title: 'Sleep' },
    { start: '4:00 AM', title: 'Wake up' },
    { start: '5:00 AM', end: '9:30 AM', title: 'Physics', meta: 'Study · 270 min' },
  ];
  replyText = '```routine-json\n' + JSON.stringify({ days: [{ key: 'monday', slots }] }) + '\n```';
  const out = await chat({ nowTime: '4:10 AM' });
  assert.match(sent, /Current local time: 4:10 AM/);
  assert.deepEqual(
    out.routineProposal.days[0].slots.map((s: any) => [s.start, s.end, s.title]),
    [
      ['4:00 AM', '5:00 AM', 'Wake up'],
      ['5:00 AM', '9:00 AM', 'Physics'],
      ['9:00 AM', '10:00 AM', 'School'],
      ['12:30 AM', undefined, 'Sleep'],
    ]
  );
  assert.equal(out.routineProposal.days[0].slots[1].meta, 'Study · 240 min');
});

test('sends earlier messages as real conversation turns, newest message last', async () => {
  replyText = 'ok';
  await chat({
    chatSummary: 'Syllabus file: optics and electricity are pending',
    messages: [
      { role: 'user', text: 'I am weak in optics' },
      { role: 'assistant', text: 'Let us fix optics' },
      { role: 'user', text: 'explain that again' },
      { role: 'user', text: 'more simply' },
    ],
  });
  const body = JSON.parse(sent);
  assert.deepEqual(body.input.map((s: any) => s.type), ['user_input', 'model_output', 'user_input']);
  assert.equal(body.input[0].content[0].text, 'I am weak in optics');
  assert.deepEqual(body.input[2].content.map((c: any) => c.text), ['explain that again', 'more simply']);
  assert.match(body.system_instruction, /optics and electricity are pending/);
});

test('returns running chat notes and keeps non-string memory values', async () => {
  replyText = 'Ok.\n```memory-json\n{"topic":"Optics","chat_notes":"Explained lens formula","set":{"class_level":10,"subjects":["Math","Physics"]},"remove":[]}\n```';
  const out = await chat({});
  assert.equal(out.chatSummary, 'Explained lens formula');
  assert.deepEqual(out.memoryUpdate.set, { class_level: '10', subjects: 'Math, Physics' });
});

test('reads a memory block the model mislabelled as json', async () => {
  replyText = 'Ok.\n```json\n{"topic":"Sleep","set":{"wake_time":"4:00 AM"},"remove":[]}\n```';
  const out = await chat({});
  assert.equal(out.reply, 'Ok.');
  assert.deepEqual(out.memoryUpdate.set, { wake_time: '4:00 AM' });

  replyText = 'Got it.\n```json\n{"set":{"Wake Time":"4:30 AM","bedtime":"10:30 PM",},"remove":["wake_time"],}\n```';
  const out2 = await chat({});
  assert.equal(out2.reply, 'Got it.');
  assert.deepEqual(out2.memoryUpdate, {
    set: { wake_time: '4:30 AM', bed_time: '10:30 PM' },
    remove: [],
  });
});

test('uses medium thinking on gemini-helium and passes full live app context', async () => {
  replyText = 'Noted.';
  await chat({
    todayISO: '2027-01-02',
    scheduleExceptions: {
      '2027-01-03': {
        primaryFocus: 'Holiday mock test',
        slots: [{ start: '8:00 AM', end: '11:00 AM', title: 'Full Math mock' }],
      },
    },
    examContext: {
      examName: 'Madhyamik 2027',
      examStartDate: '2027-02-02',
      daysLeft: 31,
      secondaryExams: [{ title: 'Physics Unit Test', date: '2027-01-08', subject: 'Physics', syllabus: 'Optics' }],
    },
    upcomingTasks: [{ date: '2027-01-02', time: '18:00', subject: 'Math', title: 'Finish trigonometry', done: false }],
    recentSessions: [{ date: '2027-01-01', subject: 'Physics', topic: 'Lens formula', minutes: 45 }],
    recentChats: [{ title: 'Old chat', topic: 'Sleep schedule', summary: 'Agreed on 4 AM wake time' }],
  });
  const body = JSON.parse(sent);
  assert.equal(body.generation_config.thinking_level, 'medium');
  assert.match(body.system_instruction, /Holiday mock test/);
  assert.match(body.system_instruction, /Physics Unit Test/);
  assert.match(body.system_instruction, /Finish trigonometry/);
  assert.match(body.system_instruction, /Lens formula/);
  assert.match(body.system_instruction, /Agreed on 4 AM wake time/);
});

test('enables web search for Bengali/Banglish exam queries and short follow-ups', async () => {
  replyText = 'Checking official dates.';
  const out = await chat({
    researchMode: 'auto',
    messages: [
      { role: 'user', text: 'মাধ্যমিক পরীক্ষার রুটিন কবে বেরোবে?' },
      { role: 'assistant', text: 'আমি খুঁজে দেখছি।' },
      { role: 'user', text: 'তারিখটা আবার দেখো' },
    ],
  });
  assert.equal(out.searchUsed, true);
  const body = JSON.parse(sent);
  assert.deepEqual(body.tools, [{ type: 'google_search' }]);
});

test('keeps multiple date-specific exam days on the same weekday and warns on truncated plans', async () => {
  replyText = 'Exam plan ready.\n```exam-plan-json\n{"examName":"Finals","examStartDate":"2027-01-04","exams":[{"date":"2027-01-04","subject":"Math"}],"days":[{"date":"2027-01-04","slots":[{"start":"8:00 AM","title":"Math"}]},{"date":"2027-01-11","slots":[{"start":"8:00 AM","title":"Physics"},],},]}\n```';
  const examOut = await chat({});
  assert.equal(examOut.examPlanProposal.days.length, 2);
  assert.deepEqual(
    examOut.examPlanProposal.days.map((d: any) => d.date),
    ['2027-01-04', '2027-01-11']
  );

  replyText = 'Here is your updated plan:\n```routine-json\n{"days":[{"key":"monday","slots":[{"start":"6:00 AM","title":"Math"';
  const broken = await chat({});
  assert.equal(broken.routineProposal, null);
  assert.match(broken.verificationNotice, /Retry/i);
});

