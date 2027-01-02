import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { verifyFirebaseToken } from './auth.js';
import {
  extractExplicitPreferences,
  mergeChatNotes,
  type ChatMemoryMeta,
} from '../src/utils/memoryEngine.js';
import { analyzeExamQuery } from '../src/utils/examContextEngine.js';
import {
  detectMemoryConflicts,
  validateRoutineDay,
} from '../src/utils/routineValidator.js';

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
const MAX_HISTORY_MESSAGES = 50;
const MAX_CHAT_NOTES_CHARS = 2500;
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

CORE UNDERSTANDING & ANTI-REPETITION RULES (highest priority):
- Read the FULL conversation history, "Saved memory", "Chat notes", and ALL app context sections BEFORE answering — never react only to the last sentence.
- Resolve pronouns and short follow-ups from earlier turns in ANY language: "this", "that", "it", "the second one", "same as before", "again", "এটা", "ওটা", "সেটা", "আগেরটা", "আবার", "ওই সময়টা", "আরও সহজ করে", "change it", "eta", "ota", "seta", "ager ta", "abr bolo".
- Students frequently write in Bengali (বাংলা), Banglish (e.g. "amar ghum 6 ghonta", "kal sokale porbo", "ei chapter ta bujhchi na"), Hindi/Hinglish, English, mixed languages, with spelling mistakes or voice-to-text errors. Always infer the REAL intended meaning and reply in the exact language and script the student is comfortable with (unless they saved a language preference in memory).
- Answer what was actually asked. A study doubt gets a clear explanation; a factual question gets a direct answer; casual chat gets a warm brief reply. Produce a routine/exam plan ONLY when the student asks for one or asks to modify one.
- NEVER ask the student to repeat information already present in this chat, "Saved memory", "Chat notes", saved exams, secondary tests, tasks, focus logs, routine templates, or date-specific schedule exceptions. If facts conflict, the student's NEWEST statement always wins.
- When the student corrects you, says you misunderstood, or feels they have to repeat themselves:
  1. Acknowledge in ONE short line what you now understand (without excuses or defending your previous reply).
  2. Immediately deliver the corrected answer. Never repeat the previous wrong answer.
  3. Update \`memory-json\` (\`set\` + \`chat_notes\`) immediately so they never have to tell you again.
- When asked to explain again ("আবার বোঝাও", "বুঝিনি", "explain again"), use a COMPLETELY different, simpler explanation with one concrete everyday example or step-by-step breakdown.
- If a message is genuinely ambiguous between two very different meanings, give your best interpretation first and ask at most ONE short clarifying question.

When the student mentions an exam or asks for a plan:
1. Identify what kind of exam the student is mentioning:
   - **High-stakes / public / board / competitive exam** (e.g., WBBSE Madhyamik, WBCHSE HS, CBSE, ICSE, ISC, NEET, JEE, WBJEE, CUET, UPSC, SSC, Olympiads, university boards, etc.):
     - Use Google Search grounding carefully when available to verify the **exact official exam dates, paper order, timings, syllabus/pattern, and recent changes**.
     - **ACCURACY RULE (CRITICAL):** Never invent or guess official dates. If Google Search confirms official dates, clearly state what was verified. If official dates are NOT confirmed, are tentative, or Google Search is unavailable, explicitly say so and mark \`confidenceNote\` as tentative so the student knows to double-check official notices.
   - **Local / school / tuition / coaching test** (e.g., unit test, half-yearly, school mock, tuition chapter test, class quiz):
     - These are private schedules not available on the public web. Do NOT search or invent dates for them.
     - If subjects, chapters/syllabus, or exam date are missing, confirm any resolved date first and ask 1–3 concise clarifying questions BEFORE emitting any \`exam-plan-json\`. Never invent a fake syllabus or fake official dates.
     - Once subjects and chapters are known, build a realistic day-by-day preparation plan prioritizing weak/unfinished chapters, active recall, timed practice questions, mistake analysis, final revision, and protected sleep/breaks.
     - For local tests, put preparation days inside \`days\` with EXPLICIT \`"date": "YYYY-MM-DD"\` so applying the plan creates date-specific prep schedules WITHOUT overwriting the recurring weekly routine.

2. Whenever you have enough information to build a **complete exam & study plan** (whenever a user tells you about an upcoming exam with enough detail, or for a public exam whose timeline is known/verified), write a clear, concise summary of your research findings and strategy, AND include exactly ONE fenced JSON block tagged \`exam-plan-json\` at the end of your reply (right before \`memory-json\`) matching this exact schema:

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
- For ONE-OFF date-specific schedule changes/exceptions (e.g. "January 1st", "tomorrow only", "holiday this Friday", "কাল শুধু"), MUST include \`"date": "YYYY-MM-DD"\` on that entry inside \`days\`. That applies ONLY to that single calendar date and preserves the recurring weekly template.
- For RECURRING weekly template changes (e.g. "every Friday", "প্রতি শুক্রবার", "update my weekly routine"), OMIT \`"date"\`.
- \`examType\` must be \`"public"\` or \`"local"\`.
- For \`days\`, \`key\` must be one of: monday, tuesday, wednesday, thursday, friday, saturday, sunday; \`category\` must be one of: routine, study, break, tuition, health, recall, error, prep; include 8–18 realistic chronological blocks from waking to sleep (follow the student's sleep preferences; only when they have given none, protect ~7.5–8 hours of sleep).
- **MANDATORY 7-DAY RULE FOR \`exam-plan-json\`**: For a full exam plan (\`examType: "public"\`) or any weekly schedule inside \`exam-plan-json\`, you MUST include **ALL 7 days (\`monday\`, \`tuesday\`, \`wednesday\`, \`thursday\`, \`friday\`, \`saturday\`, \`sunday\`)** inside \`days\`, each with its own subject focus and realistic daily blocks. NEVER output only Monday. Only omit other days if the student explicitly asked for a single day (e.g. "only tomorrow" / "শুধু সোমবার").
- For \`milestoneTasks\`, \`time\` is optional 24-hour \`"HH:MM"\` format, and \`duration\` is minutes (15–240).
- Emit valid strict JSON with double quotes and NO trailing commas or comments.

Daily plan rules (whenever the student asks for a daily plan, today's or tomorrow's plan, or a routine):
- Priority order: (1) what the student just said, (2) "Saved memory", (3) date-specific schedule exceptions for that date, (4) weekly routine blocks marked "saved by the student". Use "app default template" blocks only for gaps, and say so in one line.
- Keep their fixed times (wake, sleep, naps, school, tuition, meals, prayer, exercise) exactly. Improve how free time is used; never move or delete their habits unless asked.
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

AUTOMATIC MEMORY & CONTINUITY (mandatory on EVERY turn):
- "Saved memory" holds durable facts the student already told you. ALWAYS obey them without asking again. Only the student's newer statement can change them.
- Total daily sleep means night sleep plus naps. Keep the wake time fixed and adjust bedtime or nap to reach the total.
- Stay focused on the current topic of this chat. Use "Other recent chats" strictly as background — mention them ONLY when the student refers to an earlier chat ("আগের চ্যাটে", "previous chat", "like before").
- On EVERY message, actively extract ANY durable fact stated directly OR indirectly (even in Bengali or Banglish):
  - e.g. "আমি ক্লাস ১০-এ পড়ি" -> \`"class_level": "10"\`
  - e.g. "সকালে ৪টায় উঠি, রাতে ১১টায় ঘুমাই" -> \`"wake_time": "4:00 AM", "bed_time": "11:00 PM"\`
  - e.g. "physics আর math কঠিন লাগে" -> \`"weak_subject": "Physics, Math"\`
  - e.g. "বাংলায় ছোট করে উত্তর দিও" -> \`"language": "Bengali", "reply_style": "short and direct"\`
  - e.g. "বিকেল ৫-৭টা টিউশন" -> \`"tuition_time": "5:00 PM – 7:00 PM"\`
  Never save passwords, phone/ID/payment numbers, temporary one-day moods, or your own suggestions.
- End EVERY reply with exactly ONE \`memory-json\` fenced block (placed LAST, after any plan block):
\`\`\`memory-json
{ "topic": "short name of what is being discussed now", "chat_notes": "CUMULATIVE running notes of this chat", "set": { "wake_time": "4:00 AM", "weak_subject": "Physics optics" }, "remove": [] }
\`\`\`
  - ALWAYS use canonical English lowercase \`snake_case\` keys: \`wake_time\`, \`bed_time\`, \`night_sleep\`, \`day_nap\`, \`total_sleep\`, \`class_level\`, \`board\`, \`exam_name\`, \`exam_date\`, \`subjects\`, \`strong_subject\`, \`weak_subject\`, \`school_time\`, \`tuition_time\`, \`study_hours\`, \`preferred_time\`, \`goal\`, \`language\`, \`reply_style\`, \`name\`. Reuse existing keys to update them cleanly (do NOT invent duplicate synonyms).
  - Never put the same key in both \`set\` and \`remove\`. Use empty \`set\` and \`remove\` only when truly nothing new was stated.
  - Every value in \`set\` must be a concise plain string (under 180 characters).
  - \`chat_notes\` MUST be CUMULATIVE (keep all still-relevant points from existing \`Chat notes\` and merge in new decisions, corrections, explained concepts, unresolved doubts, and ALL key details/dates/chapters/times from any newly uploaded file — up to 2200 characters). NEVER wipe out earlier facts from \`chat_notes\`.`;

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

