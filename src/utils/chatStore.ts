// Chat history and the student's saved preferences, kept on this device.
export const LEGACY_CHAT_KEY = 'madhyamik-focus-routine-chat-v1';
const SESSIONS_KEY = 'studyorbit-chats-v1';
const MEMORY_KEY = 'studyorbit-chat-memory-v1';
const MAX_SESSIONS = 30;
const MAX_MEMORY_ITEMS = 60;
// Facts every plan depends on; they are never dropped to make room.
const CORE_KEYS = new Set([
  'wake_time', 'bed_time', 'night_sleep', 'day_nap', 'total_sleep', 'class_level',
  'board', 'weak_subject', 'goal', 'language', 'reply_style',
]);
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

const isMessage = (m: any): boolean =>
  Boolean(m) &&
  typeof m.id === 'string' &&
  typeof m.text === 'string' &&
  (m.role === 'user' || m.role === 'assistant');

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
        ...(typeof s.summary === 'string' && s.summary ? { summary: s.summary } : {}),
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
  return Object.fromEntries(
    Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')
  );
}

export const saveMemory = (memory: ChatMemory): void => {
  write(MEMORY_KEY, memory);
};

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isBlockedKey = (key: string): boolean => BLOCKED_KEYS.has(key) || key in Object.prototype;

export function applyMemoryUpdate(memory: ChatMemory, update: MemoryUpdate): ChatMemory {
  const next: ChatMemory = { ...memory };
  if (update.set && typeof update.set === 'object' && !Array.isArray(update.set)) {
    for (const [rawKey, rawValue] of Object.entries(update.set)) {
      const key = rawKey.trim().slice(0, 40);
      if (!key || isBlockedKey(key) || typeof rawValue !== 'string') continue;
      const value = rawValue.trim().slice(0, 200);
      if (!value) continue;
      delete next[key]; // re-adding marks it as the newest
      next[key] = value;
    }
  }
  for (const rawKey of Array.isArray(update.remove) ? update.remove : []) {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (key && !isBlockedKey(key)) delete next[key];
  }
  // The oldest facts make room for new ones.
  const entries = Object.entries(next);
  let excess = entries.length - MAX_MEMORY_ITEMS;
  return Object.fromEntries(entries.filter(([key]) => CORE_KEYS.has(key) || excess-- <= 0));
}

export function clearChatData(): void {
  try {
    [LEGACY_CHAT_KEY, SESSIONS_KEY, MEMORY_KEY].forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
}
