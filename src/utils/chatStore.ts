import {
  extractExplicitPreferences,
  mergeChatNotes,
  mergeMemoryWithProvenance,
  type ChatMemoryMeta,
  type MemorySource,
} from './memoryEngine';

export {
  extractExplicitPreferences,
  mergeChatNotes,
  type ChatMemoryMeta,
  type MemorySource,
};

// Chat history and the student's saved preferences, kept on this device.
export const LEGACY_CHAT_KEY = 'madhyamik-focus-routine-chat-v1';
const SESSIONS_KEY = 'studyorbit-chats-v1';
const MEMORY_KEY = 'studyorbit-chat-memory-v1';
const MEMORY_META_KEY = 'studyorbit-chat-memory-meta-v1';
const MAX_SESSIONS = 30;
const MAX_MEMORY_ITEMS = 60;
// Facts every plan depends on; they are never dropped to make room.
const CORE_KEYS = new Set([
  'wake_time', 'bed_time', 'night_sleep', 'day_nap', 'total_sleep', 'class_level',
  'board', 'exam_name', 'exam_date', 'subjects', 'strong_subject', 'weak_subject',
  'school_time', 'tuition_time', 'study_hours', 'preferred_time', 'goal',
  'language', 'reply_style', 'name',
]);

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

const MAX_SESSION_MESSAGES = 60;

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
}

export interface ChatSession<M extends StoredMessage = StoredMessage> {
  id: string;
  title: string;
  topic?: string;
  /** The assistant's running notes for this chat. Kept on this device. */
  summary?: string;
  updatedAt: number;
  messages: M[];
}

export type ChatMemory = Record<string, string>;

export interface MemoryUpdate {
  set?: ChatMemory;
  remove?: string[];
}

const read = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};

const write = (key: string, value: unknown): boolean => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const isMessage = (m: unknown): m is StoredMessage => {
  if (!m || typeof m !== 'object') return false;
  const candidate = m as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.text === 'string' &&
    (candidate.role === 'user' || candidate.role === 'assistant')
  );
};