const MEMORY_KEY_ALIASES: Record<string, string> = {
  wake: 'wake_time',
  wakeup: 'wake_time',
  wakeup_time: 'wake_time',
  waking_time: 'wake_time',
  wake_up: 'wake_time',
  wake_up_time: 'wake_time',
  bed: 'bed_time',
  bedtime: 'bed_time',
  sleep_time: 'bed_time',
  sleeping_time: 'bed_time',
  night_sleep_hours: 'night_sleep',
  nap: 'day_nap',
  nap_time: 'day_nap',
  afternoon_nap: 'day_nap',
  sleep: 'total_sleep',
  sleep_duration: 'total_sleep',
  total_sleep_hours: 'total_sleep',
  class: 'class_level',
  grade: 'class_level',
  standard: 'class_level',
  exam: 'exam_name',
  target_exam: 'exam_name',
  upcoming_exam: 'exam_name',
  weak_subjects: 'weak_subject',
  hard_subject: 'weak_subject',
  difficult_subject: 'weak_subject',
  strong_subjects: 'strong_subject',
  favourite_subject: 'strong_subject',
  favorite_subject: 'strong_subject',
  school: 'school_time',
  school_hours: 'school_time',
  tuition: 'tuition_time',
  coaching: 'tuition_time',
  coaching_time: 'tuition_time',
  daily_study_hours: 'study_hours',
  study_target: 'study_hours',
  reply_language: 'language',
  preferred_language: 'language',
  response_style: 'reply_style',
  answer_style: 'reply_style',
  tone: 'reply_style',
  student_name: 'name',
};

