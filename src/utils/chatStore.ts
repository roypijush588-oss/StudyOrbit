// Chat history and the student's saved preferences, kept on this device.
export const LEGACY_CHAT_KEY = 'madhyamik-focus-routine-chat-v1';
const SESSIONS_KEY = 'studyorbit-chats-v1';
const MEMORY_KEY = 'studyorbit-chat-memory-v1';
const MAX_SESSIONS = 30;
const MAX_MEMORY_ITEMS = 30;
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
    return raw
      .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
      .map((s) => ({ ...s, messages: s.messages.filter(isMessage) }));
  }
  const legacy = read(LEGACY_CHAT_KEY);
  const messages = (Array.isArray(legacy) ? legacy.filter(isMessage) : []) as M[];
  if (messages.length === 0) return [];
  return [
    {
      id: newSessionId(),
      title: sessionTitle(messages),
      updatedAt: messages[messages.length - 1].createdAt || Date.now(),
      messages,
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

export function applyMemoryUpdate(memory: ChatMemory, update: MemoryUpdate): ChatMemory {
  const next = { ...memory, ...(update.set || {}) };
  for (const key of update.remove || []) delete next[key];
  // The oldest facts make room for new ones.
  return Object.fromEntries(Object.entries(next).slice(-MAX_MEMORY_ITEMS));
}

export function clearChatData(): void {
  try {
    [LEGACY_CHAT_KEY, SESSIONS_KEY, MEMORY_KEY].forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
}