export const newSessionId = (): string =>
  `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export const sessionTitle = (messages: StoredMessage[]): string =>
  messages.find((m) => m.role === 'user')?.text.replace(/\s+/g, ' ').slice(0, 60) || 'New chat';

export function loadSessions<M extends StoredMessage = StoredMessage>(): ChatSession<M>[] {
  const raw = read(SESSIONS_KEY);
  if (Array.isArray(raw)) {
    const parsed: ChatSession<M>[] = [];
    for (const s of raw) {
      if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !Array.isArray(s.messages)) continue;
      const cleanMsgs = s.messages
        .filter(isMessage)
        .map((m: M) => ({
          ...m,
          createdAt:
            typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) && m.createdAt > 0
              ? m.createdAt
              : Date.now(),
        }));
      if (cleanMsgs.length === 0) continue;
      const updatedAt =
        typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) && s.updatedAt > 0
          ? s.updatedAt
          : cleanMsgs[cleanMsgs.length - 1].createdAt;
      const title =
        typeof s.title === 'string' && s.title.trim() ? s.title.trim() : sessionTitle(cleanMsgs);
      const topic =
        typeof s.topic === 'string' && s.topic.trim() ? s.topic.trim() : undefined;
      parsed.push({
        id: s.id,
        title,
        ...(topic ? { topic } : {}),
        ...(typeof s.summary === 'string' && s.summary.trim() ? { summary: s.summary.trim() } : {}),
        updatedAt,
        messages: cleanMsgs,
      });
    }
    return parsed.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  const legacy = read(LEGACY_CHAT_KEY);
  const messages = (Array.isArray(legacy) ? legacy.filter(isMessage) : []) as M[];
  if (messages.length === 0) return [];
  const normalizedMessages = messages.map((m) => ({
    ...m,
    createdAt:
      typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) && m.createdAt > 0
        ? m.createdAt
        : Date.now(),
  })) as M[];
  return [
    {
      id: newSessionId(),
      title: sessionTitle(normalizedMessages),
      updatedAt: normalizedMessages[normalizedMessages.length - 1].createdAt,
      messages: normalizedMessages,
    },
  ];
}

export function saveSessions<M extends StoredMessage>(sessions: ChatSession<M>[]): void {
  let keep = sessions
    .filter((s) => s.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS)
    .map((s) => ({ ...s, messages: s.messages.slice(-MAX_SESSION_MESSAGES) }));
  // When storage is full, drop the oldest chats until the rest fits.
  while (!write(SESSIONS_KEY, keep) && keep.length > 1) keep = keep.slice(0, -1);
  try {
    if (localStorage.getItem(SESSIONS_KEY) !== null) localStorage.removeItem(LEGACY_CHAT_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadMemory(): ChatMemory {
  const raw = read(MEMORY_KEY);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ChatMemory = {};
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    if (typeof rawValue !== 'string') continue;
    const value = rawValue.trim().slice(0, 200);
    if (!value) continue;
    const key = normalizeMemoryKey(rawKey);
    if (!key) continue;
    delete out[key];
    out[key] = value;
  }
  return out;
}

export const saveMemory = (memory: ChatMemory): void => {
  write(MEMORY_KEY, memory);
};

const VALID_SOURCES = new Set<MemorySource>(['user_explicit', 'manual', 'ai_inferred']);

export function loadMemoryMeta(existingMemory?: ChatMemory): ChatMemoryMeta {
  const raw = read(MEMORY_META_KEY);
  const out: ChatMemoryMeta = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [rawKey, rawEntry] of Object.entries(raw)) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
      const key = normalizeMemoryKey(rawKey);
      if (!key) continue;
      const rec = rawEntry as Record<string, unknown>;
      const source = VALID_SOURCES.has(rec.source as MemorySource)
        ? (rec.source as MemorySource)
        : 'manual';
      const updatedAt =
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
          ? rec.updatedAt
          : Date.now();
      out[key] = { source, updatedAt };
    }
  }
  // Safe migration: pre-existing memory entries without metadata are treated as confirmed manual facts
  // so AI-inferred assumptions can never silently overwrite them.
  if (existingMemory) {
    const now = Date.now();
    for (const key of Object.keys(existingMemory)) {
      const norm = normalizeMemoryKey(key);
      if (norm && !out[norm]) {
        out[norm] = { source: 'manual', updatedAt: now };
      }
    }
  }
  return out;
}

export const saveMemoryMeta = (meta: ChatMemoryMeta): void => {
  write(MEMORY_META_KEY, meta);
};

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isBlockedKey = (key: string): boolean => BLOCKED_KEYS.has(key) || key in Object.prototype;

const shortKeyHash = (raw: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
};

export function normalizeMemoryKey(rawKey: string): string {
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

export function applyMemoryUpdate(memory: ChatMemory, update: MemoryUpdate): ChatMemory {
  const next: ChatMemory = {};
  for (const [rawKey, rawValue] of Object.entries(memory)) {
    if (typeof rawValue !== 'string') continue;
    const value = rawValue.trim().slice(0, 200);
    if (!value) continue;
    const key = normalizeMemoryKey(rawKey);
    if (!key) continue;
    delete next[key];
    next[key] = value;
  }

  const normalizedSetEntries: Array<[string, string]> = [];
  const keysBeingSet = new Set<string>();
  if (update.set && typeof update.set === 'object' && !Array.isArray(update.set)) {
    for (const [rawKey, rawValue] of Object.entries(update.set)) {
      if (typeof rawValue !== 'string') continue;
      const key = normalizeMemoryKey(rawKey);
      const value = rawValue.trim().replace(/\s+/g, ' ').slice(0, 200);
      if (!key || !value) continue;
      keysBeingSet.add(key);
      normalizedSetEntries.push([key, value]);
    }
  }

  // Apply removals first, and never delete a key that is being freshly set in the same update.
  for (const rawKey of Array.isArray(update.remove) ? update.remove : []) {
    if (typeof rawKey !== 'string') continue;
    const trimmed = rawKey.trim();
    if (!trimmed || isBlockedKey(trimmed)) continue;
    const key = normalizeMemoryKey(trimmed);
    if (key && !keysBeingSet.has(key)) {
      delete next[key];
    }
    if (!isBlockedKey(trimmed) && !keysBeingSet.has(trimmed)) {
      delete next[trimmed];
    }
  }

  for (const [key, value] of normalizedSetEntries) {
    delete next[key]; // re-adding marks it as the newest
    next[key] = value;
  }

  // The oldest non-core facts make room for new ones.
  const entries = Object.entries(next);
  let excess = entries.length - MAX_MEMORY_ITEMS;
  return Object.fromEntries(entries.filter(([key]) => CORE_KEYS.has(key) || excess-- <= 0));
}

export function applyMemoryUpdateWithMeta(
  memory: ChatMemory,
  meta: ChatMemoryMeta,
  update: MemoryUpdate,
  source: MemorySource,
  now?: number
): { memory: ChatMemory; meta: ChatMemoryMeta; changedKeys: string[] } {
  return mergeMemoryWithProvenance(memory, meta, update, source, normalizeMemoryKey, {
    maxItems: MAX_MEMORY_ITEMS,
    coreKeys: CORE_KEYS,
    now,
  });
}

export function clearChatData(): void {
  try {
    [LEGACY_CHAT_KEY, SESSIONS_KEY, MEMORY_KEY, MEMORY_META_KEY].forEach((k) =>
      localStorage.removeItem(k)
    );
  } catch {
    // Ignore storage errors
  }
}
