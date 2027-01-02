import type { ChatMemory, ChatMemoryMeta, ChatSession, StoredMessage } from './chatStore';
import { createEmptyAppState, normalizeAppState, type AppState } from './storage';

export const CLOUD_OWNER_KEY = 'studyorbit-cloud-owner-uid';
const ACCOUNT_STATE_PREFIX = 'studyorbit-account-state-v1:';
const ACCOUNT_MEMORY_PREFIX = 'studyorbit-account-memory-v1:';
const ACCOUNT_MEMORY_META_PREFIX = 'studyorbit-account-memory-meta-v1:';
const ACCOUNT_CHATS_PREFIX = 'studyorbit-account-chats-v1:';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const getDefaultStorage = (): StorageLike | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

export type AccountTransition = 'same' | 'claim_local' | 'switch_account';

export function planAccountTransition(params: {
  previousOwnerUid: string | null;
  nextUid: string;
}): AccountTransition {
  const prev = (params.previousOwnerUid || '').trim();
  const next = params.nextUid.trim();
  if (!prev) return 'claim_local';
  if (prev === next) return 'same';
  return 'switch_account';
}

export function getStoredCloudOwnerUid(storage: StorageLike | null = getDefaultStorage()): string | null {
  if (!storage) return null;
  try {
    const val = storage.getItem(CLOUD_OWNER_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function setStoredCloudOwnerUid(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(CLOUD_OWNER_KEY, uid.trim());
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredCloudOwnerUid(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(CLOUD_OWNER_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface AccountSnapshot<M extends StoredMessage = StoredMessage> {
  state: AppState;
  memory: ChatMemory;
  memoryMeta?: ChatMemoryMeta;
  sessions: ChatSession<M>[];
}

export function stashAccountSnapshot<M extends StoredMessage>(
  uid: string,
  snapshot: AccountSnapshot<M>,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !uid.trim()) return;
  const safeUid = uid.trim();
  try {
    storage.setItem(`${ACCOUNT_STATE_PREFIX}${safeUid}`, JSON.stringify(snapshot.state));
    storage.setItem(`${ACCOUNT_MEMORY_PREFIX}${safeUid}`, JSON.stringify(snapshot.memory));
    if (snapshot.memoryMeta) {
      storage.setItem(`${ACCOUNT_MEMORY_META_PREFIX}${safeUid}`, JSON.stringify(snapshot.memoryMeta));
    }
    storage.setItem(`${ACCOUNT_CHATS_PREFIX}${safeUid}`, JSON.stringify(snapshot.sessions));
  } catch {
    // Best-effort stash; cloud copy remains authoritative when online.
  }
}

export function loadAccountSnapshot<M extends StoredMessage = StoredMessage>(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): AccountSnapshot<M> | null {
  if (!storage || !uid.trim()) return null;
  const safeUid = uid.trim();
  try {
    const rawState = storage.getItem(`${ACCOUNT_STATE_PREFIX}${safeUid}`);
    const rawMem = storage.getItem(`${ACCOUNT_MEMORY_PREFIX}${safeUid}`);
    const rawMemMeta = storage.getItem(`${ACCOUNT_MEMORY_META_PREFIX}${safeUid}`);
    const rawChats = storage.getItem(`${ACCOUNT_CHATS_PREFIX}${safeUid}`);
    if (rawState === null && rawMem === null && rawChats === null) {
      return null;
    }

    const parsedState = rawState ? normalizeAppState(JSON.parse(rawState)) : null;
    const parsedMem = rawMem ? JSON.parse(rawMem) : {};
    const memory: ChatMemory =
      parsedMem && typeof parsedMem === 'object' && !Array.isArray(parsedMem)
        ? Object.fromEntries(
            Object.entries(parsedMem).filter((e): e is [string, string] => typeof e[1] === 'string')
          )
        : {};

    let memoryMeta: ChatMemoryMeta | undefined;
    if (rawMemMeta) {
      const parsedMeta = JSON.parse(rawMemMeta);
      if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) {
        memoryMeta = parsedMeta as ChatMemoryMeta;
      }
    }

    const parsedChats = rawChats ? JSON.parse(rawChats) : [];
    const sessions: ChatSession<M>[] = Array.isArray(parsedChats)
      ? parsedChats
          .filter(
            (s): s is ChatSession<M> =>
              Boolean(s) && typeof s === 'object' && typeof s.id === 'string' && Array.isArray(s.messages)
          )
          .filter((s) => s.messages.length > 0)
      : [];

    return {
      state: parsedState || createEmptyAppState(),
      memory,
      ...(memoryMeta ? { memoryMeta } : {}),
      sessions,
    };
  } catch {
    return null;
  }
}

export function mergeChatSessions<M extends StoredMessage>(
  base: ChatSession<M>[],
  extra: ChatSession<M>[],
  maxSessions = 30,
  maxMessages = 60
): ChatSession<M>[] {
  const byId = new Map<string, ChatSession<M>>();
  for (const s of [...base, ...extra]) {
    if (!s || !s.id || !Array.isArray(s.messages) || s.messages.length === 0) continue;
    const prev = byId.get(s.id);
    if (!prev || s.updatedAt >= prev.updatedAt) {
      byId.set(s.id, {
        ...s,
        // Cloud copies do not store chat notes, so keep whichever copy has them.
        ...(!s.summary && prev?.summary ? { summary: prev.summary } : {}),
        ...(!s.topic && prev?.topic ? { topic: prev.topic } : {}),
        messages: s.messages.slice(-maxMessages),
      });
    } else if (!prev.summary && s.summary) {
      byId.set(s.id, {
        ...prev,
        summary: s.summary,
        ...(!prev.topic && s.topic ? { topic: s.topic } : {}),
      });
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, maxSessions);
}
