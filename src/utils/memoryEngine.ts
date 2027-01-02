// Pure, deterministic student memory engine shared by client and server.
// Zero browser or Node-specific imports so it runs identically in Vite, Node, and tests.

export type MemorySource = 'user_explicit' | 'manual' | 'ai_inferred';

export interface MemoryMetaEntry {
  source: MemorySource;
  updatedAt: number;
}

export type ChatMemoryMeta = Record<string, MemoryMetaEntry>;

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isBlockedMemoryKey(key: string): boolean {
  return BLOCKED_KEYS.has(key) || key in Object.prototype;
}

const BENGALI_DIGITS = '০১২৩৪৫৬৭৮৯';
const DEVANAGARI_DIGITS = '०१२३४५६७८९';

/** Converts Bengali (০-৯) and Devanagari (०-९) numerals into ASCII digits. */
export function normalizeDigits(raw: string): string {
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

export function format12Hour(hours24: number, minutes: number): string {
  const h = ((hours24 % 24) + 24) % 24;
  const m = Math.max(0, Math.min(59, Math.round(minutes)));
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export type PeriodHint = 'am' | 'pm' | 'night' | 'afternoon' | 'none';

const AM_HINT_RE = /\b(am|a\.m\.?|morning|dawn|early|bhor|bhore|sokal|sokale|shokal|shokale|subah|savere)\b|ভোরবেলা|ভোর|সকালে|সকাল|सुबह|सवेरे/i;
const NIGHT_HINT_RE = /\b(night|raat|rat|rate|midnight)\b|রাত্রে|রাত্রি|রাতে|রাত|रात/i;
const AFTERNOON_EVENING_RE =
  /\b(pm|p\.m\.?|afternoon|evening|noon|dupur|dupure|bikel|bikele|bikal|sondha|sandhya|shaam|sham|dopahar)\b|দুপুরে|দুপুর|বিকেলে|বিকেল|বিকাল|সন্ধ্যায়|সন্ধ্যা|সন্ধে|दोपहर|शाम/i;

export function detectPeriodHint(text: string): PeriodHint {
  if (AM_HINT_RE.test(text)) return 'am';
  if (NIGHT_HINT_RE.test(text)) return 'night';
  if (AFTERNOON_EVENING_RE.test(text)) return 'afternoon';
  return 'none';
}

/**
 * Parses a clock time token (e.g. "4:30", "4", "16:00", "4:00 AM", "5 PM")
 * into canonical "h:mm AM/PM" format using an optional period hint.
 */
export function parseClockToken(
  rawHour: number,
  rawMin: number | undefined,
  explicitMeridiem: string | undefined,
  hint: PeriodHint,
  context: 'wake' | 'bed' | 'neutral' = 'neutral'
): string | null {
  if (!Number.isFinite(rawHour) || rawHour < 0 || rawHour > 23) return null;
  const mins = rawMin !== undefined && Number.isFinite(rawMin) ? rawMin : 0;
  if (mins < 0 || mins > 59) return null;

  const mer = explicitMeridiem?.toUpperCase().replace(/\./g, '').trim();
  if (mer === 'AM' || mer === 'PM') {
    if (rawHour < 1 || rawHour > 12) return null;
    const h24 = (rawHour % 12) + (mer === 'PM' ? 12 : 0);
    return format12Hour(h24, mins);
  }

  // 24-hour explicit values like 16:30 or 23:00
  if (rawHour >= 13 && rawHour <= 23) {
    return format12Hour(rawHour, mins);
  }
  if (rawHour === 0) {
    return format12Hour(0, mins);
  }

  if (hint === 'am') {
    return format12Hour(rawHour === 12 ? 0 : rawHour, mins);
  }
  if (hint === 'night') {
    // 12 night -> 12 AM; 1–3 night -> 1–3 AM (late sleep); 4–11 night -> PM (e.g. 11 PM)
    if (rawHour === 12 || rawHour <= 3) return format12Hour(rawHour === 12 ? 0 : rawHour, mins);
    return format12Hour(rawHour + 12, mins);
  }
  if (hint === 'afternoon' || hint === 'pm') {
    return format12Hour(rawHour === 12 ? 12 : rawHour + 12, mins);
  }

  // Conservative defaults only when the user clearly named wake/bed action without AM/PM.
  if (context === 'wake' && rawHour >= 3 && rawHour <= 11) {
    return format12Hour(rawHour, mins);
  }
  if (context === 'bed') {
    if (rawHour >= 7 && rawHour <= 11) return format12Hour(rawHour + 12, mins);
    if (rawHour === 12 || (rawHour >= 1 && rawHour <= 3)) {
      return format12Hour(rawHour === 12 ? 0 : rawHour, mins);
    }
  }
  return null;
}

const QUESTION_OR_HYPOTHETICAL_RE =
  /\?\s*$|^\s*(?:should i|what time|when should|how should|can i|could i|is it okay|if i|suppose|what if|কখন .* উচিত|কীভাবে|যদি |ধরো|agar )\b/i;

const QUESTION_WORD_BN_HI_RE = /(কখন\s+.*উচিত|কয়টায়\s+.*উচিত|কতক্ষণ\s+.*উচিত|kitne baje uth(?:u|na chahiye)|kab so(?:u|na chahiye))/i;

function isQuestionOrHypothetical(clause: string): boolean {
  const trimmed = clause.trim();
  if (!trimmed) return true;
  if (QUESTION_OR_HYPOTHETICAL_RE.test(trimmed)) return true;
  if (QUESTION_WORD_BN_HI_RE.test(trimmed)) return true;
  if (/\b(?:should i|would it be|what if i|if i wake|if i sleep|better to wake)\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

// Handles natural Bengali/Hindi half/quarter idioms around a bare hour token.
function applyQuarterHalfModifier(clause: string, hour: number, rawMin: number | undefined): { hour: number; min: number } {
  if (rawMin !== undefined) return { hour, min: rawMin };
  if (/সাড়ে|সারে|saade|sade|साढ़े/i.test(clause)) return { hour, min: 30 };
  if (/সোয়া|soa|sawa|सवा/i.test(clause)) return { hour, min: 15 };
  if (/পৌনে|poune|paune|पौने/i.test(clause)) return { hour: (hour - 1 + 24) % 24, min: 45 };
  return { hour, min: 0 };
}

function extractTimeInClause(
  clause: string,
  context: 'wake' | 'bed' | 'neutral'
): string | null {
  const hint = detectPeriodHint(clause);
  // Look for explicit time expression (e.g., 4:30 AM, 4 টায়, 5 baje, 4:00, 4 am)
  // Prefer the LAST valid time in the clause when a correction appears ("not 4, actually 5 am").
  const timePattern =
    /(?:^|[^\d:])(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=\s*(?:টায়|টায়|টার|টে|টা|এ|baje|tay|ta|e|o'clock|oclock|hrs?|am|pm|a\.m\.?|p\.m\.?|\b|,|\.|।|$))/gi;
  const candidates: Array<{ time: string; index: number; hasStrongCue: boolean }> = [];
  let match: RegExpExecArray | null;
  while ((match = timePattern.exec(clause)) !== null) {
    const rawNumStr = match[1];
    const hourRaw = Number(rawNumStr);
    const minRaw = match[2] !== undefined ? Number(match[2]) : undefined;
    const explicitMer = match[3];
    const after = clause.slice(match.index + match[0].length, match.index + match[0].length + 10);
    const before = clause.slice(Math.max(0, match.index - 18), match.index + 1);
    const hasTimeSuffix =
      Boolean(match[2]) ||
      Boolean(explicitMer) ||
      /^\s*(?:টায়|টায়|টার|টে|টা|baje|tay|o'clock|oclock)/i.test(after) ||
      /(?:at|@|বাজে|ভোর|সকাল|রাত|রাতে|সন্ধ্যা|বিকেল|দুপুর|bhor|sokal|shokal|subah|raat|morning|night)\s*$/i.test(before);
    // Reject bare numbers that look like dates, classes, or durations ("class 10", "7 hours", "2027").
    if (!hasTimeSuffix) continue;
    if (/^\s*(?:ঘণ্টা|ঘন্টা|ঘঃ|hours?|hrs?|ghonta|ghante|min|minutes?|মিনিট|দিন|days?|din|class|grade|chapter|ch|বয়স)\b/i.test(after)) {
      continue;
    }
    const localHint = detectPeriodHint(`${before} ${explicitMer || ''} ${after}`);
    const effectiveHint = localHint !== 'none' ? localHint : hint;
    const adj = applyQuarterHalfModifier(before, hourRaw, minRaw);
    const parsed = parseClockToken(adj.hour, adj.min, explicitMer, effectiveHint, context);
    if (parsed) {
      candidates.push({
        time: parsed,
        index: match.index,
        hasStrongCue: Boolean(match[2] || explicitMer || /^\s*(?:টায়|টায়|টার|টে|টা|baje|tay)/i.test(after)),
      });
    }
  }
  if (candidates.length === 0) return null;
  const strong = candidates.filter((c) => c.hasStrongCue);
  const pool = strong.length > 0 ? strong : candidates;
  return pool[pool.length - 1].time;
}

function extractTimeRangeInClause(clause: string): string | null {
  const rangeRe =
    /(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?:\s*(?:টায়|টায়|টা|টে|baje|tay|e))?\s*(?:–|-|to|থেকে|theke|se|till|until)\s*([^\d]{0,18}?)(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?:\s*(?:টায়|টায়|টা|টে|baje|tay|e))?/i;
  const m = rangeRe.exec(clause);
  if (!m) return null;

  const beforeStart = clause.slice(Math.max(0, m.index - 20), m.index);
  const betweenText = m[4] || '';
  const clauseHint = detectPeriodHint(clause);
  const startMer = m[3];
  const endMer = m[7];
  const startHour = Number(m[1]);
  const startMin = m[2] !== undefined ? Number(m[2]) : 0;
  const endHour = Number(m[5]);
  const endMin = m[6] !== undefined ? Number(m[6]) : 0;

  // Infer period independently when start and end each have Bengali/Hindi/English cues
  // (e.g., "স্কুল সকাল ১০টা থেকে বিকেল ৪টা" -> 10:00 AM – 4:00 PM).
  const startLocalHint = startMer ? 'none' : detectPeriodHint(beforeStart);
  const endLocalHint = endMer ? 'none' : detectPeriodHint(betweenText);
  let startHint: PeriodHint = startLocalHint !== 'none' ? startLocalHint : startMer ? 'none' : clauseHint;
  let endHint: PeriodHint = endLocalHint !== 'none' ? endLocalHint : endMer ? 'none' : clauseHint;

  if (!startMer && endMer) {
    const endIsPm = /p/i.test(endMer);
    if (startLocalHint === 'none') {
      if (endIsPm && startHour >= 9 && startHour <= 11 && endHour <= 6) startHint = 'am';
      else startHint = endIsPm ? 'pm' : 'am';
    }
  }
  if (startMer && !endMer) {
    const startIsAm = /a/i.test(startMer);
    if (endLocalHint === 'none') {
      if (startIsAm && startHour >= 7 && startHour <= 11 && endHour >= 1 && endHour <= 6) endHint = 'pm';
      else endHint = startIsAm ? 'am' : 'pm';
    }
  }
  if (startHint === 'none' && endHint === 'none') {
    if (startHour >= 8 && startHour <= 11 && endHour >= 1 && endHour <= 6) {
      startHint = 'am';
      endHint = 'pm';
    } else if (startHour >= 1 && startHour <= 10 && endHour > startHour && endHour <= 11) {
      if (/বিকেল|সন্ধ্যা|সন্ধে|রাত|bikel|sondha|shaam|evening|afternoon|tuition|টিউশন|কোচিং|coaching/i.test(clause)) {
        startHint = 'pm';
        endHint = 'pm';
      } else {
        startHint = 'am';
        endHint = 'pm';
      }
    }
  }

  const startStr = parseClockToken(startHour, startMin, startMer, startHint, 'neutral');
  const endStr = parseClockToken(endHour, endMin, endMer, endHint, 'neutral');
  if (!startStr || !endStr || startStr === endStr) return null;
  return `${startStr} – ${endStr}`;
}

const WAKE_CUE_RE =
  /(?:wake\s*(?:up)?(?:\s*time)?|waking\s*time|get\s*up|উঠতে\s*চাই|উঠবো|উঠব|উঠি|ওঠার\s*সময়|ওঠার\s*সময়|ঘুম\s*থেকে\s*উঠ|uthte\s*chai|uthbo|uthi|uthunga|uthta|uthti|uthna|उठूँगा|उठूंगा|उठता|उठती|उठना)/i;

const BED_CUE_RE =
  /(?:bed\s*time|sleep\s*time|go\s*to\s*bed|go\s*to\s*sleep|i\s*sleep\s*at|sleep\s*at|শুতে\s*যাই|শুতে\s*যাব|ঘুমাতে\s*যাই|ঘুমাতে\s*যাব|ঘুমাই|ঘুমাবো|ঘুমাব|ghumai|ghumabo|ghumote|shute|sota\s*hu|so\s*jaunga|sona\s*hai|सोता|सोऊंगा|सोना)/i;

const SLEEP_DURATION_RE =
  /(\d{1,2}(?:\.\d)?)\s*(?:hours?|hrs?|ঘণ্টা|ঘন্টা|ghonta|ghante|घंटे|घंटा)\s*(?:of\s*)?(?:sleep|ঘুম|ghum|neend|नींद)?/i;

const NAP_CUE_RE = /(?:nap|ন্যাপ|দুপুরে?\s*ঘুম|দুপুরের\s*ঘুম|afternoon\s*sleep|dupur(?:e)?\s*ghum)/i;
const SCHOOL_CUE_RE = /(?:school|স্কুল|স্কুলে|বিদ্যালয়|স্কুলের\s*সময়|स्कूल)/i;
const TUITION_CUE_RE = /(?:tuition|coaching|টিউশন|টিউশনি|কোচিং|ट्यूशन|कोचिंग)/i;
const STUDY_HOURS_CUE_RE = /(?:study|পড়|পড়|পড়া|পড়া|পড়াশোনা|পড়াশোনা|porbo|pori|padh|padhai|पढ़)/i;
const EXAM_START_CUE_RE = /(?:exam|test|পরীক্ষা|টেস্ট|paper|স্কুলে\s*টেস্ট)/i;

const WAKE_NEGATION_ONLY_RE = /\b(not|don't|do not|never)\s+wake\b/i;

function normalizeSleepHours(rawNum: string): string | null {
  const n = Number(rawNum);
  if (!Number.isFinite(n) || n < 3 || n > 14) return null;
  const clean = Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
  return `${clean} hours`;
}

function normalizeStudyHours(rawNum: string): string | null {
  const n = Number(rawNum);
  if (!Number.isFinite(n) || n < 0.5 || n > 16) return null;
  const clean = Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
  return `${clean} hours`;
}

function splitClauses(text: string): string[] {
  // Keep decimal numbers (7.5) and colons (4:30) intact; split on sentence endings, newlines, and commas before independent clauses.
  return text
    .split(/(?:[\n\r]+|।+|[!;]+|(?<!\d)\.(?!\d)|\s+and\s+(?=(?:i\b|my\b|actually\b|also\b|wake\b|sleep\b|bed\b|school\b|tuition\b|coaching\b|আমি|আমার|রাতে|সকালে|ভোর|বিকেলে|দুপুরে|স্কুল|টিউশন|কোচিং))|,\s*(?=(?:i\b|my\b|actually\b|no\b|not\b|but\b|also\b|change\b|wake\b|sleep\b|bed\b|school\b|tuition\b|coaching\b|আমি|আমার|না\b|কিন্তু|রাতে|সকালে|ভোর|বিকেলে|দুপুরে|স্কুল|টিউশন|কোচিং|এখন)))/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

/**
 * Conservatively extracts explicitly stated durable student preferences in
 * Bengali, Banglish, Hindi/Hinglish, and English.
 * Ignores questions, hypotheticals, and unrelated exam/event times.
 */
export function extractExplicitPreferences(rawText: string): Record<string, string> {
  if (!rawText || typeof rawText !== 'string') return {};
  const normalized = normalizeDigits(rawText).trim();
  if (!normalized) return {};

  const out: Record<string, string> = {};
  const clauses = splitClauses(normalized);

  for (const clause of clauses) {
    if (isQuestionOrHypothetical(clause)) continue;

    // 1. Explicit wake-up time
    if (WAKE_CUE_RE.test(clause) && !WAKE_NEGATION_ONLY_RE.test(clause)) {
      const wakeTime = extractTimeInClause(clause, 'wake');
      if (wakeTime) out.wake_time = wakeTime;
    }

    // 2. Explicit bed time (ignore pure sleep-duration statements like "I sleep 7 hours")
    if (BED_CUE_RE.test(clause)) {
      const bedTime = extractTimeInClause(clause, 'bed');
      if (bedTime) out.bed_time = bedTime;
    }

    // 3. Explicit nap duration
    if (NAP_CUE_RE.test(clause)) {
      const minMatch = clause.match(/(\d{1,3})\s*(?:min|mins|minutes?|মিনিট|मिनट)/i);
      const hrMatch = clause.match(/(\d(?:\.\d)?)\s*(?:hours?|hrs?|ঘণ্টা|ঘন্টা|ghonta|ghante|घंटे|घंटा)/i);
      if (minMatch) {
        const mins = Number(minMatch[1]);
        if (mins >= 10 && mins <= 180) out.day_nap = `${mins} min`;
      } else if (hrMatch) {
        const hrs = Number(hrMatch[1]);
        if (hrs >= 0.5 && hrs <= 4) out.day_nap = `${hrs} hour${hrs === 1 ? '' : 's'}`;
      }
    } else if (/(?:sleep|ঘুম|ghum|neend|नींद|sota|sona)/i.test(clause)) {
      // 4. Explicit total sleep duration (exclude night-nap confusion)
      const durMatch = SLEEP_DURATION_RE.exec(clause);
      if (durMatch && /(?:sleep|ঘুম|ghum|neend|नींद)/i.test(clause)) {
        const formatted = normalizeSleepHours(durMatch[1]);
        if (formatted) out.total_sleep = formatted;
      }
    }

    // 5. Explicit school time range
    if (SCHOOL_CUE_RE.test(clause) && !EXAM_START_CUE_RE.test(clause)) {
      const range = extractTimeRangeInClause(clause);
      if (range) out.school_time = range;
    }

    // 6. Explicit tuition/coaching time range
    if (TUITION_CUE_RE.test(clause) && !EXAM_START_CUE_RE.test(clause)) {
      const range = extractTimeRangeInClause(clause);
      if (range) out.tuition_time = range;
    }

    // 7. Daily study hours target (require explicit study verb/noun)
    if (STUDY_HOURS_CUE_RE.test(clause) && !/(?:sleep|ঘুম|ghum)/i.test(clause)) {
      const sm = clause.match(/(\d{1,2}(?:\.\d)?)\s*(?:hours?|hrs?|ঘণ্টা|ঘন্টা|ghonta|ghante|घंटे|घंटा)/i);
      if (sm && /(?:daily|everyday|every day|per day|a day|দিনে|প্রতিদিন|roj|daily|roz|रोज|target|want to study|পড়ব|পড়ব|পড়তে চাই|পড়তে চাই|porbo)/i.test(clause)) {
        const formatted = normalizeStudyHours(sm[1]);
        if (formatted) out.study_hours = formatted;
      }
    }

    // 8. Class / grade level
    const bnClassMap: Record<string, string> = {
      'দশম': '10',
      'একাদশ': '11',
      'দ্বাদশ': '12',
      'নবম': '9',
      'অষ্টম': '8',
      'সপ্তম': '7',
    };
    for (const [word, num] of Object.entries(bnClassMap)) {
      if (clause.includes(word) && /(?:শ্রেণি|শ্রেণী|ক্লাস|পড়ি|পড়ি)/.test(clause)) {
        out.class_level = num;
      }
    }
    const classMatch = clause.match(/(?:class|grade|standard|std|ক্লাস|শ্রেণি|শ্রেণী|कक्षा)\s*(?:is|in|of|-|:)?\s*(1[0-2]|[1-9])\b/i);
    if (classMatch) {
      out.class_level = classMatch[1];
    }

    // 9. Explicit language preference
    if (/(?:reply|respond|answer|talk|speak|উত্তর|কথা|বোলো|বলো|বলবে|bol|bolo|jawab)\b/i.test(clause)) {
      if (/\b(?:bengali|bangla)\b|বাংলায়|বাংলায়|বাংলাতে/i.test(clause)) out.language = 'Bengali';
      else if (/\bbanglish\b/i.test(clause)) out.language = 'Banglish';
      else if (/\bhindi\b|হিন্দিতে|हिंदी में/i.test(clause)) out.language = 'Hindi';
      else if (/\benglish\b|ইংরেজিতে/i.test(clause)) out.language = 'English';
    }

    // 10. Explicit student name
    const nameMatch = clause.match(/(?:my name is|i am called|আমার নাম|mera naam)\s+([A-Za-z\u0980-\u09FF]{2,24})/i);
    if (nameMatch) {
      const candidate = nameMatch[1].trim();
      const stopWords = new Set(['a', 'the', 'in', 'from', 'weak', 'good', 'studying', 'class', 'student', 'এখানে', 'খুব']);
      if (!stopWords.has(candidate.toLowerCase())) {
        out.name = candidate;
      }
    }
  }

  // Handle standalone explicit correction if user replies with just a corrected wake time
  // e.g. "Change wake time to 5:00 AM" is already handled above, and "Actually make it 5 AM"
  // requires context from the caller (not guessed blindly).
  return out;
}

/**
 * Checks whether an incoming memory update is allowed to overwrite or remove an existing key.
 * Confirmed user statements (`user_explicit` and `manual`) can NEVER be silently overwritten
 * or removed by AI-inferred assumptions (`ai_inferred`).
 */
export function mergeMemoryWithProvenance(
  existingMemory: Record<string, string>,
  existingMeta: ChatMemoryMeta,
  incoming: { set?: Record<string, string>; remove?: string[] },
  source: MemorySource,
  normalizeKey: (raw: string) => string,
  options?: { maxItems?: number; coreKeys?: Set<string>; now?: number }
): { memory: Record<string, string>; meta: ChatMemoryMeta; changedKeys: string[] } {
  const now = options?.now ?? Date.now();
  const maxItems = options?.maxItems ?? 60;
  const coreKeys = options?.coreKeys;

  const next: Record<string, string> = {};
  const nextMeta: ChatMemoryMeta = {};

  for (const [rawKey, rawVal] of Object.entries(existingMemory || {})) {
    if (typeof rawVal !== 'string') continue;
    const key = normalizeKey(rawKey);
    const val = rawVal.trim().slice(0, 200);
    if (!key || !val || isBlockedMemoryKey(key)) continue;
    next[key] = val;
    const prevMeta = existingMeta?.[key] || existingMeta?.[rawKey];
    nextMeta[key] = prevMeta
      ? { source: prevMeta.source, updatedAt: prevMeta.updatedAt }
      : { source: 'manual', updatedAt: now };
  }

  const changedKeys: string[] = [];
  const isConfirmedSource = (key: string): boolean => {
    const s = nextMeta[key]?.source;
    return s === 'user_explicit' || s === 'manual';
  };

  const keysBeingSet = new Set<string>();
  const setEntries: Array<[string, string]> = [];
  if (incoming.set && typeof incoming.set === 'object' && !Array.isArray(incoming.set)) {
    for (const [rawKey, rawVal] of Object.entries(incoming.set)) {
      if (typeof rawVal !== 'string') continue;
      const key = normalizeKey(rawKey);
      const val = rawVal.trim().replace(/\s+/g, ' ').slice(0, 200);
      if (!key || !val || isBlockedMemoryKey(key)) continue;
      keysBeingSet.add(key);
      setEntries.push([key, val]);
    }
  }

  // Apply removals first, respecting confirmed provenance.
  for (const rawKey of Array.isArray(incoming.remove) ? incoming.remove : []) {
    if (typeof rawKey !== 'string') continue;
    const key = normalizeKey(rawKey);
    if (!key || isBlockedMemoryKey(key) || keysBeingSet.has(key)) continue;
    if (!(key in next)) continue;
    if (source === 'ai_inferred' && isConfirmedSource(key)) continue;
    delete next[key];
    delete nextMeta[key];
    changedKeys.push(key);
  }

  for (const [key, val] of setEntries) {
    const exists = key in next;
    // CRITICAL: AI assumptions must never overwrite confirmed user preferences.
    if (source === 'ai_inferred' && exists && isConfirmedSource(key)) {
      continue;
    }
    const prevVal = next[key];
    delete next[key]; // re-insert as newest
    next[key] = val;
    nextMeta[key] = { source, updatedAt: now };
    if (prevVal !== val) {
      changedKeys.push(key);
    }
  }

  // Evict oldest non-core entries if over budget.
  const entries = Object.entries(next);
  let excess = entries.length - maxItems;
  const trimmedMemory: Record<string, string> = {};
  const trimmedMeta: ChatMemoryMeta = {};
  for (const [k, v] of entries) {
    if ((coreKeys && coreKeys.has(k)) || excess-- <= 0) {
      trimmedMemory[k] = v;
      if (nextMeta[k]) trimmedMeta[k] = nextMeta[k];
    }
  }

  return {
    memory: trimmedMemory,
    meta: trimmedMeta,
    changedKeys: Array.from(new Set(changedKeys)),
  };
}

function normalizeNoteKey(line: string): string {
  return normalizeDigits(line)
    .toLowerCase()
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Cumulatively merges running conversation notes so useful earlier context is
 * never replaced by a shorter single-turn summary.
 */
export function mergeChatNotes(existing: string | undefined, incoming: string | undefined, maxLen = 2200): string {
  const prevRaw = typeof existing === 'string' ? existing.trim() : '';
  const nextRaw = typeof incoming === 'string' ? incoming.trim() : '';
  if (!prevRaw && !nextRaw) return '';
  if (!prevRaw) return nextRaw.slice(0, maxLen);
  if (!nextRaw) return prevRaw.slice(0, maxLen);

  // If the incoming note already contains the previous note verbatim, keep it cleanly.
  if (normalizeNoteKey(nextRaw).includes(normalizeNoteKey(prevRaw)) && nextRaw.length >= prevRaw.length) {
    return nextRaw.slice(0, maxLen);
  }

  const splitNotes = (raw: string): string[] =>
    raw
      .split(/\n+|;\s+|\s*\|\s*/)
      .map((s) => s.replace(/^[-*•]\s*/, '').trim())
      .filter((s) => s.length >= 2);

  const items: string[] = [];
  const seen = new Set<string>();

  for (const line of [...splitNotes(prevRaw), ...splitNotes(nextRaw)]) {
    const key = normalizeNoteKey(line);
    if (!key || seen.has(key)) continue;
    // Skip lines that are already a substring of an existing fuller note
    let covered = false;
    for (const prevKey of seen) {
      if (prevKey.includes(key) && prevKey.length > key.length) {
        covered = true;
        break;
      }
    }
    if (covered) continue;
    seen.add(key);
    items.push(line);
  }

  let joined = items.join('\n');
  while (joined.length > maxLen && items.length > 1) {
    items.shift();
    joined = items.join('\n');
  }
  return joined.slice(0, maxLen);
}