const BENGALI_KEY_ALIASES: Array<[RegExp, string]> = [
  [/ঘুম|শোয়া|শোয়া/, 'total_sleep'],
  [/ওঠা|উঠ/, 'wake_time'],
  [/ক্লাস|শ্রেণি|শ্রেণী/, 'class_level'],
  [/পরীক্ষা/, 'exam_name'],
  [/ভাষা/, 'language'],
  [/লক্ষ্য/, 'goal'],
  [/স্কুল/, 'school_time'],
  [/টিউশন|কোচিং/, 'tuition_time'],
  [/দুর্বল|কঠিন/, 'weak_subject'],
  [/ভালো|সহজ/, 'strong_subject'],
  [/নাম/, 'name'],
];

function shortKeyHash(raw: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function normalizeMemoryKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed || isBlockedKey(trimmed)) return '';
  if (/^note_[a-zA-Z0-9_\-]+$/.test(trimmed)) return trimmed.slice(0, 40);
  const lower = trimmed.toLowerCase();
  if (isBlockedKey(lower)) return '';
  const snake = lower
    .replace(/[^a-z0-9_\-\s]+/g, '_')
    .replace(/[\s\-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (snake) {
    if (isBlockedKey(snake)) return '';
    return MEMORY_KEY_ALIASES[snake] || snake;
  }
  for (const [pattern, canonical] of BENGALI_KEY_ALIASES) {
    if (pattern.test(trimmed)) return canonical;
  }
  return `fact_${shortKeyHash(trimmed)}`;
}

function parseLooseJson(raw: string): unknown | null {
  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    // Repair common minor formatting slips (trailing commas before } or ]).
    try {
      const repaired = cleaned.replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(repaired);
    } catch {
      return null;
    }
  }
}

function sanitizeMemory(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const entries: Array<[string, string]> = [];
  const seen = new Map<string, number>();
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = normalizeMemoryKey(rawKey);
    // The model sometimes writes numbers or lists; keep them instead of losing the fact.
    const text = Array.isArray(rawValue)
      ? rawValue.filter((v) => typeof v === 'string' || typeof v === 'number').join(', ')
      : typeof rawValue === 'number' || typeof rawValue === 'boolean'
        ? String(rawValue)
        : rawValue;
    const value = cleanString(text, 200).replace(/\s+/g, ' ');
    if (!key || !value || isBlockedKey(key)) continue;
    const existingIdx = seen.get(key);
    if (existingIdx !== undefined) {
      entries[existingIdx] = [key, value];
    } else if (entries.length < MAX_MEMORY_ITEMS) {
      seen.set(key, entries.length);
      entries.push([key, value]);
    }
  }
  return Object.fromEntries(entries);
}

