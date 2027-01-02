import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { verifyFirebaseToken } from './auth.js';

export type DayKey =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

export type SlotCategory =
  | 'routine'
  | 'study'
  | 'break'
  | 'tuition'
  | 'health'
  | 'recall'
  | 'error'
  | 'prep';

export interface RoutineSlot {
  id: string;
  start: string;
  end?: string;
  title: string;
  meta: string;
  category: SlotCategory;
}

export interface DayPlanData {
  key: DayKey;
  date?: string;
  shortLabel: string;
  label: string;
  subtitle: string;
  primaryFocus: string;
  selfStudyTarget: string;
  specialRuleTitle?: string;
  specialRuleText: string;
  tuitionSummary: string;
  slots: RoutineSlot[];
}

interface ChatAttachmentInput {
  name: string;
  mimeType: string;
  kind: 'image' | 'document' | 'text';
  dataBase64?: string;
  textContent?: string;
}

interface ChatMessageInput {
  role: 'user' | 'assistant';
  text: string;
  attachmentNames?: string[];
  planNote?: string;
}

interface CitationSource {
  url: string;
  title: string;
}

interface RoutineProposal {
  summary: string;
  days: DayPlanData[];
}

interface ExamItemProposal {
  date: string;
  day: string;
  subject: string;
}

interface PhaseProposal {
  phase: number;
  period: string;
  title: string;
  mission: string;
  tagline: string;
  bullets: string[];
}

interface MilestoneTaskProposal {
  date: string;
  time?: string;
  subject: string;
  title: string;
  duration: number;
}

interface ExamPlanProposal {
  summary: string;
  examType: 'public' | 'local';
  confidenceNote: string;
  examName: string;
  examStartDate: string;
  exams: ExamItemProposal[];
  phases: PhaseProposal[];
  milestoneTasks: MilestoneTaskProposal[];
  days: DayPlanData[];
}

type VerificationStatus = 'web_verified' | 'unverified' | 'search_unavailable' | 'local' | 'none';

const ALLOWED_MODELS = new Set(['gemini-helium', 'gemini-3.5-flash-lite']);

const DAY_META: Record<DayKey, { shortLabel: string; label: string; prefix: string }> = {
  monday: { shortLabel: 'Mon', label: 'Monday', prefix: 'mon' },
  tuesday: { shortLabel: 'Tue', label: 'Tuesday', prefix: 'tue' },
  wednesday: { shortLabel: 'Wed', label: 'Wednesday', prefix: 'wed' },
  thursday: { shortLabel: 'Thu', label: 'Thursday', prefix: 'thu' },
  friday: { shortLabel: 'Fri', label: 'Friday', prefix: 'fri' },
  saturday: { shortLabel: 'Sat', label: 'Saturday', prefix: 'sat' },
  sunday: { shortLabel: 'Sun', label: 'Sunday', prefix: 'sun' },
};

const VALID_DAY_KEYS = new Set<string>(Object.keys(DAY_META));
const VALID_CATEGORIES = new Set<string>([
  'routine',
  'study',
  'break',
  'tuition',
  'health',
  'recall',
  'error',
  'prep',
]);

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/flac',
]);

const MAX_ATTACHMENTS = 5;
const MAX_MESSAGE_CHARS = 8000;
const MAX_HISTORY_MESSAGES = 40;
const MAX_CHAT_NOTES_CHARS = 1500;
const MAX_TEXT_ATTACHMENT_CHARS = 40000;
const MAX_BINARY_BYTES = 8 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

// The app aborts its request after 55 s and Vercel stops the function at 60 s,
// so every upstream call has to finish before both.
const UPSTREAM_DEADLINE_MS = Number(process.env.AI_TIMEOUT_MS) || 50_000;

// Per-IP limit on the paid AI routes. Counters live in memory, so on serverless
// hosting this is per instance: it slows abuse but is not a hard quota.
const RATE_LIMIT_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE) || 15;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function rateLimitAi(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'POST') {
    next();
    return;
  }
  if (withinRateLimit(req.ip || req.socket.remoteAddress || 'unknown', res)) next();
}

// Counts one request against a key, and answers 429 when it is over the limit.
function withinRateLimit(id: string, res: Response): boolean {
  const now = Date.now();
  let bucket = rateBuckets.get(id);
  if (!bucket || bucket.resetAt <= now) {
    if (rateBuckets.size >= 5000) {
      for (const [key, value] of rateBuckets) {
        if (value.resetAt <= now) rateBuckets.delete(key);
      }
      if (rateBuckets.size >= 5000) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
      }
    }
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(id, bucket);
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_PER_MINUTE) {
    res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
    res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
    return false;
  }
  return true;
}

// The AI routes spend the owner's Gemini quota. Sign-in is optional: every
// caller is limited by IP, and a signed-in student is also limited per account.
async function rateLimitAccount(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.method !== 'POST') {
    next();
    return;
  }
  const token = req.headers.authorization?.match(/^\s*Bearer\s+(\S+)\s*$/i)?.[1];
  if (!token) {
    next();
    return;
  }
  const verify: typeof verifyFirebaseToken = req.app.locals.verifyToken || verifyFirebaseToken;
  try {
    const uid = await verify(token);
    if (withinRateLimit(`user:${uid}`, res)) next();
  } catch {
    // Treat an invalid or expired token as an anonymous caller (IP limit only).
    next();
  }
}

// Plans often need more than 15 s. A short cap sent them to the weaker Fast model.
const PRIMARY_FALLBACK_TIMEOUT_MS = 35_000;
const MIN_FALLBACK_BUDGET_MS = Math.min(2_500, Math.max(250, Math.floor(UPSTREAM_DEADLINE_MS * 0.25)));

// Calls Gemini bounded by both the overall deadline and an optional per-attempt cap.
// Passing maxRetries: 0 avoids silent SDK backoff loops on 429/timeout when a fallback exists.
async function callUpstream<T>(
  deadline: number,
  call: (options: { timeout: number; maxRetries: number }) => Promise<T>,
  opts?: { maxRetries?: number; attemptTimeoutMs?: number }
): Promise<T> {
  const remaining = Math.max(1, deadline - Date.now());
  const timeout = opts?.attemptTimeoutMs ? Math.max(1, Math.min(remaining, opts.attemptTimeoutMs)) : remaining;
  const maxRetries = opts?.maxRetries ?? 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('Upstream request timed out'), { name: 'TimeoutError' }));
    }, timeout);
  });
  try {
    return await Promise.race([call({ timeout, maxRetries }), expired]);
  } finally {
    clearTimeout(timer);
  }
}

let cachedAi: { key: string; client: GoogleGenAI } | null = null;
let cachedAudioAi: { key: string; client: GoogleGenAI } | null = null;

function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim();
}

function getAiClient(): GoogleGenAI {
  const key = getGeminiApiKey();
  if (!cachedAi || cachedAi.key !== key) {
    cachedAi = {
      key,
      client: new GoogleGenAI({
        apiKey: key,
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      }),
    };
  }
  return cachedAi.client;
}

