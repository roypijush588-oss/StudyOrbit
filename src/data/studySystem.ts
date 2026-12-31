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
  /** Present only for one-off calendar date exceptions (YYYY-MM-DD); omitted on recurring weekday templates. */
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

export interface PhaseInfo {
  phase: number;
  period: string;
  title: string;
  mission: string;
  tagline: string;
  bullets: string[];
}

export interface SubjectMethod {
  subject: string;
  sequence: string;
  weeklyEmphasis: string;
}

export interface ExamItem {
  date: string;
  day: string;
  subject: string;
}

export const DAY_ORDER: DayKey[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

export const getTodayDayKey = (): DayKey => {
  const idx = new Date().getDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  const map: DayKey[] = [
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
  ];
  return map[idx];
};

export const WEEKLY_SYSTEM: Record<DayKey, DayPlanData> = {
  monday: {
    key: 'monday',
    shortLabel: 'Mon',
    label: 'Monday',
    subtitle: 'Tuition Heavy',
    primaryFocus: 'English Grammar + Math + Science',
    selfStudyTarget: '3–4 h',
    specialRuleText: 'Heavy tuition: consolidation, not overloading',
    tuitionSummary: '2:30 PM – 9:00 PM · English Grammar, Mathematics, Science',
    slots: [
      { id: 'mon-1', start: '6:00 AM', end: '6:20 AM', title: 'Wake + water + freshen up', meta: 'Routine · 20 min', category: 'routine' },
      { id: 'mon-2', start: '6:20 AM', end: '7:20 AM', title: 'Mathematics: hard topic / problems', meta: 'Mathematics · 1 hr', category: 'study' },
      { id: 'mon-3', start: '7:20 AM', end: '7:50 AM', title: 'Breakfast', meta: 'Break · 30 min', category: 'break' },
      { id: 'mon-4', start: '7:50 AM', end: '8:50 AM', title: 'Science', meta: 'Science · 1 hr', category: 'study' },
      { id: 'mon-5', start: '8:50 AM', end: '9:10 AM', title: 'Break', meta: 'Break · 20 min', category: 'break' },
      { id: 'mon-6', start: '9:10 AM', end: '10:10 AM', title: 'English Grammar', meta: 'English · 1 hr', category: 'study' },
      { id: 'mon-7', start: '10:10 AM', end: '10:40 AM', title: 'Break', meta: 'Break · 30 min', category: 'break' },
      { id: 'mon-8', start: '10:40 AM', end: '11:25 AM', title: 'Active Recall', meta: 'Recall · 45 min', category: 'recall' },
      { id: 'mon-9', start: '11:25 AM', end: '12:30 PM', title: 'Lunch + rest', meta: 'Break · 1 hr 5 min', category: 'break' },
      { id: 'mon-10', start: '12:30 PM', end: '1:20 PM', title: 'Tuition preparation / homework', meta: 'Prep · 50 min', category: 'prep' },
      { id: 'mon-11', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'mon-12', start: '1:55 PM', end: '2:20 PM', title: 'Freshen + snack', meta: 'Break · 25 min', category: 'break' },
      { id: 'mon-13', start: '2:30 PM', end: '9:00 PM', title: 'TUITION: English Grammar + Mathematics + Science', meta: 'Tuition · 6 hr 30 min', category: 'tuition' },
      { id: 'mon-14', start: '9:00 PM', end: '9:30 PM', title: 'Dinner', meta: 'Break · 30 min', category: 'break' },
      { id: 'mon-15', start: '9:30 PM', end: '9:45 PM', title: 'Tuition recall only', meta: 'Recall · 15 min', category: 'recall' },
      { id: 'mon-16', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
  tuesday: {
    key: 'tuesday',
    shortLabel: 'Tue',
    label: 'Tuesday',
    subtitle: 'Golden Self-Study Day',
    primaryFocus: 'Deep Math + Science + Humanities + Language',
    selfStudyTarget: '6–7 h',
    specialRuleTitle: 'TUESDAY TEST MODE',
    specialRuleText: 'Every second Tuesday, replace the 2:05–5:05 PM block with a 3-hour serious timed mock. Analyse errors the same evening.',
    tuitionSummary: 'No tuition · Golden Self-Study Day',
    slots: [
      { id: 'tue-1', start: '6:00 AM', end: '6:20 AM', title: 'Wake + morning routine', meta: 'Routine · 20 min', category: 'routine' },
      { id: 'tue-2', start: '6:20 AM', end: '8:00 AM', title: 'Mathematics Deep Work', meta: 'Mathematics · 1 hr 40 min', category: 'study' },
      { id: 'tue-3', start: '8:00 AM', end: '8:30 AM', title: 'Breakfast', meta: 'Break · 30 min', category: 'break' },
      { id: 'tue-4', start: '8:30 AM', end: '10:00 AM', title: 'Science: core concepts', meta: 'Science · 1 hr 30 min', category: 'study' },
      { id: 'tue-5', start: '10:00 AM', end: '10:30 AM', title: 'Break', meta: 'Break · 30 min', category: 'break' },
      { id: 'tue-6', start: '10:30 AM', end: '12:00 PM', title: 'History / Geography', meta: 'Social Studies · 1 hr 30 min', category: 'study' },
      { id: 'tue-7', start: '12:00 PM', end: '1:00 PM', title: 'Lunch + rest', meta: 'Break · 1 hr', category: 'break' },
      { id: 'tue-8', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'tue-9', start: '2:05 PM', end: '3:35 PM', title: 'Mathematics Problems / Practice', meta: 'Mathematics · 1 hr 30 min', category: 'study' },
      { id: 'tue-10', start: '3:35 PM', end: '4:00 PM', title: 'Break', meta: 'Break · 25 min', category: 'break' },
      { id: 'tue-11', start: '4:00 PM', end: '5:30 PM', title: 'Language / English', meta: 'Languages · 1 hr 30 min', category: 'study' },
      { id: 'tue-12', start: '5:30 PM', end: '6:15 PM', title: 'Rest + snack', meta: 'Break · 45 min', category: 'break' },
      { id: 'tue-13', start: '6:15 PM', end: '7:15 PM', title: 'Science revision', meta: 'Science · 1 hr', category: 'study' },
      { id: 'tue-14', start: '7:15 PM', end: '8:00 PM', title: 'Dinner', meta: 'Break · 45 min', category: 'break' },
      { id: 'tue-15', start: '8:00 PM', end: '8:45 PM', title: 'Error Book + Active Recall', meta: 'Error Log · 45 min', category: 'error' },
      { id: 'tue-16', start: '8:45 PM', end: '9:15 PM', title: 'Next-day preparation', meta: 'Prep · 30 min', category: 'prep' },
      { id: 'tue-17', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
  wednesday: {
    key: 'wednesday',
    shortLabel: 'Wed',
    label: 'Wednesday',
    subtitle: 'Math + Science Practice',
    primaryFocus: 'Math + Science reinforcement',
    selfStudyTarget: '4–5 h',
    specialRuleText: 'Class review + problem solving',
    tuitionSummary: '8:30 AM – 12:00 PM · Mathematics, Science',
    slots: [
      { id: 'wed-1', start: '6:00 AM', end: '6:20 AM', title: 'Wake + morning routine', meta: 'Routine · 20 min', category: 'routine' },
      { id: 'wed-2', start: '6:20 AM', end: '7:20 AM', title: 'Mathematics revision', meta: 'Mathematics · 1 hr', category: 'study' },
      { id: 'wed-3', start: '7:20 AM', end: '7:50 AM', title: 'Breakfast', meta: 'Break · 30 min', category: 'break' },
      { id: 'wed-4', start: '8:30 AM', end: '12:00 PM', title: 'CLASSES / TUITION: Mathematics + Science', meta: 'Classes · 3 hr 30 min', category: 'tuition' },
      { id: 'wed-5', start: '12:00 PM', end: '1:00 PM', title: 'Lunch + rest', meta: 'Break · 1 hr', category: 'break' },
      { id: 'wed-6', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'wed-7', start: '2:05 PM', end: '3:35 PM', title: 'Science self-study', meta: 'Science · 1 hr 30 min', category: 'study' },
      { id: 'wed-8', start: '3:35 PM', end: '3:50 PM', title: 'Break', meta: 'Break · 15 min', category: 'break' },
      { id: 'wed-9', start: '3:50 PM', end: '5:20 PM', title: 'Mathematics practice', meta: 'Mathematics · 1 hr 30 min', category: 'study' },
      { id: 'wed-10', start: '5:20 PM', end: '6:00 PM', title: 'Rest', meta: 'Break · 40 min', category: 'break' },
      { id: 'wed-11', start: '6:00 PM', end: '7:00 PM', title: 'Language / English / Humanities', meta: 'Languages & Social Studies · 1 hr', category: 'study' },
      { id: 'wed-12', start: '7:00 PM', end: '8:00 PM', title: 'Dinner', meta: 'Break · 1 hr', category: 'break' },
      { id: 'wed-13', start: '8:00 PM', end: '8:45 PM', title: 'Homework + recall', meta: 'Recall · 45 min', category: 'recall' },
      { id: 'wed-14', start: '8:45 PM', end: '9:30 PM', title: 'Light revision', meta: 'Revision · 45 min', category: 'prep' },
      { id: 'wed-15', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
  thursday: {
    key: 'thursday',
    shortLabel: 'Thu',
    label: 'Thursday',
    subtitle: 'Languages + Humanities',
    primaryFocus: 'Language + History + Geography',
    selfStudyTarget: '4–5 h',
    specialRuleText: 'Answer writing is mandatory',
    tuitionSummary: '7:30 AM – 10:30 AM · Language, History, Geography',
    slots: [
      { id: 'thu-1', start: '6:00 AM', end: '6:20 AM', title: 'Wake + morning routine', meta: 'Routine · 20 min', category: 'routine' },
      { id: 'thu-2', start: '6:20 AM', end: '7:00 AM', title: 'Language Grammar / quick revision', meta: 'Language · 40 min', category: 'study' },
      { id: 'thu-3', start: '7:00 AM', end: '7:20 AM', title: 'Breakfast', meta: 'Break · 20 min', category: 'break' },
      { id: 'thu-4', start: '7:30 AM', end: '10:30 AM', title: 'CLASSES / TUITION: Language + History + Geography', meta: 'Classes · 3 hr', category: 'tuition' },
      { id: 'thu-5', start: '10:30 AM', end: '11:15 AM', title: 'Rest + snack', meta: 'Break · 45 min', category: 'break' },
      { id: 'thu-6', start: '11:15 AM', end: '12:45 PM', title: 'History', meta: 'History · 1 hr 30 min', category: 'study' },
      { id: 'thu-7', start: '12:45 PM', end: '1:20 PM', title: 'Lunch', meta: 'Break · 35 min', category: 'break' },
      { id: 'thu-8', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'thu-9', start: '2:05 PM', end: '3:35 PM', title: 'Geography + map/diagram practice', meta: 'Geography · 1 hr 30 min', category: 'study' },
      { id: 'thu-10', start: '3:35 PM', end: '3:50 PM', title: 'Break', meta: 'Break · 15 min', category: 'break' },
      { id: 'thu-11', start: '3:50 PM', end: '5:20 PM', title: 'Language literature & writing', meta: 'Language · 1 hr 30 min', category: 'study' },
      { id: 'thu-12', start: '5:20 PM', end: '6:00 PM', title: 'Rest', meta: 'Break · 40 min', category: 'break' },
      { id: 'thu-13', start: '6:00 PM', end: '7:00 PM', title: 'Mathematics', meta: 'Mathematics · 1 hr', category: 'study' },
      { id: 'thu-14', start: '7:00 PM', end: '8:00 PM', title: 'Dinner', meta: 'Break · 1 hr', category: 'break' },
      { id: 'thu-15', start: '8:00 PM', end: '9:00 PM', title: 'Answer writing / grammar', meta: 'Written Practice · 1 hr', category: 'recall' },
      { id: 'thu-16', start: '9:00 PM', end: '9:30 PM', title: 'Error Log', meta: 'Error Log · 30 min', category: 'error' },
      { id: 'thu-17', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
  friday: {
    key: 'friday',
    shortLabel: 'Fri',
    label: 'Friday',
    subtitle: 'Heavy Class Load',
    primaryFocus: 'Math + Science + class review',
    selfStudyTarget: '~2–3 h',
    specialRuleTitle: 'FRIDAY RULE',
    specialRuleText: 'Heavy class days take energy. Protect sleep instead of chasing extra study hours.',
    tuitionSummary: '7:00–10:00 AM + 3:30–9:00 PM · Math, Science, Humanities',
    slots: [
      { id: 'fri-1', start: '6:00 AM', end: '6:25 AM', title: 'Wake + breakfast / get ready', meta: 'Routine · 25 min', category: 'routine' },
      { id: 'fri-2', start: '7:00 AM', end: '10:00 AM', title: 'CLASSES / TUITION: Math + Science', meta: 'Classes · 3 hr', category: 'tuition' },
      { id: 'fri-3', start: '10:00 AM', end: '10:30 AM', title: 'Break', meta: 'Break · 30 min', category: 'break' },
      { id: 'fri-4', start: '10:30 AM', end: '12:00 PM', title: 'Science / Math revision', meta: 'Science & Math · 1 hr 30 min', category: 'study' },
      { id: 'fri-5', start: '12:00 PM', end: '1:00 PM', title: 'Lunch + rest', meta: 'Break · 1 hr', category: 'break' },
      { id: 'fri-6', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'fri-7', start: '2:05 PM', end: '3:00 PM', title: 'Formula + quick revision', meta: 'Recall · 55 min', category: 'recall' },
      { id: 'fri-8', start: '3:00 PM', end: '3:25 PM', title: 'Snack + leave', meta: 'Break · 25 min', category: 'break' },
      { id: 'fri-9', start: '3:30 PM', end: '9:00 PM', title: 'CLASSES / TUITION: History + Science + Math', meta: 'Classes · 5 hr 30 min', category: 'tuition' },
      { id: 'fri-10', start: '9:00 PM', end: '9:30 PM', title: 'Dinner', meta: 'Break · 30 min', category: 'break' },
      { id: 'fri-11', start: '9:30 PM', end: '9:45 PM', title: 'Very light recall', meta: 'Recall · 15 min', category: 'recall' },
      { id: 'fri-12', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
  saturday: {
    key: 'saturday',
    shortLabel: 'Sat',
    label: 'Saturday',
    subtitle: 'Deep Practice Day',
    primaryFocus: 'Language + Geography + Math + Science',
    selfStudyTarget: '4–5 h',
    specialRuleText: 'Morning deep work before afternoon classes',
    tuitionSummary: '3:30 PM – 9:00 PM · Language, Geography, Math, Science',
    slots: [
      { id: 'sat-1', start: '6:00 AM', end: '6:20 AM', title: 'Wake + morning routine', meta: 'Routine · 20 min', category: 'routine' },
      { id: 'sat-2', start: '6:20 AM', end: '7:50 AM', title: 'Mathematics Hard Problems', meta: 'Mathematics · 1 hr 30 min', category: 'study' },
      { id: 'sat-3', start: '7:50 AM', end: '8:20 AM', title: 'Breakfast', meta: 'Break · 30 min', category: 'break' },
      { id: 'sat-4', start: '8:20 AM', end: '9:20 AM', title: 'Science practice', meta: 'Science · 1 hr', category: 'study' },
      { id: 'sat-5', start: '9:20 AM', end: '9:40 AM', title: 'Break', meta: 'Break · 20 min', category: 'break' },
      { id: 'sat-6', start: '9:40 AM', end: '10:40 AM', title: 'Geography', meta: 'Geography · 1 hr', category: 'study' },
      { id: 'sat-7', start: '10:40 AM', end: '11:00 AM', title: 'Break', meta: 'Break · 20 min', category: 'break' },
      { id: 'sat-8', start: '11:00 AM', end: '12:00 PM', title: 'Language / Writing', meta: 'Language · 1 hr', category: 'study' },
      { id: 'sat-9', start: '12:00 PM', end: '1:15 PM', title: 'Lunch + rest', meta: 'Break · 1 hr 15 min', category: 'break' },
      { id: 'sat-10', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'sat-11', start: '2:05 PM', end: '3:00 PM', title: 'Class preparation', meta: 'Prep · 55 min', category: 'prep' },
      { id: 'sat-12', start: '3:30 PM', end: '9:00 PM', title: 'CLASSES / TUITION: Language + Geography + Math + Science', meta: 'Classes · 5 hr 30 min', category: 'tuition' },
      { id: 'sat-13', start: '9:00 PM', end: '9:30 PM', title: 'Dinner', meta: 'Break · 30 min', category: 'break' },
      { id: 'sat-14', start: '9:30 PM', end: '9:45 PM', title: 'Recall + Error Log', meta: 'Error Log · 15 min', category: 'error' },
      { id: 'sat-15', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
  sunday: {
    key: 'sunday',
    shortLabel: 'Sun',
    label: 'Sunday',
    subtitle: 'Revision + Audit',
    primaryFocus: 'English + Math + Language + History',
    selfStudyTarget: '2–3 h',
    specialRuleText: 'Weekly audit + weak-topic repair',
    tuitionSummary: 'Weekly review, weak-topic repair, and next-week planning',
    slots: [
      { id: 'sun-1', start: '6:00 AM', end: '6:15 AM', title: 'Wake + morning routine', meta: 'Routine · 15 min', category: 'routine' },
      { id: 'sun-2', start: '6:15 AM', end: '7:15 AM', title: 'English Literature & Reading', meta: 'English · 1 hr', category: 'study' },
      { id: 'sun-3', start: '7:15 AM', end: '7:40 AM', title: 'Breakfast', meta: 'Break · 25 min', category: 'break' },
      { id: 'sun-4', start: '8:00 AM', end: '1:00 PM', title: 'Mock Test / Guided Practice', meta: 'Practice · 5 hr', category: 'tuition' },
      { id: 'sun-5', start: '1:00 PM', end: '1:20 PM', title: 'Lunch', meta: 'Break · 20 min', category: 'break' },
      { id: 'sun-6', start: '1:30 PM', end: '1:55 PM', title: 'Workout', meta: 'Health · 25 min', category: 'health' },
      { id: 'sun-7', start: '2:05 PM', end: '3:05 PM', title: 'Weekly weak-topic repair', meta: 'Revision · 1 hr', category: 'study' },
      { id: 'sun-8', start: '3:05 PM', end: '3:30 PM', title: 'Rest + snack', meta: 'Break · 25 min', category: 'break' },
      { id: 'sun-9', start: '4:00 PM', end: '7:00 PM', title: 'Language + History Revision', meta: 'Revision · 3 hr', category: 'tuition' },
      { id: 'sun-10', start: '7:00 PM', end: '7:40 PM', title: 'Dinner', meta: 'Break · 40 min', category: 'break' },
      { id: 'sun-11', start: '7:40 PM', end: '8:30 PM', title: 'Weekly Revision', meta: 'Revision · 50 min', category: 'recall' },
      { id: 'sun-12', start: '8:30 PM', end: '9:00 PM', title: 'Weekly Performance Audit', meta: 'Audit · 30 min', category: 'error' },
      { id: 'sun-13', start: '9:00 PM', end: '9:20 PM', title: 'Next-week planning', meta: 'Prep · 20 min', category: 'prep' },
      { id: 'sun-14', start: '10:00 PM', end: '6:00 AM', title: 'Sleep', meta: 'Rest · 8 hr target', category: 'health' },
    ],
  },
};

export const PHASES: PhaseInfo[] = [
  {
    phase: 0,
    period: '30 Sep 2026',
    title: 'Setup',
    mission: 'Setup + baseline + trackers',
    tagline: 'Initial baseline and system setup.',
    bullets: [
      'Fixed wake-up 6:00 AM, workout 1:30–1:55 PM, sleep 10:00 PM–6:00 AM.',
      'Set up Error Book and weekly scorecard.',
    ],
  },
  {
    phase: 1,
    period: 'October 2026',
    title: 'Syllabus Attack',
    mission: 'Syllabus Attack: first-pass learning',
    tagline: 'October = learn the syllabus properly for the first time.',
    bullets: [
      'Complete a strong first-pass of the syllabus across all subjects.',
      'Mathematics: concept + formula + worked examples + graded problem sets.',
      'Science: concept + definitions + equations/diagrams + numericals.',
      'History/Geography: textbook-based notes + structured answer practice.',
      'Languages/English: literature + grammar + writing practice.',
      'Weekly: one Math/Science test and one language/humanities test.',
      'Month-end: one half-syllabus mock and detailed error analysis.',
    ],
  },
  {
    phase: 2,
    period: 'November 2026',
    title: 'Finish Everything',
    mission: 'Finish syllabus + exam-style practice',
    tagline: 'Finish remaining chapters and move from learning to practice.',
    bullets: [
      'Complete remaining first-pass chapters across all subjects.',
      'Practice textbook questions, past papers, and timed written answers.',
      'Every chapter must have a status: Green = completed, Yellow = needs revision, Red = weak.',
      'Clear weak chapters early before final revision begins.',
      'Weekly: timed practice test + humanities/language writing check.',
      'Month-end: two full or near-full syllabus papers.',
    ],
  },
  {
    phase: 3,
    period: 'December 2026',
    title: 'Syllabus Lock',
    mission: 'Syllabus Lock + revision cycles',
    tagline: 'Reduce new learning and increase retrieval, writing and testing.',
    bullets: [
      'Close any remaining syllabus topics as early as possible.',
      'Use revision cycles: R1 = recall, R2 = important questions, R3 = written answers, R4 = timed test.',
      'Every subject gets active recall; passive rereading alone is not enough.',
      'Run full exam-style mock simulations under real time limits.',
      'Analyse every major mistake as Concept Error, Silly Error or Time Error.',
    ],
  },
  {
    phase: 4,
    period: 'January 2027',
    title: 'Exam Mode',
    mission: 'Exam Simulation + timed papers',
    tagline: 'Train for the exam hall, not just the textbook.',
    bullets: [
      'Monday: weak-topic repair · Tuesday: full or major timed test.',
      'Wednesday: mistake correction · Thursday: answer writing.',
      'Friday: revision + consolidation · Saturday: hard problem solving · Sunday: mock + weekly audit.',
      'Use at least two serious timed papers/major-paper sessions each week when practical.',
    ],
  },
  {
    phase: 5,
    period: 'February → Exam',
    title: 'Final Execution',
    mission: 'Final revision + exam execution',
    tagline: 'Follow your official exam timetable for your final countdown.',
    bullets: [
      '7–10 days before each exam: focus primarily on the upcoming subject while keeping error logs fresh.',
      'Previous night: formulas, definitions, diagrams, important answers and Error Book only.',
      'No all-nighter. Protect the 8-hour sleep target.',
      'After each exam, move mentally to the next subject. Do not replay the completed paper.',
      'Adjust the final 2–3 weeks to match your school, college, or board exam dates.',
    ],
  },
];

export const SUBJECT_METHODS: SubjectMethod[] = [
  {
    subject: 'Mathematics',
    sequence: 'Concept; Formula; Examples; Easy; Medium; Hard; Timed',
    weeklyEmphasis: '3+ problem sessions/week; formula recall; error log',
  },
  {
    subject: 'Science',
    sequence: 'Concept; Formula/Process; Diagram; Numerical; Exam question',
    weeklyEmphasis: 'Practice numericals, diagrams, and core definitions',
  },
  {
    subject: 'History',
    sequence: 'Cause; Event; Development; Result; Significance',
    weeklyEmphasis: 'Structured answer writing',
  },
  {
    subject: 'Geography',
    sequence: 'Concept; Characteristics; Cause; Effect; Example; Map',
    weeklyEmphasis: 'Map/diagram + point-wise answers',
  },
  {
    subject: 'Language',
    sequence: 'Literature; Meaning; Theme; Questions; Grammar; Writing',
    weeklyEmphasis: 'Regular writing + language accuracy',
  },
  {
    subject: 'English',
    sequence: 'Literature; Comprehension; Grammar; Writing',
    weeklyEmphasis: 'Timed writing + grammar + literature recall',
  },
  {
    subject: 'Computer Science',
    sequence: 'Concept; Logic/Syntax; Examples; Practice; Debugging',
    weeklyEmphasis: 'Hands-on problem solving + theory recall',
  },
];

export const STUDY_BLOCK_STEPS = [
  { step: 'STEP 1 · LEARN', detail: '25–40 min: understand the concept, not just copy it.' },
  { step: 'STEP 2 · RECALL', detail: '5–10 min: close the book and reproduce key ideas from memory.' },
  { step: 'STEP 3 · PRACTICE', detail: '20–30 min: solve, write, draw, explain or answer questions.' },
  { step: 'STEP 4 · CORRECT', detail: '5 min: mark errors and enter important ones into the Error Book.' },
];

export const REVISION_RULE = [
  { when: 'Day 0', action: 'First learning + practice' },
  { when: 'Day 1', action: '10–15 minute active recall' },
  { when: 'Day 7', action: 'Question practice / mini test' },
  { when: 'Day 30', action: 'Mini test + confidence check' },
];

export const PRESSURE_PROTOCOLS = [
  {
    type: 'GREEN' as const,
    label: 'Normal day',
    rule: 'Follow full schedule.',
  },
  {
    type: 'YELLOW' as const,
    label: 'Heavy tuition / tired',
    rule: 'Tuition work + one major self-study block + revision.',
  },
  {
    type: 'RED' as const,
    label: 'Very heavy day',
    rule: 'Tuition + 30–45 min revision + Error Book + sleep. Do not chase hours.',
  },
];

export const WEEKLY_SCORECARD_TEMPLATE = [
  { id: 'tuition', metric: 'Tuition attendance', target: '100%' },
  { id: 'blocks', metric: 'Focused study blocks', target: '25–30' },
  { id: 'math', metric: 'Math practice', target: '3+ sessions' },
  { id: 'science', metric: 'Science practice', target: '3+ sessions' },
  { id: 'humanities', metric: 'Humanities answer-writing', target: '2+ sessions' },
  { id: 'tests', metric: 'Timed tests', target: '1–2' },
  { id: 'errorlog', metric: 'Error Log updated', target: '100%' },
  { id: 'workout', metric: 'Workout', target: '7/7 attempted' },
  { id: 'sleep', metric: 'Sleep', target: '8 h/night' },
  { id: 'errors', metric: 'Repeated errors', target: 'Decrease weekly' },
];

export const FINAL_CHECKLIST_ITEMS = [
  'Entire syllabus has a tracked status.',
  'Every completed chapter has active recall evidence.',
  'Mathematics problems have been done under time pressure.',
  'Science numericals/equations/diagrams have been written, not just read.',
  'Language and Humanities answers have been written with a timer.',
  'Error Book is updated and repeated mistakes are decreasing.',
  'At least one serious timed paper is analysed every week during the test-heavy phases.',
  'Sleep is protected at 10:00 PM – 6:00 AM.',
  'Workout stays at the fixed 1:30 PM slot unless illness or a genuine schedule conflict requires a change.',
  'Your official exam timetable is confirmed before locking the final countdown plan.',
];

export const EXAMS: ExamItem[] = [
  { date: '2027-03-02', day: 'Tuesday', subject: 'English' },
  { date: '2027-03-04', day: 'Thursday', subject: 'Language' },
  { date: '2027-03-06', day: 'Saturday', subject: 'History' },
  { date: '2027-03-08', day: 'Monday', subject: 'Geography' },
  { date: '2027-03-10', day: 'Wednesday', subject: 'Mathematics' },
  { date: '2027-03-12', day: 'Friday', subject: 'Science' },
  { date: '2027-03-15', day: 'Monday', subject: 'Computer Science' },
  { date: '2027-03-16', day: 'Tuesday', subject: 'Elective / Optional' },
];