function extractMemoryUpdate(text: string): {
  cleanedReply: string;
  memoryUpdate: { set: Record<string, string>; remove: string[] } | null;
  topic: string;
  chatSummary: string;
} {
  // Accept memory-json, memory, or mislabelled json blocks that contain memory fields.
  const anyFenceRegex = /```(memory-json|memory|json)\s*([\s\S]*?)```/gi;
  const unclosedFenceRegex = /```(?:memory-json|memory)\s*[\s\S]*$/i;
  const set: Record<string, string> = {};
  const removeSet = new Set<string>();
  let topic = '';
  let chatSummary = '';

  const cleanedReply = text.replace(anyFenceRegex, (fullMatch, rawTag: string, rawBody: string) => {
    const tag = rawTag.toLowerCase();
    const parsed = parseLooseJson(rawBody);
    const isMemoryTag = tag === 'memory-json' || tag === 'memory';
    if (!isRecord(parsed)) {
      return isMemoryTag ? '' : fullMatch;
    }
    const looksLikePlanBlock =
      Array.isArray(parsed.days) || Array.isArray(parsed.exams) || typeof parsed.examStartDate === 'string';
    const hasMemoryFields =
      typeof parsed.topic === 'string' ||
      typeof parsed.chat_notes === 'string' ||
      isRecord(parsed.set) ||
      Array.isArray(parsed.remove);
    if (!isMemoryTag && (looksLikePlanBlock || !hasMemoryFields)) {
      return fullMatch;
    }
    topic = cleanString(parsed.topic, 80) || topic;
    chatSummary = cleanString(parsed.chat_notes, MAX_CHAT_NOTES_CHARS) || chatSummary;
    if (isRecord(parsed.set)) {
      Object.assign(set, sanitizeMemory(parsed.set));
    }
    if (Array.isArray(parsed.remove)) {
      for (const rawKey of parsed.remove) {
        if (typeof rawKey !== 'string') continue;
        const key = normalizeMemoryKey(rawKey);
        if (key && !isBlockedKey(key) && removeSet.size < MAX_MEMORY_ITEMS) {
          removeSet.add(key);
        }
      }
    }
    return '';
  });

  // Never let remove wipe a key that is being freshly set in the same reply.
  for (const k of Object.keys(set)) removeSet.delete(k);
  const remove = Array.from(removeSet);

  return {
    cleanedReply: cleanedReply.replace(unclosedFenceRegex, '').trim(),
    topic,
    chatSummary,
    memoryUpdate:
      Object.keys(set).length || remove.length
        ? { set, remove }
        : null,
  };
}

function extractRoutineProposal(text: string): {
  cleanedReply: string;
  routineProposal: RoutineProposal | null;
  parseFailed: boolean;
} {
  const anyFenceRegex = /```(routine-json|json)\s*([\s\S]*?)```/gi;
  const unclosedFenceRegex = /```routine-json\s*[\s\S]*$/i;
  let foundCandidate = false;
  let parsedRoutine: RoutineProposal | null = null;

  const replaced = text.replace(anyFenceRegex, (fullMatch, rawTag: string, rawBody: string) => {
    const tag = rawTag.toLowerCase();
    const isRoutineTag = tag === 'routine-json';
    const parsed = parseLooseJson(rawBody);
    if (!isRecord(parsed) || !Array.isArray(parsed.days)) {
      if (isRoutineTag) {
        foundCandidate = true;
        return '';
      }
      return fullMatch;
    }
    if (!isRoutineTag && (typeof parsed.examStartDate === 'string' || Array.isArray(parsed.exams))) {
      return fullMatch;
    }
    foundCandidate = true;
    if (parsedRoutine) return '';

    const deduped = new Map<string, DayPlanData>();
    for (const rawDay of parsed.days) {
      const cleanDay = sanitizeDayPlan(rawDay);
      if (cleanDay) {
        const mapKey = cleanDay.date ? `date:${cleanDay.date}` : `day:${cleanDay.key}`;
        deduped.set(mapKey, cleanDay);
      }
    }
    if (deduped.size === 0) return '';

    const summary =
      cleanString(parsed.summary, 200) ||
      `Updated routine for ${deduped.size} day${deduped.size === 1 ? '' : 's'}`;
    parsedRoutine = {
      summary,
      days: Array.from(deduped.values()),
    };
    return '';
  });

  if (unclosedFenceRegex.test(replaced)) {
    foundCandidate = true;
  }
  const cleanedReply = replaced.replace(unclosedFenceRegex, '').trim();
  const parseFailed = foundCandidate && !parsedRoutine;

  if (!parsedRoutine) {
    return { cleanedReply, routineProposal: null, parseFailed };
  }

  return {
    cleanedReply:
      cleanedReply || 'I have prepared a routine proposal for you below. Review it and apply whenever ready.',
    routineProposal: parsedRoutine,
    parseFailed: false,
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
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function getWeekdayForISO(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || '';
}

function isLikelyPublicExamQuery(text: string): boolean {
  const lower = text.toLowerCase();
  const explicitLocalOnly =
    /\b(tuition test|coaching test|class test|unit test|school test|internal test|mock at tuition|weekly quiz|surprise test)\b|টিউশন পরীক্ষা|স্কুল পরীক্ষা|ক্লাস টেস্ট|ইউনিট টেস্ট/;
  const explicitOfficialVerify =
    /\b(official|released|announced|latest date|confirm.*exam|research.*exam|official routine|official date|datesheet|date sheet|tarikh|date kobe|confirm koro|search koro|google)\b|অফিশিয়াল|অফিসিয়াল|প্রকাশিত|কবে পরীক্ষা|তারিখ|কনফার্ম|সার্চ/;
  const publicKeywords =
    /\b(madhyamik|madhyomik|wbbse|wbchse|higher secondary|uchchomadhyamik|hs exam|hs 20\d{2}|cbse|icse|isc|neet|jee|wbjee|cuet|upsc|ssc|railways|board exam|boards|olympiad|ntse|kvpy|state board|timetable 20\d{2}|syllabus|silebas|gate exam|cat exam|clat|sat exam|ielts|toefl)\b|মাধ্যমিক|উচ্চ মাধ্যমিক|বোর্ড পরীক্ষা|পরীক্ষার রুটিন|পরীক্ষার তারিখ|সিলেবাস/;
  if (explicitLocalOnly.test(lower) && !explicitOfficialVerify.test(lower)) return false;
  if (publicKeywords.test(lower)) return true;
  return explicitOfficialVerify.test(lower);
}

function extractExamPlanProposal(text: string): {
  cleanedReply: string;
  examPlanProposal: ExamPlanProposal | null;
  parseFailed: boolean;
} {
  const anyFenceRegex = /```(exam-plan-json|json)\s*([\s\S]*?)```/gi;
  const unclosedFenceRegex = /```exam-plan-json\s*[\s\S]*$/i;
  let foundCandidate = false;
  let parsedPlan: ExamPlanProposal | null = null;

  const replaced = text.replace(anyFenceRegex, (fullMatch, rawTag: string, rawBody: string) => {
    const tag = rawTag.toLowerCase();
    const isExamTag = tag === 'exam-plan-json';
    const parsed = parseLooseJson(rawBody);
    if (!isRecord(parsed)) {
      if (isExamTag) {
        foundCandidate = true;
        return '';
      }
      return fullMatch;
    }
    const looksLikeExam = typeof parsed.examStartDate === 'string' || Array.isArray(parsed.exams);
    if (!isExamTag && !looksLikeExam) {
      return fullMatch;
    }
    foundCandidate = true;
    if (parsedPlan) return '';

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
    if (!examStartDate) return '';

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

    // Key by date when date-specific so two exceptions on the same weekday do not overwrite each other.
    const daysMap = new Map<string, DayPlanData>();
    if (Array.isArray(parsed.days)) {
      for (const rawDay of parsed.days) {
        const cleanDay = sanitizeDayPlan(rawDay);
        if (cleanDay) {
          const mapKey = cleanDay.date ? `date:${cleanDay.date}` : `day:${cleanDay.key}`;
          daysMap.set(mapKey, cleanDay);
        }
      }
    }

    const summary =
      cleanString(parsed.summary, 200) ||
      `${examName} schedule & study plan (${exams.length} paper${exams.length === 1 ? '' : 's'})`;
    const confidenceNote =
      cleanString(parsed.confidenceNote, 200) ||
      (examType === 'local'
        ? 'Built from your school/tuition test details.'
        : 'Please confirm official board dates against your latest notice.');

    parsedPlan = {
      summary,
      examType,
      confidenceNote,
      examName,
      examStartDate,
      exams: exams.slice(0, 20),
      phases,
      milestoneTasks,
      days: Array.from(daysMap.values()),
    };
    return '';
  });

  if (unclosedFenceRegex.test(replaced)) {
    foundCandidate = true;
  }
  const cleanedReply = replaced.replace(unclosedFenceRegex, '').trim();
  const parseFailed = foundCandidate && !parsedPlan;

  if (!parsedPlan) {
    return { cleanedReply, examPlanProposal: null, parseFailed };
  }

  return {
    cleanedReply:
      cleanedReply ||
      `I prepared a personalized study plan and exam schedule for ${(parsedPlan as ExamPlanProposal).examName}. Review the details below and apply it to update the app.`,
    examPlanProposal: parsedPlan,
    parseFailed: false,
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
    const planNote = role === 'assistant' ? cleanString(rawMsg.planNote, 5000) : '';
    history.push({ role, text, attachmentNames, planNote });
  }

  if (history.length === 0) {
    res.status(400).json({ error: 'Message content cannot be empty.' });
    return;
  }

  // Inspect the last 3 user messages so short follow-ups ("confirm the date", "তারিখটা দেখো") keep search enabled.
  const recentUserText = history
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => m.text)
    .join('\n');
  const detectedPublicExam = isLikelyPublicExamQuery(recentUserText);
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
  const incomingMemory = sanitizeMemory(body.memory);
  const incomingMemoryMeta: ChatMemoryMeta = {};
  if (isRecord(body.memoryMeta)) {
    for (const [rawKey, rawMeta] of Object.entries(body.memoryMeta)) {
      const k = normalizeMemoryKey(rawKey);
      if (!k || !isRecord(rawMeta)) continue;
      const src =
        rawMeta.source === 'user_explicit' || rawMeta.source === 'manual' || rawMeta.source === 'ai_inferred'
          ? rawMeta.source
          : 'manual';
      const updatedAt =
        typeof rawMeta.updatedAt === 'number' && Number.isFinite(rawMeta.updatedAt)
          ? rawMeta.updatedAt
          : Date.now();
      incomingMemoryMeta[k] = { source: src, updatedAt };
    }
  }

  // Deterministically extract explicit student preferences from user messages in this chat
  // so newer explicit statements always override older conflicts even if the model omits memory-json.
  const userTurns = history.filter((m) => m.role === 'user');
  const extractedFromHistory: Record<string, string> = {};
  for (const ut of userTurns.slice(-8)) {
    Object.assign(extractedFromHistory, extractExplicitPreferences(ut.text));
  }
  const latestTurnPrefs = extractExplicitPreferences(history[history.length - 1].text);
  const effectiveMemory: Record<string, string> = {
    ...incomingMemory,
    ...extractedFromHistory,
  };
  for (const k of Object.keys(extractedFromHistory)) {
    incomingMemoryMeta[k] = { source: 'user_explicit', updatedAt: Date.now() };
  }

  const memoryLines = Object.entries(effectiveMemory)
    .map(([key, value]) => {
      const src = incomingMemoryMeta[key]?.source;
      const tag = src === 'user_explicit' || src === 'manual' ? ' [confirmed]' : src === 'ai_inferred' ? ' [inferred]' : '';
      return `- ${key}: ${value}${tag}`;
    })
    .join('\n');
  const memoryConflicts = detectMemoryConflicts(effectiveMemory);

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

  const secondaryExamsCtx =
    examContext && Array.isArray(examContext.secondaryExams)
      ? examContext.secondaryExams
          .filter(isRecord)
          .map((item) => ({
            title: cleanString(item.title, 80),
            date: cleanString(item.date, 16),
            subject: cleanString(item.subject, 50),
            syllabus: cleanString(item.syllabus, 120) || undefined,
          }))
          .filter((item) => Boolean(item.title) && isValidISODate(item.date))
      : [];

  const examAnalysis = analyzeExamQuery({
    userText: lastTurn.text,
    recentUserTexts: userTurns.slice(0, -1).map((m) => m.text),
    todayISO: clientTodayISO,
    memory: effectiveMemory,
    secondaryExams: secondaryExamsCtx,
  });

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

  if (isRecord(body.scheduleExceptions)) {
    const excLines: string[] = [];
    for (const [dateISO, rawPlan] of Object.entries(body.scheduleExceptions)) {
      if (!isValidISODate(dateISO) || dateISO < clientTodayISO || !isRecord(rawPlan)) continue;
      if (!Array.isArray(rawPlan.slots) || rawPlan.slots.length === 0) continue;
      const slotText = rawPlan.slots
        .slice(0, 20)
        .filter(isRecord)
        .map((s) => {
          const end = cleanString(s.end, 16);
          return `${cleanString(s.start, 16)}${end ? `-${end}` : ''} ${cleanString(s.title, 60)}`;
        })
        .join('; ');
      excLines.push(`- ${dateISO} (${getWeekdayForISO(dateISO)}): Focus: ${cleanString(rawPlan.primaryFocus, 80) || 'Custom'} | Blocks: ${slotText}`);
    }
    excLines.sort();
    if (excLines.length > 0) {
      contextBlocks.push({
        type: 'text',
        text: `Upcoming date-specific schedule exceptions (override weekly routine on these dates only):\n${excLines.slice(0, 10).join('\n').slice(0, 3000)}`,
      });
    }
  }

  if (examContext && Array.isArray(examContext.secondaryExams)) {
    const secLines = examContext.secondaryExams
      .filter(isRecord)
      .slice(0, 10)
      .map((item) => {
        const title = cleanString(item.title, 80);
        const date = cleanString(item.date, 16);
        const subject = cleanString(item.subject, 50);
        const syllabus = cleanString(item.syllabus, 120);
        if (!title || !isValidISODate(date)) return '';
        return `- ${date}: ${title}${subject ? ` (${subject})` : ''}${syllabus ? ` — ${syllabus}` : ''}`;
      })
      .filter(Boolean);
    if (secLines.length > 0) {
      contextBlocks.push({
        type: 'text',
        text: `Saved secondary school/tuition tests:\n${secLines.join('\n')}`,
      });
    }
  }

  if (Array.isArray(body.upcomingTasks)) {
    const taskLines = body.upcomingTasks
      .filter(isRecord)
      .slice(0, 20)
      .map((t) => {
        const date = cleanString(t.date, 16);
        const time = cleanString(t.time, 8);
        const subject = cleanString(t.subject, 40);
        const title = cleanString(t.title, 100);
        const done = t.done ? '[done]' : '[pending]';
        if (!date || !title) return '';
        return `- ${done} ${date}${time ? ` ${time}` : ''} ${subject ? `(${subject}) ` : ''}${title}`;
      })
      .filter(Boolean);
    if (taskLines.length > 0) {
      contextBlocks.push({
        type: 'text',
        text: `Student's planner tasks (today & upcoming):\n${taskLines.join('\n').slice(0, 2000)}`,
      });
    }
  }

  if (Array.isArray(body.recentSessions)) {
    const sessLines = body.recentSessions
      .filter(isRecord)
      .slice(0, 15)
      .map((s) => {
        const date = cleanString(s.date, 16);
        const subject = cleanString(s.subject, 40);
        const topicName = cleanString(s.topic, 80);
        const minutes = typeof s.minutes === 'number' && Number.isFinite(s.minutes) ? Math.round(s.minutes) : 0;
        if (!date || minutes <= 0) return '';
        return `- ${date}: ${subject || 'Study'} (${minutes} min)${topicName ? ` — ${topicName}` : ''}`;
      })
      .filter(Boolean);
    if (sessLines.length > 0) {
      contextBlocks.push({
        type: 'text',
        text: `Recent completed focus sessions:\n${sessLines.join('\n').slice(0, 1500)}`,
      });
    }
  }

  if (memoryLines) {
    contextBlocks.push({
      type: 'text',
      text: `Saved memory (MUST follow all confirmed preferences; never ask again for anything listed here; never let assumptions overwrite [confirmed] entries):\n${memoryLines}`,
    });
  }

  if (memoryConflicts.length > 0) {
    contextBlocks.push({
      type: 'text',
      text: `Conflicting commitments detected in saved memory (explain the conflict clearly and ask the student which one to adjust):\n${memoryConflicts.map((c) => `- ${c}`).join('\n')}`,
    });
  }

  if (examAnalysis.resolvedDates.length > 0) {
    contextBlocks.push({
      type: 'text',
      text: `Exact calendar date math from local date ${clientTodayISO}:\n${examAnalysis.resolvedDates
        .map((d) => `- "${d.label}" = ${d.weekday}, ${d.dateISO} (${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'} remaining)`)
        .join('\n')}`,
    });
  }

  if (examAnalysis.needsClarification && examAnalysis.clarificationHint) {
    contextBlocks.push({
      type: 'text',
      text: `Exam planning clarification check:\n${examAnalysis.clarificationHint}`,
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
  const recentChatLines = Array.isArray(body.recentChats)
    ? body.recentChats
        .filter(isRecord)
        .slice(0, 4)
        .map((c) => {
          const cTopic = cleanString(c.topic, 60) || cleanString(c.title, 60);
          const cSummary = cleanString(c.summary, 220).replace(/\s+/g, ' ');
          if (!cTopic || (topic && cTopic.toLowerCase() === topic.toLowerCase())) return '';
          return cSummary ? `- ${cTopic}: ${cSummary}` : `- ${cTopic}`;
        })
        .filter(Boolean)
    : [];
  if (topic) {
    contextBlocks.push({ type: 'text', text: `Current topic of this chat: ${topic}` });
  }
  if (recentChatLines.length > 0) {
    contextBlocks.push({
      type: 'text',
      text: `Other recent chats (background only — reference only if the student asks about an earlier chat):\n${recentChatLines.join('\n')}`,
    });
  } else if (recentTopics.length > 0) {
    contextBlocks.push({
      type: 'text',
      text: `Topics of the student's other recent chats (background only): ${recentTopics.join('; ')}`,
    });
  }

  const chatNotes = cleanString(body.chatSummary, MAX_CHAT_NOTES_CHARS);
  if (chatNotes) {
    contextBlocks.push({
      type: 'text',
      text: `Chat notes (cumulative memory of earlier turns and uploaded files in this chat):\n${chatNotes}`,
    });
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
              ...(model === 'gemini-helium' ? { generation_config: { thinking_level: 'medium' } } : {}),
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
          : '[Note: Respond concisely and directly using the saved preferences, chat notes, and routine above.]';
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

    const didFallback = activeModel !== model;
    const fallbackReason = didFallback
      ? wantSearch
        ? 'Balanced mode with web search was unavailable or too slow, so Fast mode answered without web search.'
        : 'Balanced mode timed out or was busy, so Fast mode answered instead.'
      : undefined;

    const rawText = (interaction.output_text ?? '').trim();
    if (!rawText) {
      res.status(502).json({
        error: 'The assistant returned an empty response. Please try rephrasing your request.',
      });
      return;
    }

    const memoryParsed = extractMemoryUpdate(rawText);
    // Filter out AI-inferred attempts to silently overwrite/remove confirmed user preferences.
    let filteredMemoryUpdate = memoryParsed.memoryUpdate;
    if (filteredMemoryUpdate) {
      const safeSet: Record<string, string> = {};
      for (const [k, v] of Object.entries(filteredMemoryUpdate.set)) {
        const metaSrc = incomingMemoryMeta[k]?.source;
        const explicitlyMentionedNow = k in latestTurnPrefs;
        if ((metaSrc === 'user_explicit' || metaSrc === 'manual') && !explicitlyMentionedNow) {
          continue;
        }
        safeSet[k] = v;
      }
      const safeRemove = filteredMemoryUpdate.remove.filter((k) => {
        const metaSrc = incomingMemoryMeta[k]?.source;
        return metaSrc !== 'user_explicit' && metaSrc !== 'manual';
      });
      filteredMemoryUpdate =
        Object.keys(safeSet).length > 0 || safeRemove.length > 0
          ? { set: safeSet, remove: safeRemove }
          : null;
    }

    const confirmedMemoryUpdate =
      Object.keys(latestTurnPrefs).length > 0
        ? { set: latestTurnPrefs, remove: [] as string[] }
        : null;

    const examParsed = extractExamPlanProposal(memoryParsed.cleanedReply);
    const routineParsed = examParsed.examPlanProposal
      ? { cleanedReply: examParsed.cleanedReply, routineProposal: null, parseFailed: false }
      : extractRoutineProposal(examParsed.cleanedReply);

    // Deterministic post-AI routine validation against confirmed student memory
    const proposedDays =
      examParsed.examPlanProposal?.days || routineParsed.routineProposal?.days || [];
    const validationErrors: string[] = [];
    const validationWarnings: string[] = [];
    for (const d of proposedDays) {
      const v = validateRoutineDay(d, effectiveMemory);
      for (const msg of v.errors) {
        if (!validationErrors.includes(msg)) validationErrors.push(msg);
      }
      for (const msg of v.warnings) {
        if (!validationWarnings.includes(msg)) validationWarnings.push(msg);
      }
    }
    const combinedValidationNotices = [...validationErrors, ...validationWarnings].slice(0, 6);

    const sources = usedSearch ? extractCitationSources(interaction) : [];
    const planParseNotice =
      !examParsed.examPlanProposal && !routineParsed.routineProposal && (examParsed.parseFailed || routineParsed.parseFailed)
        ? 'The structured plan card could not be loaded because the draft was cut off or formatted incorrectly. Please tap Retry or ask me to resend the plan.'
        : '';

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

    const mergedChatSummary = mergeChatNotes(chatNotes, memoryParsed.chatSummary, MAX_CHAT_NOTES_CHARS);
    const finalNotice = [searchFallbackNotice, planParseNotice].filter(Boolean).join(' ') || undefined;

    res.json({
      reply: routineParsed.cleanedReply || (planParseNotice ? planParseNotice : 'Saved. I will keep this in mind for your plans.'),
      memoryUpdate: filteredMemoryUpdate,
      confirmedMemoryUpdate,
      topic: memoryParsed.topic || undefined,
      chatSummary: mergedChatSummary || undefined,
      routineProposal: routineParsed.routineProposal,
      examPlanProposal: examParsed.examPlanProposal,
      sources,
      verificationStatus,
      verificationNotice: finalNotice,
      validationErrors: validationErrors.length > 0 ? validationErrors : undefined,
      validationWarnings: combinedValidationNotices.length > 0 ? combinedValidationNotices : undefined,
      requestedModel: model,
      modelUsed: activeModel,
      didFallback,
      fallbackReason,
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