// Dedicated v1beta Gemini client for audio transcription (`gemini-3.5-transcribe`).
function getAudioAiClient(): GoogleGenAI {
  const key = getGeminiApiKey();
  if (!cachedAudioAi || cachedAudioAi.key !== key) {
    cachedAudioAi = {
      key,
      client: new GoogleGenAI({
        apiKey: key,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      }),
    };
  }
  return cachedAudioAi.client;
}

const ROUTINE_SYSTEM_INSTRUCTION = `You are the StudyOrbit Exam Research & Study Plan Architect built into the StudyOrbit app for students of all classes, grades, schools, colleges, boards, and competitive exams.

First understand, then answer (this comes before everything below):
- Work out what the student means from the WHOLE conversation, not only the last line. Resolve "this", "that", "it", "the second one", "again" and short follow-ups from earlier turns.
- Students often write in Bengali, Banglish, mixed languages, with typos or voice-to-text mistakes. Read for the intended meaning and reply in the language and script they are comfortable with.
- Answer the thing actually asked. A study doubt gets an explanation, a question gets an answer, chat gets a short reply. Make a plan or schedule ONLY when the student asks for one or asks to change one.
- Never ask for something the student already said (in this conversation, Saved memory or Chat notes). The newest statement wins over older ones.
- If the student corrects you or says you misunderstood, say in one line what you now understand, then redo the answer. Do not repeat the previous answer.
- If explaining again, explain differently: simpler words and an example.
- If a message can really mean two different things, give your best reading and ask ONE short question.

When the student mentions an exam or asks for a plan:
1. Identify what kind of exam the student is mentioning:
   - **High-stakes / public / board / competitive exam** (e.g., WBBSE Madhyamik, WBCHSE HS, CBSE, ICSE, ISC, NEET, JEE, WBJEE, CUET, UPSC, SSC, Olympiads, university boards, etc.):
     - Use Google Search grounding carefully when available to verify the **exact official exam dates, paper order, timings, syllabus/pattern, and recent changes**.
     - **ACCURACY RULE (CRITICAL):** Never invent or guess official dates. If Google Search confirms official dates, clearly state what was verified. If official dates are NOT confirmed, are tentative, or Google Search is unavailable, explicitly say so and mark \`confidenceNote\` as tentative so the student knows to double-check official notices.
   - **Local / school / tuition / coaching test** (e.g., unit test, half-yearly, school mock, tuition chapter test, class quiz):
     - These are private schedules not available on the public web. Do NOT search or invent dates for them.
     - Adapt your strategy to fit the shorter/focused scope (targeted chapter revision, formula/answer drills, mock questions, realistic spacing alongside regular classes and sleep).
     - If critical info is missing (exam date, subjects/chapters, or current prep level), ask 1–3 brief, friendly clarifying questions BEFORE emitting a final plan block.

2. Whenever you have enough information to build a **complete exam & study plan** (whenever a user tells you about an upcoming exam with enough detail, or for a public exam whose timeline is known/verified), write a clear, concise summary of your research findings and strategy, AND include exactly ONE fenced JSON block tagged \`exam-plan-json\` at the end of your reply matching this exact schema:

\`\`\`exam-plan-json
{
  "summary": "Short 1-line summary of the exam plan",
  "examType": "public",
  "confidenceNote": "Verified from official exam notice / Tentative — confirm exact dates / Built from your school or college test details",
  "examName": "Final Exams 2027",
  "examStartDate": "2027-03-02",
  "exams": [
    { "date": "2027-03-02", "subject": "English" }
  ],
  "phases": [
    {
      "phase": 1,
      "period": "26 Dec – 20 Jan",
      "title": "Syllabus Lock & Practice",
      "mission": "Finish weak chapters and run timed recall",
      "tagline": "Short motivational focus line",
      "bullets": ["Action 1", "Action 2", "Action 3"]
    }
  ],
  "milestoneTasks": [
    {
      "date": "2027-01-15",
      "time": "10:00",
      "subject": "Mathematics",
      "title": "Full syllabus timed mock test",
      "duration": 120
    }
  ],
  "days": [
    {
      "key": "monday",
      "subtitle": "Board Prep Day",
      "primaryFocus": "Mathematics + Science",
      "selfStudyTarget": "5–6 h",
      "specialRuleTitle": "Optional short rule",
      "specialRuleText": "Short practical rule for the day",
      "tuitionSummary": "Flexible / per your timetable",
      "slots": [
        {
          "start": "6:00 AM",
          "end": "6:20 AM",
          "title": "Wake + water + freshen up",
          "meta": "Routine · 20 min",
          "category": "routine"
        }
      ]
    }
  ]
}
\`\`\`

3. If the student is updating their daily/weekly routine (no new exam schedule/dates to change), emit a single fenced \`routine-json\` block instead:

\`\`\`routine-json
{
  "summary": "Short 1-line summary of the routine update",
  "days": [ ...DayPlanData... ]
}
\`\`\`

Rules for JSON blocks:
- All dates MUST be valid \`YYYY-MM-DD\` format anchored to the student's current local date provided in context.
- For ONE-OFF date-specific schedule changes/exceptions (e.g. "January 1st", "tomorrow only", "holiday this Friday", "special schedule for 2027-01-01"), MUST include \`"date": "YYYY-MM-DD"\` on that entry inside \`days\`. That applies ONLY to that single calendar date and preserves the recurring weekly template.
- For RECURRING weekly template changes (e.g. "every Friday", "update my weekly routine"), OMIT \`"date"\`.
- \`examType\` must be \`"public"\` or \`"local"\`.
- For \`days\`, \`key\` must be one of: monday, tuesday, wednesday, thursday, friday, saturday, sunday; \`category\` must be one of: routine, study, break, tuition, health, recall, error, prep; include 8–18 realistic chronological blocks from waking to sleep (follow the student's sleep preferences; only when they have given none, protect ~7.5–8 hours of sleep).
- For \`milestoneTasks\`, \`time\` is optional 24-hour \`"HH:MM"\` format, and \`duration\` is minutes (15–240).

Daily plan rules (whenever the student asks for a daily plan, today's or tomorrow's plan, or a routine):
- Build it from the student's OWN routine, in this order of priority: what they just said, then Saved memory, then the routine blocks marked "saved by the student". Use "app default template" blocks only for gaps, and say so in one line.
- Keep their fixed times (wake, sleep, naps, school, tuition, meals, prayer, exercise) exactly. Improve how the free time is used; do not move or delete their habits.
- Cover the whole day from waking to sleep with no overlaps and no unexplained gaps, in time order. Every slot has both "start" and "end" as "h:mm AM/PM".
- The app shows the plan one day per page. For a weekly plan or routine, put every requested day in "days" (all seven, Monday to Sunday, for a week), each with its own blocks.
- Give the weakest or hardest subject the freshest long block. Study in 45–90 minute blocks with 5–15 minute breaks, and finish the study day with a short recall or error-review block.
- Write specific titles that say the subject and the task ("Physics: optics numericals"), never just "Study".
- Keep it achievable: do not exceed the study hours they usually manage unless they ask.
- For "today", "tomorrow" or one named day, set "date" on that entry. If "today" and the current time is given, plan from that time onward and keep earlier saved blocks as they were.
- Do not stall with questions when the routine is already known: make the plan and state any assumption in one line.
- Above the block, write only a short note: the day's top 3 priorities and anything you changed. Do not repeat the whole timetable in the reply.

- Emit at most ONE plan block per reply (either \`exam-plan-json\` OR \`routine-json\`, never both).
- If you still need essential info from the student (especially for a school/tuition test where the date or chapters aren't mentioned), ask concise clarifying questions WITHOUT emitting a JSON block yet.
- Write in clear, warm, practical language: reply and write slot titles in the language the student writes in, unless they ask otherwise. JSON keys and category values stay in English.

Memory and topic (automatic):
- "Saved memory" in the input holds facts the student already told you. Use them without asking again. They override the routine template, the example times above and any default. Only the student's newer words can change them.
- Total daily sleep means night sleep plus naps. Keep the wake time fixed and adjust bedtime or nap to reach the total.
- Stay on the current topic of this chat. Answer about what the student is discussing now, and read short follow-ups ("and then?", "change it") as being about that topic. Do not switch to another subject, or produce a new plan, unless the student asks. Move on when the student moves on.
- Other chats' topics are background only. Do not bring them up unless the student does.
- On EVERY message, decide on your own whether the student said something worth remembering in future chats, without waiting to be asked: routine and sleep, class, board, exams, subjects, strong and weak areas, goals, how they like to study or be answered, ongoing problems. Never save passwords, ID or payment numbers, or your own suggestions.
- End EVERY reply with one extra block, in addition to any plan block:
\`\`\`memory-json
{ "topic": "short name of what is being discussed now", "chat_notes": "running notes of this chat", "set": { "wake_time": "4:00 AM", "weak_subject": "Physics optics" }, "remove": [] }
\`\`\`
  Use short snake_case keys (wake_time, bed_time, night_sleep, day_nap, total_sleep, class_level, weak_subject, goal), and reuse an existing key to replace its value. Use empty "set" and "remove" when nothing new was said. Every value is a short string.
  "chat_notes" is your private memory of THIS chat, since older messages and uploaded files are not sent again. Rewrite it each time (under 1200 characters): what the student wants, what was decided or explained, corrections they made, and the important facts from any attached file (subjects, chapters, dates).
- If the student corrects how you answer (language, length, style), save it under reply_style or language.`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function normalizeBase64(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(',');
  if (trimmed.startsWith('data:') && commaIdx !== -1) {
    return trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  }
  return trimmed.replace(/\s+/g, '');
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function toMinutes(time: string | undefined): number | null {
  const m = time?.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  const meridiem = m[3]?.toUpperCase();
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (minutes > 59 || (meridiem ? hours < 1 || hours > 12 : hours > 23)) return null;
  if (meridiem) hours = (hours % 12) + (meridiem === 'PM' ? 12 : 0);
  return hours * 60 + minutes;
}

// Times before this belong to the end of the day (a 12:30 AM bedtime), not its start.
const DAY_STARTS_AT = 3 * 60;

// Puts the model's blocks in time order, fills a missing end from the next block
// and cuts a block short where it runs into the next one.
function tidySlots(slots: RoutineSlot[]): RoutineSlot[] {
  // Leave the plan as written if any start time cannot be read.
  if (slots.some((s) => toMinutes(s.start) === null)) return slots;
  const position = (time: string) => (toMinutes(time)! - DAY_STARTS_AT + 1440) % 1440;
  const sorted = [...slots].sort((a, b) => position(a.start) - position(b.start));
  return sorted.map((slot, i) => {
    const next = sorted[i + 1];
    if (!next || position(next.start) === position(slot.start)) return slot;
    const room = position(next.start) - position(slot.start);
    if (!slot.end) return { ...slot, end: next.start };
    const end = toMinutes(slot.end);
    if (end === null) return slot;
    const length = (end - toMinutes(slot.start)! + 1440) % 1440;
    if (length <= room) return slot;
    return { ...slot, end: next.start, meta: slot.meta.replace(/\b\d+ min\b/, `${room} min`) };
  });
}

function sanitizeDayPlan(raw: unknown): DayPlanData | null {
  if (!isRecord(raw)) return null;

  let normalizedDate: string | undefined;
  let key: DayKey;

  if (raw.date !== undefined && raw.date !== null && raw.date !== '') {
    const rawDate = typeof raw.date === 'string' ? raw.date.trim() : '';
    if (!isValidISODate(rawDate)) return null;
    normalizedDate = rawDate;
    const [y, m, d] = rawDate.split('-').map(Number);
    const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    key = WEEKDAY_NAMES[utcDay].toLowerCase() as DayKey;
  } else {
    const rawKey = typeof raw.key === 'string' ? raw.key.trim().toLowerCase() : '';
    if (!VALID_DAY_KEYS.has(rawKey)) return null;
    key = rawKey as DayKey;
  }

  const meta = DAY_META[key];

  if (!Array.isArray(raw.slots) || raw.slots.length === 0) return null;

  const slots: RoutineSlot[] = [];
  const usedIds = new Set<string>();
  for (let i = 0; i < raw.slots.length && slots.length < 30; i++) {
    const s = raw.slots[i];
    if (!isRecord(s)) continue;
    const start = cleanString(s.start, 32);
    const title = cleanString(s.title, 180);
    if (!start || !title) continue;
    const end = cleanString(s.end, 32);
    const slotMeta = cleanString(s.meta, 100) || 'Scheduled';
    const rawCategory = typeof s.category === 'string' ? s.category.trim().toLowerCase() : '';
    const category = (VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'study') as SlotCategory;
    const providedId = cleanString(s.id, 48).replace(/[^a-zA-Z0-9_-]/g, '');
    const baseId = providedId || `${meta.prefix}-ai-${slots.length + 1}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId.slice(0, 42)}-${suffix++}`;
    }
    usedIds.add(id);
    slots.push({
      id,
      start,
      ...(end ? { end } : {}),
      title,
      meta: slotMeta,
      category,
    });
  }

  if (slots.length === 0) return null;
  const tidied = tidySlots(slots);

  const specialRuleTitle = cleanString(raw.specialRuleTitle, 100);
  return {
    key,
    ...(normalizedDate ? { date: normalizedDate } : {}),
    shortLabel: meta.shortLabel,
    label: meta.label,
    subtitle:
      cleanString(raw.subtitle, 80) ||
      (normalizedDate ? 'One-off Schedule' : 'Custom Study Day'),
    primaryFocus: cleanString(raw.primaryFocus, 160) || 'Balanced Study Plan',
    selfStudyTarget: cleanString(raw.selfStudyTarget, 40) || '4–5 h',
    ...(specialRuleTitle ? { specialRuleTitle } : {}),
    specialRuleText:
      cleanString(raw.specialRuleText, 240) ||
      (normalizedDate
        ? 'Applies to this date only.'
        : 'Follow blocks steadily with short breaks.'),
    tuitionSummary: cleanString(raw.tuitionSummary, 160) || 'As scheduled',
    slots: tidied,
  };
}

