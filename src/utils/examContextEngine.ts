// Pure exam-planning context engine shared by client and server.
// Resolves relative exam dates from local todayISO using UTC calendar math
// and detects local/school tests that need missing subject/chapter clarification.

export interface ResolvedExamDate {
  label: string;
  dateISO: string;
  weekday: string;
  daysLeft: number;
}

export interface ExamQueryAnalysis {
  isLocalTest: boolean;
  isPublicExam: boolean;
  resolvedDates: ResolvedExamDate[];
  hasSubjects: boolean;
  hasChapters: boolean;
  missingInfo: string[];
  needsClarification: boolean;
  clarificationHint: string;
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

export function isValidCalendarISO(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toUTCDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUTCISO(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftCalendarISO(iso: string, deltaDays: number): string {
  const dt = toUTCDate(iso);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatUTCISO(dt);
}

export function daysBetweenCalendarISO(fromISO: string, toISO: string): number {
  const a = toUTCDate(fromISO).getTime();
  const b = toUTCDate(toISO).getTime();
  return Math.round((b - a) / 86_400_000);
}

export function getWeekdayNameForISO(iso: string): string {
  if (!isValidCalendarISO(iso)) return '';
  return WEEKDAY_NAMES[toUTCDate(iso).getUTCDay()] || '';
}

const WEEKDAY_PATTERNS: Array<{ dayIndex: number; label: string; re: RegExp }> = [
  { dayIndex: 0, label: 'Sunday', re: /\b(?:sunday|sun|robibar(?:e)?|robbar|ravivar|itwar)\b|রবিবারে|রবিবার|রব্বার|रविवार|इतवार/i },
  { dayIndex: 1, label: 'Monday', re: /\b(?:monday|mon|sombar(?:e)?|somwar)\b|সোমবারে|সোমবার|सोमवार/i },
  { dayIndex: 2, label: 'Tuesday', re: /\b(?:tuesday|tue|tues|mongolbar(?:e)?|mangalwar)\b|মঙ্গলবারে|মঙ্গলবার|मंगलवार/i },
  { dayIndex: 3, label: 'Wednesday', re: /\b(?:wednesday|wed|budhbar(?:e)?|budhwar)\b|বুধবারে|বুধবার|बुधवार/i },
  { dayIndex: 4, label: 'Thursday', re: /\b(?:thursday|thu|thur|thurs|brihospotibar(?:e)?|guruwar)\b|বৃহস্পতিবারে|বৃহস্পতিবার|गुरुवार/i },
  { dayIndex: 5, label: 'Friday', re: /\b(?:friday|fri|shukrobar(?:e)?|sukrobar(?:e)?|shukrawar)\b|শুক্রবারে|শুক্রবার|शुक्रवार/i },
  { dayIndex: 6, label: 'Saturday', re: /\b(?:saturday|sat|shonibar(?:e)?|sonibar(?:e)?|shaniwar)\b|শনিবারে|শনিবার|शनिवार/i },
];

/**
 * Deterministically resolves relative date expressions in English, Bengali,
 * Banglish, and Hindi into exact YYYY-MM-DD calendar dates anchored to todayISO.
 */
export function resolveRelativeExamDates(rawText: string, todayISO: string): ResolvedExamDate[] {
  if (!rawText || !isValidCalendarISO(todayISO)) return [];
  const text = normDigits(rawText);
  const found = new Map<string, ResolvedExamDate>();
  const add = (label: string, dateISO: string) => {
    if (!isValidCalendarISO(dateISO) || found.has(dateISO)) return;
    found.set(dateISO, {
      label,
      dateISO,
      weekday: getWeekdayNameForISO(dateISO),
      daysLeft: daysBetweenCalendarISO(todayISO, dateISO),
    });
  };

  // Explicit ISO dates
  const isoRe = /\b(20\d{2}-\d{2}-\d{2})\b/g;
  let im: RegExpExecArray | null;
  while ((im = isoRe.exec(text)) !== null) {
    add(im[1], im[1]);
  }

  // "in N days" / "N days left" / "N দিন পর" / "N দিন বাকি" / "N din baad"
  const inDaysRe =
    /(?:in\s+(\d{1,3})\s+days?|(\d{1,3})\s+days?\s*(?:left|away|from now|later)|(\d{1,3})\s*(?:দিন|din)\s*(?:পর|পড়|বাকি|por|baad|bad|baki|mein|me))/i;
  const dm = inDaysRe.exec(text);
  if (dm) {
    const n = Number(dm[1] || dm[2] || dm[3]);
    if (Number.isFinite(n) && n >= 0 && n <= 365) {
      add(`in ${n} day${n === 1 ? '' : 's'}`, shiftCalendarISO(todayISO, n));
    }
  }

  // Day after tomorrow (check before tomorrow)
  if (/\b(?:day after tomorrow|parso|porshu|porsu)\b|আগামীপরশু|পরশু/i.test(text)) {
    add('day after tomorrow', shiftCalendarISO(todayISO, 2));
  }

  // Tomorrow (check আগামীকাল before কাল)
  if (/\b(?:tomorrow|agomikal|aagamikal)\b|আগামীকাল|কালকে|\bকাল\b/i.test(text)) {
    add('tomorrow', shiftCalendarISO(todayISO, 1));
  } else if (/\bkal\b/i.test(text) && !/\b(?:yesterday|gokto kal)\b/i.test(text)) {
    add('tomorrow', shiftCalendarISO(todayISO, 1));
  }

  // Today
  if (/\b(?:today|aaj)\b|আজকে|\bআজ\b/i.test(text)) {
    add('today', todayISO);
  }

  // Upcoming weekday mentions (e.g. "next Sunday", "আগামী রবিবারে")
  // Exclude recurring rules like "every Sunday" / "প্রতি রবিবার".
  const isRecurringWeekday = /\b(?:every|each)\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|প্রতি\s+(?:রবিবার|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার)/i.test(text);
  if (!isRecurringWeekday) {
    const todayIdx = toUTCDate(todayISO).getUTCDay();
    for (const wp of WEEKDAY_PATTERNS) {
      if (wp.re.test(text)) {
        const deltaRaw = (wp.dayIndex - todayIdx + 7) % 7;
        // "next Sunday" / "আগামী রবিবারে" always points to the upcoming future Sunday (7 days if today is Sunday).
        const delta = deltaRaw === 0 ? 7 : deltaRaw;
        add(`upcoming ${wp.label}`, shiftCalendarISO(todayISO, delta));
      }
    }
  }

  return Array.from(found.values()).sort((a, b) => a.dateISO.localeCompare(b.dateISO));
}

const LOCAL_TEST_RE =
  /\b(?:tuition test|coaching test|class test|unit test|school test|internal test|mock at tuition|weekly quiz|surprise test|chapter test|monthly test|weekly test|school mock|half[- ]yearly|pre[- ]board|my test|a test|have a test)\b|টিউশন\s*পরীক্ষা|স্কুল\s*পরীক্ষা|ক্লাস\s*টেস্ট|ইউনিট\s*টেস্ট|চ্যাপ্টার\s*টেস্ট|টেস্ট\s*আছে|পরীক্ষা\s*আছে|মক\s*টেস্ট|test\s*ache|porikkha\s*ache/i;

const PUBLIC_EXAM_RE =
  /\b(?:madhyamik|madhyomik|wbbse|wbchse|higher secondary|uchchomadhyamik|hs exam|hs 20\d{2}|cbse|icse|isc|neet|jee|wbjee|cuet|upsc|ssc|railways|board exam|boards|olympiad|ntse|kvpy|state board|gate exam|cat exam|clat|sat exam|ielts|toefl)\b|মাধ্যমিক|উচ্চ মাধ্যমিক|বোর্ড পরীক্ষা/i;

const SUBJECT_RE =
  /\b(?:math|maths|mathematics|physics|chemistry|biology|bio|life science|physical science|science|english|bengali|bangla|hindi|history|geography|geo|computer|cs|economics|econ|accountancy|accounts|business studies|pol science|political science|sociology|psychology|philosophy|sanskrit|statistics|stats)\b|অঙ্ক|অংক|গণিত|পদার্থবিজ্ঞান|পদার্থবিদ্যা|ফিজিক্স|রসায়ন|কেমিস্ট্রি|জীববিজ্ঞান|জীবনবিজ্ঞান|বায়োলজি|ভৌতবিজ্ঞান|বিজ্ঞান|ইংরেজি|বাংলা|হিন্দি|ইতিহাস|ভূগোল|কম্পিউটার|অর্থনীতি|ইকোনমিক্স/i;

const CHAPTER_SYLLABUS_RE =
  /\b(?:chapter|chapters|ch\.?\s*\d|unit\s*\d|lesson|topic|topics|syllabus|portion|optics|light|electricity|magnetism|mechanics|kinematics|thermodynamics|waves|modern physics|electrostatics|gravitation|motion|force|algebra|geometry|trigonometry|calculus|probability|matrices|vectors|quadratic|mensuration|arithmetic|organic|inorganic|acids|bases|carbon|periodic|metals|genetics|heredity|cell|reproduction|evolution|ecosystem|grammar|essay|writing|comprehension|poem|prose|algebraic|triangle|circle|theorem)\b|অধ্যায়|অধ্যায়|চ্যাপ্টার|সিলেবাস|আলো|তড়িৎ|তড়িৎ|বল|গতি|তাপ|তরঙ্গ|বীজগণিত|জ্যামিতি|ত্রিকোণমিতি|পরিমিতি|পাটিগণিত|রাসায়নিক|জৈব|বংশগতি|কোষ|ব্যাকরণ|প্রবন্ধ|গদ্য|পদ্য|টপিক/i;

/**
 * Analyzes an exam/test prompt together with recent user turns in the same chat
 * to identify whether a local/school test is missing essential subjects or chapters.
 */
export function analyzeExamQuery(params: {
  userText: string;
  recentUserTexts?: string[];
  todayISO: string;
  memory?: Record<string, string>;
  secondaryExams?: Array<{ title: string; date: string; subject: string; syllabus?: string }>;
}): ExamQueryAnalysis {
  const combinedRecent = [params.userText, ...(params.recentUserTexts || []).slice(-4)].join('\n');
  const resolvedDates = resolveRelativeExamDates(params.userText, params.todayISO);
  const allResolved =
    resolvedDates.length > 0
      ? resolvedDates
      : resolveRelativeExamDates(combinedRecent, params.todayISO);

  const isPublicExam = PUBLIC_EXAM_RE.test(params.userText) || (PUBLIC_EXAM_RE.test(combinedRecent) && !LOCAL_TEST_RE.test(params.userText));
  const isLocalTest = LOCAL_TEST_RE.test(params.userText) || (LOCAL_TEST_RE.test(combinedRecent) && !isPublicExam);

  // Check if a saved secondary exam already supplies subject/syllabus for the resolved date.
  const matchingSecondary = (params.secondaryExams || []).find((ex) =>
    allResolved.some((d) => d.dateISO === ex.date)
  );

  const hasSubjects =
    SUBJECT_RE.test(combinedRecent) ||
    Boolean(matchingSecondary?.subject && matchingSecondary.subject !== 'General' && matchingSecondary.subject !== 'Multiple subjects');

  const hasChapters =
    CHAPTER_SYLLABUS_RE.test(combinedRecent) ||
    Boolean(matchingSecondary?.syllabus && matchingSecondary.syllabus.trim().length > 4);

  const missingInfo: string[] = [];
  if (isLocalTest && !isPublicExam) {
    if (allResolved.length === 0) missingInfo.push('exact test date');
    if (!hasSubjects) missingInfo.push('subject(s)');
    if (!hasChapters) missingInfo.push('chapter(s) or syllabus');
  }

  const needsClarification = isLocalTest && !isPublicExam && missingInfo.length > 0;
  let clarificationHint = '';
  if (needsClarification) {
    const dateNote =
      resolvedDates.length > 0
        ? `Resolved date(s): ${resolvedDates.map((d) => `${d.weekday} ${d.dateISO} (${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'} left)`).join(', ')}. `
        : '';
    clarificationHint = `${dateNote}This is a local/private school or tuition test, NOT a public board exam. Missing from student so far: ${missingInfo.join(', ')}. DO NOT invent subjects, chapters, syllabus, or emit an exam-plan-json yet. Confirm the exact resolved date, then ask concisely ONLY for the missing item(s): ${missingInfo.join(' and ')}.`;
  }

  return {
    isLocalTest: isLocalTest && !isPublicExam,
    isPublicExam,
    resolvedDates: allResolved,
    hasSubjects,
    hasChapters,
    missingInfo,
    needsClarification,
    clarificationHint,
  };
}