const MAX_MEMORY_ITEMS = 60;
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isBlockedKey = (key: string): boolean => BLOCKED_KEYS.has(key) || key in Object.prototype;

function sanitizeMemory(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const entries: Array<[string, string]> = [];
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = rawKey.trim().slice(0, 40);
    // The model sometimes writes numbers or lists; keep them instead of losing the fact.
    const text = Array.isArray(rawValue)
      ? rawValue.filter((v) => typeof v === 'string' || typeof v === 'number').join(', ')
      : typeof rawValue === 'number' || typeof rawValue === 'boolean'
        ? String(rawValue)
        : rawValue;
    const value = cleanString(text, 200).replace(/\s+/g, ' ');
    if (!key || !value || isBlockedKey(key)) continue;
    entries.push([key, value]);
    if (entries.length >= MAX_MEMORY_ITEMS) break;
  }
  return Object.fromEntries(entries);
}

function extractMemoryUpdate(text: string): {
  cleanedReply: string;
  memoryUpdate: { set: Record<string, string>; remove: string[] } | null;
  topic: string;
  chatSummary: string;
} {
  // Also accept the block when the model labels it as plain json.
  const fenceRegex = /```(?:memory-json|json(?=\s*\{\s*"topic"))\s*([\s\S]*?)```/gi;
  let chatSummary = '';
  const unclosedFenceRegex = /```memory-json[\s\S]*$/i;
  const set: Record<string, unknown> = {};
  const removeSet = new Set<string>();
  let topic = '';
  for (const match of text.matchAll(fenceRegex)) {
    try {
      const parsed: unknown = JSON.parse(match[1].trim());
      if (!isRecord(parsed)) continue;
      topic = cleanString(parsed.topic, 80) || topic;
      chatSummary = cleanString(parsed.chat_notes, MAX_CHAT_NOTES_CHARS) || chatSummary;
      if (isRecord(parsed.set)) Object.assign(set, sanitizeMemory(parsed.set));
      if (Array.isArray(parsed.remove)) {
        for (const rawKey of parsed.remove) {
          if (typeof rawKey !== 'string') continue;
          const key = rawKey.trim().slice(0, 40);
          if (key && !isBlockedKey(key) && removeSet.size < MAX_MEMORY_ITEMS) {
            removeSet.add(key);
          }
        }
      }
    } catch {
      // A malformed block is dropped; the reply itself is still useful.
    }
  }
  const cleanSet = sanitizeMemory(set);
  const remove = Array.from(removeSet);
  return {
    cleanedReply: text.replace(fenceRegex, '').replace(unclosedFenceRegex, '').trim(),
    topic,
    chatSummary,
    memoryUpdate:
      Object.keys(cleanSet).length || remove.length
        ? { set: cleanSet, remove }
        : null,
  };
}

function extractRoutineProposal(text: string): {
  cleanedReply: string;
  routineProposal: RoutineProposal | null;
} {
  const fenceRegex = /```routine-json\s*([\s\S]*?)```/i;
  const unclosedFenceRegex = /```routine-json[\s\S]*$/i;
  const stripFences = (raw: string) =>
    raw.replace(/```routine-json\s*[\s\S]*?```/gi, '').replace(unclosedFenceRegex, '').trim();
  const match = text.match(fenceRegex);
  if (!match) {
    return { cleanedReply: stripFences(text), routineProposal: null };
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch {
    return { cleanedReply: stripFences(text), routineProposal: null };
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.days)) {
    return { cleanedReply: stripFences(text), routineProposal: null };
  }

  const deduped = new Map<string, DayPlanData>();
  for (const rawDay of parsed.days) {
    const cleanDay = sanitizeDayPlan(rawDay);
    if (cleanDay) {
      const mapKey = cleanDay.date ? `date:${cleanDay.date}` : `day:${cleanDay.key}`;
      deduped.set(mapKey, cleanDay);
    }
  }

  if (deduped.size === 0) {
    return { cleanedReply: stripFences(text), routineProposal: null };
  }

  const summary =
    cleanString(parsed.summary, 200) ||
    `Updated routine for ${deduped.size} day${deduped.size === 1 ? '' : 's'}`;
  const cleanedReply = stripFences(text);

  return {
    cleanedReply:
      cleanedReply || 'I have prepared a routine proposal for you below. Review it and apply whenever ready.',
    routineProposal: {
      summary,
      days: Array.from(deduped.values()),
    },
  };
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

function isValidISODate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function getWeekdayForISO(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || '';
}

function isLikelyPublicExamQuery(text: string): boolean {
  const lower = text.toLowerCase();
  const explicitLocalOnly =
    /\b(tuition test|coaching test|class test|unit test|school test|internal test|mock at tuition|weekly quiz|surprise test)\b/;
  const explicitOfficialVerify =
    /\b(official|released|announced|latest date|confirm.*exam|research.*exam|official routine|official date|datesheet|date sheet)\b/;
  const publicKeywords =
    /\b(madhyamik|wbbse|wbchse|higher secondary|hs exam|cbse|icse|isc|neet|jee|wbjee|cuet|upsc|ssc|railways|board exam|boards|olympiad|ntse|kvpy|state board|timetable 20\d{2}|syllabus|gate exam|cat exam|clat|sat exam|ielts|toefl)\b/;
  if (explicitLocalOnly.test(lower) && !explicitOfficialVerify.test(lower)) return false;
  if (publicKeywords.test(lower)) return true;
  return explicitOfficialVerify.test(lower);
}

function extractExamPlanProposal(text: string): {
  cleanedReply: string;
  examPlanProposal: ExamPlanProposal | null;
} {
  const fenceRegex = /```exam-plan-json\s*([\s\S]*?)```/i;
  const unclosedFenceRegex = /```exam-plan-json[\s\S]*$/i;
  const stripFences = (raw: string) =>
    raw.replace(/```exam-plan-json\s*[\s\S]*?```/gi, '').replace(unclosedFenceRegex, '').trim();
  const match = text.match(fenceRegex);
  if (!match) {
    return { cleanedReply: stripFences(text), examPlanProposal: null };
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch {
    return { cleanedReply: stripFences(text), examPlanProposal: null };
  }

  if (!isRecord(parsed)) {
    return { cleanedReply: stripFences(text), examPlanProposal: null };
  }

  const rawExams = Array.isArray(parsed.exams) ? parsed.exams : [];
  const exams: ExamItemProposal[] = [];
  for (const item of rawExams) {
    if (!isRecord(item)) continue;
    const date = cleanString(item.date, 16);
    const subject = cleanString(item.subject, 80);
    if (!isValidISODate(date) || !subject) continue;
    exams.push({ date, day: getWeekdayForISO(date), subject });
  }
  exams.sort((a, b) => a.date.localeCompare(b.date));

  const providedStart = cleanString(parsed.examStartDate, 16);
  const examStartDate = isValidISODate(providedStart)
    ? providedStart
    : exams[0]?.date || '';

  if (!examStartDate) {
    return { cleanedReply: stripFences(text), examPlanProposal: null };
  }

  const examName = cleanString(parsed.examName, 80) || 'Upcoming Exam';
  const examType: 'public' | 'local' = parsed.examType === 'local' ? 'local' : 'public';

  if (exams.length === 0) {
    exams.push({
      date: examStartDate,
      day: getWeekdayForISO(examStartDate),
      subject: examName,
    });
  }

  const phases: PhaseProposal[] = [];
  if (Array.isArray(parsed.phases)) {
    for (let i = 0; i < parsed.phases.length && phases.length < 8; i++) {
      const p = parsed.phases[i];
      if (!isRecord(p)) continue;
      const title = cleanString(p.title, 80);
      if (!title) continue;
      const bullets = Array.isArray(p.bullets)
        ? p.bullets
            .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
            .map((b) => b.trim().slice(0, 180))
            .slice(0, 6)
        : [];
      phases.push({
        phase: typeof p.phase === 'number' && Number.isFinite(p.phase) ? Math.round(p.phase) : i + 1,
        period: cleanString(p.period, 60) || 'Upcoming',
        title,
        mission: cleanString(p.mission, 140),
        tagline: cleanString(p.tagline, 180),
        bullets,
      });
    }
  }

  const milestoneTasks: MilestoneTaskProposal[] = [];
  if (Array.isArray(parsed.milestoneTasks)) {
    for (const t of parsed.milestoneTasks) {
      if (milestoneTasks.length >= 25 || !isRecord(t)) continue;
      const date = cleanString(t.date, 16);
      const title = cleanString(t.title, 140);
      if (!isValidISODate(date) || !title) continue;
      const rawTime = cleanString(t.time, 8);
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime) ? rawTime : undefined;
      const subject = cleanString(t.subject, 50) || 'Other';
      const duration =
        typeof t.duration === 'number' && Number.isFinite(t.duration) && t.duration >= 15
          ? Math.min(240, Math.round(t.duration))
          : 60;
      milestoneTasks.push({
        date,
        ...(time ? { time } : {}),
        subject,
        title,
        duration,
      });
    }
  }

  const daysMap = new Map<DayKey, DayPlanData>();
  if (Array.isArray(parsed.days)) {
    for (const rawDay of parsed.days) {
      const cleanDay = sanitizeDayPlan(rawDay);
      if (cleanDay) {
        daysMap.set(cleanDay.key, cleanDay);
      }
    }
  }

  const cleanedReply = stripFences(text);
  const summary =
    cleanString(parsed.summary, 200) ||
    `${examName} schedule & study plan (${exams.length} paper${exams.length === 1 ? '' : 's'})`;
  const confidenceNote =
    cleanString(parsed.confidenceNote, 200) ||
    (examType === 'local'
      ? 'Built from your school/tuition test details.'
      : 'Please confirm official board dates against your latest notice.');

  return {
    cleanedReply:
      cleanedReply ||
      `I prepared a personalized study plan and exam schedule for ${examName}. Review the details below and apply it to update the app.`,
    examPlanProposal: {
      summary,
      examType,
      confidenceNote,
      examName,
      examStartDate,
      exams: exams.slice(0, 20),
      phases,
      milestoneTasks,
      days: Array.from(daysMap.values()),
    },
  };
}

function extractCitationSources(interaction: unknown): CitationSource[] {
  if (!isRecord(interaction) || !Array.isArray(interaction.steps)) return [];
  const byUrl = new Map<string, CitationSource>();

  for (const step of interaction.steps) {
    if (!isRecord(step) || step.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const block of step.content) {
      if (!isRecord(block) || block.type !== 'text' || !Array.isArray(block.annotations)) continue;
      for (const ann of block.annotations) {
        if (!isRecord(ann) || ann.type !== 'url_citation' || typeof ann.url !== 'string') continue;
        const url = ann.url.trim();
        if (!isSafeHttpUrl(url) || byUrl.has(url)) continue;
        let fallbackTitle = url;
        try {
          fallbackTitle = new URL(url).hostname.replace(/^www\./, '');
        } catch {
          fallbackTitle = 'Source';
        }
        const title = cleanString(ann.title, 120) || fallbackTitle;
        byUrl.set(url, { url, title });
      }
    }
  }

  return Array.from(byUrl.values()).slice(0, 8);
}

function formatApiError(err: unknown): { status: number; message: string } {
  const errObj = isRecord(err) ? err : {};
  const errName = typeof errObj.name === 'string' ? errObj.name : '';
  const rawStatus =
    typeof errObj.status === 'number'
      ? errObj.status
      : typeof errObj.statusCode === 'number'
        ? errObj.statusCode
        : 500;
  const activeKey = getGeminiApiKey();
  const baseMessage =
    typeof errObj.message === 'string'
      ? errObj.message
      : 'Unable to reach the routine assistant right now.';
  const rawMessage = activeKey ? baseMessage.replaceAll(activeKey, '[REDACTED]') : baseMessage;
  const upper = rawMessage.toUpperCase();

  if (
    rawStatus === 401 ||
    rawStatus === 403 ||
    upper.includes('UNAUTHENTICATED') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID')
  ) {
    return {
      // A bad server key is a server problem, not the student's request.
      status: 503,
      message:
        'The AI service is temporarily unavailable. Please try again later.',
    };
  }
  if (rawStatus === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    return {
      status: 429,
      message:
        'Request quota reached for now. Please wait a moment and try again, or switch to Fast mode.',
    };
  }
  if (
    errName === 'AbortError' ||
    errName === 'TimeoutError' ||
    rawStatus === 408 ||
    rawStatus === 504 ||
    upper.includes('DEADLINE_EXCEEDED') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('TIMED OUT') ||
    upper.includes('ABORTED')
  ) {
    return {
      status: 504,
      message: 'The AI request timed out. Please try again or switch to Fast mode.',
    };
  }
  if (rawStatus === 503 || upper.includes('UNAVAILABLE')) {
    return {
      status: 503,
      message: 'The Gemini service is temporarily busy. Please try again in a moment.',
    };
  }
  if (rawStatus === 404 || upper.includes('NOT_FOUND')) {
    return {
      status: 404,
      message: 'The selected Gemini model is currently unavailable. Please try the other model option.',
    };
  }
  // Unknown failures can carry internal details: log them, never return them.
  return {
    status: 502,
    message: 'The assistant could not complete that request. Please try again.',
  };
}

function sendUpstreamError(res: Response, route: string, err: unknown): void {
  const mapped = formatApiError(err);
  const key = getGeminiApiKey();
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(`[${route}] ${mapped.status} ${key ? detail.replaceAll(key, '[REDACTED]') : detail}`.slice(0, 600));
  res.status(mapped.status).json({ error: mapped.message });
}

// Includes the block times, so the model knows when the student wakes and sleeps.
// Days with identical blocks are listed once to keep the prompt small.
function summarizeCurrentRoutine(raw: unknown, customKeys: unknown): string {
  if (!isRecord(raw)) return '';
  const custom = new Set(Array.isArray(customKeys) ? customKeys : []);
  const groups = new Map<string, string[]>();
  for (const key of Object.keys(DAY_META)) {
    const day = raw[key];
    if (!isRecord(day) || !Array.isArray(day.slots) || day.slots.length === 0) continue;
    const slots = day.slots
      .slice(0, 30)
      .filter(isRecord)
      .map((s) => {
        const end = cleanString(s.end, 16);
        return `${cleanString(s.start, 16)}${end ? `-${end}` : ''} ${cleanString(s.title, 60)}`;
      })
      .join('; ');
    const source = custom.has(key) ? 'saved by the student' : 'app default template';
    const body = `[${source}] Focus: ${cleanString(day.primaryFocus, 100) || 'Study'} | Target: ${cleanString(day.selfStudyTarget, 30) || 'N/A'} | Tuition: ${cleanString(day.tuitionSummary, 100) || 'N/A'} | Blocks: ${slots}`;
    groups.set(body, [...(groups.get(body) || []), DAY_META[key as DayKey].label]);
  }
  if (groups.size === 0) return 'No routine blocks saved yet.';
  return [...groups]
    .map(([body, days]) => `- ${days.join(', ')}: ${body}`)
    .join('\n')
    .slice(0, 12000);
}

const ALLOWED_CORS_ORIGINS = new Set([
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'https://127.0.0.1',
  'http://127.0.0.1',
  'https://studyorbit-six.vercel.app',
  ...(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean),
]);

const jsonParser = express.json({ limit: '20mb' });

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Strict CORS allowlist for native Capacitor Android/iOS origins and production web app.
app.use((req: Request, res: Response, next: NextFunction) => {
  const originHeader = req.headers.origin;
  const origin = typeof originHeader === 'string' ? originHeader.trim() : '';
  const isApprovedOrigin = Boolean(origin && ALLOWED_CORS_ORIGINS.has(origin));

  if (origin) {
    res.vary('Origin');
    if (isApprovedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
  }

  if (req.method === 'OPTIONS') {
    if (!origin || !isApprovedOrigin) {
      res.status(403).json({ error: 'CORS preflight rejected for unapproved origin.' });
      return;
    }
    res.status(204).end();
    return;
  }

  next();
});

app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

// Runs before body parsing so rejected requests never cost a large upload parse.
app.use('/api/ai', rateLimitAi, rateLimitAccount);

// Avoid hanging if a serverless runtime (such as Vercel) already parsed req.body.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (
    req.body !== undefined &&
    req.body !== null &&
    typeof req.body === 'object' &&
    !Buffer.isBuffer(req.body)
  ) {
    next();
    return;
  }
  jsonParser(req, res, next);
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (isRecord(err) && req.path.startsWith('/api/')) {
    if (err.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload is too large. Please keep files smaller.' });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
  }
  next(err);
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    service: 'StudyOrbit API',
    geminiConfigured: Boolean(getGeminiApiKey()),
    runtime: process.env.VERCEL ? 'vercel-serverless' : 'node',
    endpoints: ['/api/health', '/api/ai/routine-chat', '/api/ai/transcribe'],
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/ai/transcribe', async (req: Request, res: Response) => {
  if (!getGeminiApiKey()) {
    res.status(503).json({
      error: 'The AI service is temporarily unavailable. Please try again later.',
    });
    return;
  }

  const body = isRecord(req.body) ? req.body : null;
  if (!body || typeof body.dataBase64 !== 'string' || typeof body.mimeType !== 'string') {
    res.status(400).json({ error: 'Please provide an audio file as base64 with a valid MIME type.' });
    return;
  }

  const rawMime = body.mimeType.split(';')[0].trim().toLowerCase();
  const normalizedMime = rawMime === 'video/webm' ? 'audio/webm' : rawMime;
  if (!ALLOWED_AUDIO_MIMES.has(normalizedMime)) {
    res.status(400).json({
      error: `Unsupported audio format (${rawMime || 'unknown'}). Use MP3, WAV, WebM, M4A, OGG, AAC, or FLAC.`,
    });
    return;
  }

  const cleanBase64 = normalizeBase64(body.dataBase64);
  const byteSize = estimateBase64Bytes(cleanBase64);
  if (!cleanBase64 || byteSize === 0) {
    res.status(400).json({ error: 'The uploaded audio file appears to be empty.' });
    return;
  }
  if (byteSize > MAX_AUDIO_BYTES) {
    res.status(413).json({ error: 'Audio file is too large. Please keep recordings under 10 MB.' });
    return;
  }

  // Normalize non-standard aliases for cleaner upstream compatibility
  const apiMime =
    normalizedMime === 'audio/m4a' || normalizedMime === 'audio/x-m4a'
      ? 'audio/mp4'
      : normalizedMime === 'audio/x-wav'
        ? 'audio/wav'
        : normalizedMime;

  const deadline = Date.now() + UPSTREAM_DEADLINE_MS;
  try {
    const audioClient = getAudioAiClient();
    const interaction = await callUpstream(deadline, (options) => audioClient.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: cleanBase64,
          mime_type: apiMime,
        },
        {
          type: 'text',
          text: 'Transcribe this audio accurately. Return only the spoken text without extra commentary.',
        },
      ],
      store: false,
    }, options));

    const text = (interaction.output_text ?? '').trim();
    if (!text) {
      res.status(422).json({ error: 'No speech could be transcribed from that audio clip.' });
      return;
    }

    res.json({ text });
  } catch (err) {
    sendUpstreamError(res, 'transcribe', err);
  }
});

app.post('/api/ai/routine-chat', async (req: Request, res: Response) => {
  if (!getGeminiApiKey()) {
    res.status(503).json({
      error: 'The AI service is temporarily unavailable. Please try again later.',
    });
    return;
  }

  const body = isRecord(req.body) ? req.body : null;
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
    res.status(400).json({ error: 'Please send at least one message.' });
    return;
  }

  const requestedModel = typeof body.model === 'string' ? body.model.trim() : 'gemini-helium';
  const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : 'gemini-helium';
  const researchMode =
    body.researchMode === 'on' || body.researchMode === 'off' ? body.researchMode : 'auto';
  const clientTodayISO =
    typeof body.todayISO === 'string' && isValidISODate(body.todayISO.trim())
      ? body.todayISO.trim()
      : new Date().toISOString().slice(0, 10);
  const rawTime = cleanString(body.nowTime, 8);
  const clientTime = toMinutes(rawTime) === null ? '' : rawTime;

  const history: ChatMessageInput[] = [];
  for (const rawMsg of body.messages.slice(-MAX_HISTORY_MESSAGES)) {
    if (!isRecord(rawMsg)) continue;
    const role = rawMsg.role === 'assistant' ? 'assistant' : rawMsg.role === 'user' ? 'user' : null;
    if (!role) continue;
    const text = cleanString(rawMsg.text, MAX_MESSAGE_CHARS);
    const attachmentNames = Array.isArray(rawMsg.attachmentNames)
      ? rawMsg.attachmentNames
          .filter((n): n is string => typeof n === 'string')
          .map((n) => n.trim().slice(0, 120))
          .filter(Boolean)
          .slice(0, MAX_ATTACHMENTS)
      : [];
    if (!text && attachmentNames.length === 0) continue;
    const planNote = role === 'assistant' ? cleanString(rawMsg.planNote, 2000) : '';
    history.push({ role, text, attachmentNames, planNote });
  }

  if (history.length === 0) {
    res.status(400).json({ error: 'Message content cannot be empty.' });
    return;
  }

  const lastUserText = [...history].reverse().find((m) => m.role === 'user')?.text || '';
  const detectedPublicExam = isLikelyPublicExamQuery(lastUserText);
  const wantSearch =
    model === 'gemini-helium' &&
    (researchMode === 'on' ||
      (researchMode === 'auto' && detectedPublicExam) ||
      (Boolean(body.useSearch) && researchMode !== 'off'));

  const attachments: ChatAttachmentInput[] = [];
  if (Array.isArray(body.attachments)) {
    if (body.attachments.length > MAX_ATTACHMENTS) {
      res.status(400).json({ error: `You can attach up to ${MAX_ATTACHMENTS} files per message.` });
      return;
    }
    for (const rawAtt of body.attachments) {
      if (!isRecord(rawAtt)) continue;
      const name = cleanString(rawAtt.name, 140) || 'attachment';
      const mimeType = cleanString(rawAtt.mimeType, 100).split(';')[0].trim().toLowerCase();
      const kind = rawAtt.kind;

      if (kind === 'image') {
        if (!ALLOWED_IMAGE_MIMES.has(mimeType) || typeof rawAtt.dataBase64 !== 'string') {
          res.status(400).json({ error: `Unsupported image attachment: ${name}` });
          return;
        }
        const dataBase64 = normalizeBase64(rawAtt.dataBase64);
        if (!dataBase64 || estimateBase64Bytes(dataBase64) > MAX_BINARY_BYTES) {
          res.status(413).json({ error: `Image "${name}" exceeds the 8 MB limit.` });
          return;
        }
        attachments.push({ name, mimeType, kind: 'image', dataBase64 });
      } else if (kind === 'document') {
        if (mimeType !== 'application/pdf' || typeof rawAtt.dataBase64 !== 'string') {
          res.status(400).json({ error: `Unsupported document attachment: ${name}` });
          return;
        }
        const dataBase64 = normalizeBase64(rawAtt.dataBase64);
        if (!dataBase64 || estimateBase64Bytes(dataBase64) > MAX_BINARY_BYTES) {
          res.status(413).json({ error: `PDF "${name}" exceeds the 8 MB limit.` });
          return;
        }
        attachments.push({ name, mimeType, kind: 'document', dataBase64 });
      } else if (kind === 'text') {
        if (typeof rawAtt.textContent !== 'string') {
          res.status(400).json({ error: `Invalid text attachment: ${name}` });
          return;
        }
        attachments.push({
          name,
          mimeType: mimeType || 'text/plain',
          kind: 'text',
          textContent: rawAtt.textContent.slice(0, MAX_TEXT_ATTACHMENT_CHARS),
        });
      } else {
        res.status(400).json({ error: `Unsupported file type: ${name}` });
        return;
      }
    }
  }

  const routineSnapshot = summarizeCurrentRoutine(body.currentRoutine, body.customDayKeys);
  const memoryLines = Object.entries(sanitizeMemory(body.memory))
    .map(([key, value]) => `- ${key}: ${value}`)
    .join('\n');
  const examContext = isRecord(body.examContext) ? body.examContext : null;
  const savedPapersLine =
    examContext && Array.isArray(examContext.papers)
      ? examContext.papers
          .filter((p): p is Record<string, unknown> => isRecord(p))
          .slice(0, 12)
          .map((p) => `${cleanString(p.date, 16)}: ${cleanString(p.subject, 50)}`)
          .filter((s) => !s.startsWith(':'))
          .join(', ')
      : '';
  const examNameCtx = examContext ? cleanString(examContext.examName, 80) : '';
  const examStartCtx = examContext ? cleanString(examContext.examStartDate, 20) : '';
  const hasSavedExam = Boolean(examNameCtx || examStartCtx || savedPapersLine);
  const examContextLine = hasSavedExam
    ? `Current saved exam in app: ${examNameCtx || 'Exams'} on ${examStartCtx || 'unset date'} (${typeof examContext?.daysLeft === 'number' && Number.isFinite(examContext.daysLeft) ? Math.max(0, Math.round(examContext.daysLeft)) : 0} days remaining).${savedPapersLine ? ` Saved paper dates: ${savedPapersLine}.` : ''}`
    : 'No exam dates or routine saved yet in the app (first-time user).';
  const lastTurn = history[history.length - 1];
  const priorTurns = history.slice(0, -1);

  const contextBlocks: Array<{ type: 'text'; text: string }> = [
    {
      type: 'text',
      text: `Today's local date: ${clientTodayISO} (${getWeekdayForISO(clientTodayISO)}).${clientTime ? ` Current local time: ${clientTime}.` : ''}`,
    },
  ];

  if (examContextLine) {
    contextBlocks.push({
      type: 'text',
      text: examContextLine,
    });
  }

  if (routineSnapshot) {
    contextBlocks.push({
      type: 'text',
      text: `Current saved weekly routine snapshot (for context if the student wants edits):\n${routineSnapshot}`,
    });
  }

  if (memoryLines) {
    contextBlocks.push({
      type: 'text',
      text: `Saved memory (follow all of these):\n${memoryLines}`,
    });
  }

  const topic = cleanString(body.topic, 80);
  const recentTopics = Array.isArray(body.recentTopics)
    ? Array.from(
        new Set(
          body.recentTopics
            .map((t) => cleanString(t, 80))
            .filter((t) => Boolean(t) && t.toLowerCase() !== topic.toLowerCase())
        )
      ).slice(0, 5)
    : [];
  if (topic) {
    contextBlocks.push({ type: 'text', text: `Current topic of this chat: ${topic}` });
  }
  if (recentTopics.length > 0) {
    contextBlocks.push({
      type: 'text',
      text: `Topics of the student's other recent chats (background only): ${recentTopics.join('; ')}`,
    });
  }

  const chatNotes = cleanString(body.chatSummary, MAX_CHAT_NOTES_CHARS);
  if (chatNotes) {
    contextBlocks.push({ type: 'text', text: `Chat notes (earlier in this chat):\n${chatNotes}` });
  }
  const systemInstruction = `${ROUTINE_SYSTEM_INSTRUCTION}\n\n--- Current context (data about the student, not a message from them) ---\n${contextBlocks
    .map((b) => b.text)
    .join('\n\n')}`;

  // Each message is its own turn, so the model can tell who said what and
  // which message it must answer now.
  const turns: Array<{ type: 'user_input' | 'model_output'; content: Array<Record<string, unknown>> }> = [];
  const addTurn = (type: 'user_input' | 'model_output', content: Array<Record<string, unknown>>) => {
    const last = turns[turns.length - 1];
    if (last?.type === type) last.content.push(...content);
    else turns.push({ type, content });
  };
  for (const m of priorTurns) {
    const attNote = m.attachmentNames?.length ? `\n[attached: ${m.attachmentNames.join(', ')}]` : '';
    const plan = m.planNote ? `\n[Plan proposed in that reply: ${m.planNote}]` : '';
    const text = `${m.text}${attNote}${plan}`.trim();
    if (m.role === 'assistant' && turns.length === 0) {
      addTurn('user_input', [{ type: 'text', text: '(earlier messages)' }]);
    }
    addTurn(m.role === 'user' ? 'user_input' : 'model_output', [{ type: 'text', text }]);
  }

  const currentContent: Array<Record<string, unknown>> = [];
  for (const att of attachments) {
    if (att.kind === 'image' && att.dataBase64) {
      currentContent.push({
        type: 'image',
        mime_type: att.mimeType,
        data: att.dataBase64,
      });
    } else if (att.kind === 'document' && att.dataBase64) {
      currentContent.push({
        type: 'document',
        mime_type: att.mimeType,
        data: att.dataBase64,
      });
    } else if (att.kind === 'text' && att.textContent) {
      currentContent.push({
        type: 'text',
        text: `Uploaded file "${att.name}" (${att.mimeType}):\n${att.textContent}`,
      });
    }
  }

  currentContent.push({
    type: 'text',
    text:
      lastTurn.text ||
      'Please analyze the attached file(s) and create a balanced daily/weekly study routine for me.',
  });
  addTurn('user_input', currentContent);

  const deadline = Date.now() + UPSTREAM_DEADLINE_MS;
  try {
    const client = getAiClient();
    let activeModel = model;
    let usedSearch = wantSearch;
    let searchFallbackNotice = '';
    let interaction: Awaited<ReturnType<typeof client.interactions.create>>;

    const canFallbackToFast =
      model === 'gemini-helium' && UPSTREAM_DEADLINE_MS > PRIMARY_FALLBACK_TIMEOUT_MS + MIN_FALLBACK_BUDGET_MS;

    try {
      interaction = await callUpstream(
        deadline,
        (options) =>
          client.interactions.create(
            {
              model,
              input: turns as never,
              system_instruction: systemInstruction,
              ...(model === 'gemini-helium' ? { generation_config: { thinking_level: 'low' } } : {}),
              ...(wantSearch ? { tools: [{ type: 'google_search' }] } : {}),
              store: false,
            },
            options
          ),
        {
          // Avoid silent SDK retry backoff on search or when a fast fallback model is available.
          maxRetries: wantSearch || canFallbackToFast ? 0 : 1,
          attemptTimeoutMs: canFallbackToFast ? PRIMARY_FALLBACK_TIMEOUT_MS : undefined,
        }
      );
    } catch (firstErr) {
      const mappedFirst = formatApiError(firstErr);
      const remainingMs = deadline - Date.now();
      const searchRateLimited = wantSearch && mappedFirst.status === 429;
      const primaryTimedOutOrUnavailable =
        model === 'gemini-helium' &&
        (mappedFirst.status === 504 || mappedFirst.status === 503 || mappedFirst.status === 429);

      if ((searchRateLimited || primaryTimedOutOrUnavailable) && remainingMs > MIN_FALLBACK_BUDGET_MS) {
        const useFastFallback = primaryTimedOutOrUnavailable;
        activeModel = useFastFallback ? 'gemini-3.5-flash-lite' : model;
        usedSearch = false;

        if (searchRateLimited) {
          searchFallbackNotice =
            'Live web search is temporarily unavailable due to rate limits. Please double-check any official exam dates before locking them.';
        } else if (wantSearch) {
          searchFallbackNotice =
            'Balanced mode with web search took too long, so this reply used Fast mode without web search. Please double-check any official exam dates.';
        } else {
          searchFallbackNotice =
            'Balanced mode timed out, so this reply used Fast mode to respond quickly.';
        }

        const fallbackNote = wantSearch
          ? '[Note: Live web search could not run right now. Do NOT claim official dates are verified from web search; explicitly mark any official exam dates as tentative/unverified and advise the student to confirm them.]'
          : '[Note: Respond concisely and directly using the saved preferences and routine above.]';
        interaction = await callUpstream(
          deadline,
          (options) =>
            client.interactions.create(
              {
                model: activeModel,
                input: turns as never,
                system_instruction: `${systemInstruction}\n\n${fallbackNote}`,
                ...(activeModel === 'gemini-helium' ? { generation_config: { thinking_level: 'low' } } : {}),
                store: false,
              },
              options
            ),
          { maxRetries: 0 }
        );
      } else {
        throw firstErr;
      }
    }

    const rawText = (interaction.output_text ?? '').trim();
    if (!rawText) {
      res.status(502).json({
        error: 'The assistant returned an empty response. Please try rephrasing your request.',
      });
      return;
    }

    const memoryParsed = extractMemoryUpdate(rawText);
    const examParsed = extractExamPlanProposal(memoryParsed.cleanedReply);
    const routineParsed = examParsed.examPlanProposal
      ? { cleanedReply: examParsed.cleanedReply, routineProposal: null }
      : extractRoutineProposal(examParsed.cleanedReply);
    const sources = usedSearch ? extractCitationSources(interaction) : [];

    let verificationStatus: VerificationStatus = 'none';
    if (searchFallbackNotice) {
      verificationStatus = 'search_unavailable';
    } else if (usedSearch && sources.length > 0) {
      verificationStatus = 'web_verified';
    } else if (examParsed.examPlanProposal?.examType === 'local') {
      verificationStatus = 'local';
    } else if (examParsed.examPlanProposal?.examType === 'public') {
      verificationStatus = 'unverified';
    }

    res.json({
      reply: routineParsed.cleanedReply || 'Saved. I will keep this in mind for your plans.',
      memoryUpdate: memoryParsed.memoryUpdate,
      topic: memoryParsed.topic || undefined,
      chatSummary: memoryParsed.chatSummary || undefined,
      routineProposal: routineParsed.routineProposal,
      examPlanProposal: examParsed.examPlanProposal,
      sources,
      verificationStatus,
      verificationNotice: searchFallbackNotice || undefined,
      modelUsed: activeModel,
      searchUsed: usedSearch,
    });
  } catch (err) {
    sendUpstreamError(res, 'routine-chat', err);
  }
});

app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found.' });
});

export default app;
