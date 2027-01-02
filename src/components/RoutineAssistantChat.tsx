import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  CalendarDays,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  SquarePen,
  X,
} from 'lucide-react';
import { aiHeaders } from '../utils/aiAuth';
import type { DayKey, DayPlanData, ExamItem, PhaseInfo } from '../data/studySystem';
import {
  getRoutineProposalKey,
  isRoutineProposalApplied,
  isValidExceptionDate,
  type ApplyResult,
} from '../utils/scheduleExceptions';
import { Capacitor } from '@capacitor/core';
import { daysBetweenISO, formatExamLongDate } from '../utils/examPlan';
import { apiUrl } from '../utils/api';
import { PlanDaySwiper } from './PlanDaySwiper';
import { formatDayText, orderPlanDays } from '../utils/planDays';
import {
  applyMemoryUpdateWithMeta,
  extractExplicitPreferences,
  mergeChatNotes,
  newSessionId,
  sessionTitle,
  type ChatMemory,
  type ChatMemoryMeta,
  type ChatSession,
} from '../utils/chatStore';
import { MAX_AUDIO_BYTES, MAX_UPLOAD_BYTES, shrinkImage } from '../utils/upload';

export interface CitationSource {
  url: string;
  title: string;
}

export interface RoutineProposal {
  summary: string;
  days: DayPlanData[];
}

export interface MilestoneTaskProposal {
  date: string;
  time?: string;
  subject: string;
  title: string;
  duration: number;
}

export interface ExamPlanProposal {
  summary: string;
  examType: 'public' | 'local';
  confidenceNote: string;
  examName: string;
  examStartDate: string;
  exams: ExamItem[];
  phases: PhaseInfo[];
  milestoneTasks: MilestoneTaskProposal[];
  days: DayPlanData[];
}

export type VerificationStatus =
  | 'web_verified'
  | 'unverified'
  | 'search_unavailable'
  | 'local'
  | 'none';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachmentNames?: string[];
  sources?: CitationSource[];
  routineProposal?: RoutineProposal | null;
  examPlanProposal?: ExamPlanProposal | null;
  verificationStatus?: VerificationStatus;
  verificationNotice?: string;
  examPlanApplied?: boolean;
  appliedDays?: string[];
  requestedModel?: string;
  modelUsed?: string;
  didFallback?: boolean;
  fallbackReason?: string;
  validationWarnings?: string[];
  isError?: boolean;
  createdAt: number;
}

interface PendingAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'document' | 'text';
  dataBase64?: string;
  textContent?: string;
  sizeBytes: number;
}

interface RoutineAssistantChatProps {
  todayISO: string;
  currentWeeklySystem: Record<DayKey, DayPlanData>;
  scheduleExceptions?: Record<string, DayPlanData>;
  customDayKeys: DayKey[];
  sessions: ChatSession<ChatMessage>[];
  setSessions: React.Dispatch<React.SetStateAction<ChatSession<ChatMessage>[]>>;
  activeId: string;
  setActiveId: React.Dispatch<React.SetStateAction<string>>;
  memory: ChatMemory;
  setMemory: React.Dispatch<React.SetStateAction<ChatMemory>>;
  memoryMeta?: ChatMemoryMeta;
  setMemoryMeta?: React.Dispatch<React.SetStateAction<ChatMemoryMeta>>;
  examContext?: {
    examName: string;
    examStartDate: string;
    daysLeft: number;
    papers?: ExamItem[];
    secondaryCount?: number;
    secondaryExams?: Array<{
      title: string;
      date: string;
      subject: string;
      syllabus?: string;
    }>;
  };
  upcomingTasks?: Array<{
    date: string;
    time?: string;
    subject: string;
    title: string;
    done: boolean;
  }>;
  recentSessions?: Array<{
    date: string;
    subject: string;
    topic: string;
    minutes: number;
  }>;
  onApplyRoutineDays: (days: DayPlanData[]) => ApplyResult;
  onApplyExamPlan: (proposal: ExamPlanProposal) => ApplyResult;
  onResetRoutine: () => void;
  onNotify: (message: string) => void;
}

const MAX_ATTACHMENTS = 5;

const STARTER_PROMPTS = [
  {
    label: 'Board or final exam',
    prompt: 'I have upcoming final/board exams — help me build a full study plan for my class and subjects',
  },
  {
    label: 'School unit test',
    prompt: 'I have a school unit test in Math & Science next Friday — help me prepare',
  },
  {
    label: 'College or chapter test',
    prompt: 'I have a chapter test in 5 days — make a quick daily revision plan',
  },
];

const isSafeExternalUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

const readFileAsBase64 = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma !== -1 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });

const readFileAsText = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read text file.'));
    reader.readAsText(file);
  });

const formatInlineBold = (line: string, keyPrefix: string): React.ReactNode[] => {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={`${keyPrefix}-${idx}`}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={`${keyPrefix}-${idx}`}>{part}</React.Fragment>;
  });
};

const renderFormattedText = (text: string): React.ReactNode => {
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return <div key={`sp-${i}`} className="routine-chat-spacer" />;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      return (
        <div key={`li-${i}`} className="routine-chat-bullet">
          <span className="routine-chat-bullet-dot" aria-hidden="true">
            •
          </span>
          <span>{formatInlineBold(trimmed.replace(/^[-*]\s+/, ''), `li-${i}`)}</span>
        </div>
      );
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      return (
        <div key={`hd-${i}`} className="routine-chat-heading">
          {formatInlineBold(trimmed.replace(/^#{1,3}\s+/, ''), `hd-${i}`)}
        </div>
      );
    }
    return (
      <p key={`p-${i}`} className="routine-chat-para">
        {formatInlineBold(line, `p-${i}`)}
      </p>
    );
  });
};

// Short text form of a proposal, so follow-up messages still know all of its times.
const planNote = (m: ChatMessage): string | undefined => {
  const days = m.routineProposal?.days || m.examPlanProposal?.days || [];
  if (days.length === 0) return undefined;
  const perDay = Math.max(240, Math.floor(4800 / days.length));
  return days
    .map((d) =>
      `${d.date ? `${d.label} (${d.date})` : d.label}: ${d.slots.map((s) => `${s.start}${s.end ? `-${s.end}` : ''} ${s.title}`).join('; ')}`.slice(0, perDay)
    )
    .join('\n')
    .slice(0, 4900);
};

// Full plain-text form of an AI response so Copy includes any proposed plan days.
const buildAssistantCopyText = (m: ChatMessage): string => {
  const parts: string[] = [];
  if (m.text.trim()) parts.push(m.text.trim());
  const days = m.examPlanProposal?.days || m.routineProposal?.days || [];
  if (days.length > 0) {
    const header = m.examPlanProposal
      ? `${m.examPlanProposal.examName} (${m.examPlanProposal.examStartDate})`
      : m.routineProposal?.summary || 'Study Routine';
    const formattedDays = orderPlanDays(days).map((d) => formatDayText(d));
    parts.push(`${header}\n\n${formattedDays.join('\n\n')}`);
  }
  return parts.join('\n\n');
};

const RoutineAssistantChatInner: React.FC<RoutineAssistantChatProps> = ({
  todayISO,
  currentWeeklySystem,
  scheduleExceptions,
  customDayKeys,
  sessions,
  setSessions,
  activeId,
  setActiveId,
  memory,
  setMemory,
  memoryMeta,
  setMemoryMeta,
  examContext,
  upcomingTasks,
  recentSessions,
  onApplyRoutineDays,
  onApplyExamPlan,
  onResetRoutine,
  onNotify,
}) => {
  const [sendingId, setSendingId] = useState('');
  const messages = sessions.find((s) => s.id === activeId)?.messages || [];

  // Writes go to a named chat, so a late reply lands where it was asked.
  const updateChat = (
    id: string,
    change: (prev: ChatMessage[]) => ChatMessage[],
    create = false,
    meta?: { topic?: string; summary?: string }
  ) => {
    setSessions((prev) => {
      const current = prev.find((s) => s.id === id);
      if (!current && !create) return prev;
      const next = change(current?.messages || []);
      const mergedSummary = meta?.summary
        ? mergeChatNotes(current?.summary, meta.summary)
        : current?.summary;
      const session = {
        id,
        title: sessionTitle(next),
        topic: meta?.topic || current?.topic,
        ...(mergedSummary ? { summary: mergedSummary } : {}),
        updatedAt: Date.now(),
        messages: next,
      };
      return [session, ...prev.filter((s) => s.id !== id)];
    });
  };
  const setMessages = (change: (prev: ChatMessage[]) => ChatMessage[]) => {
    // Applying a plan should not move an old chat to the top of history.
    setSessions((prev) =>
      prev.map((s) => (s.id === activeId ? { ...s, messages: change(s.messages) } : s))
    );
  };
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [model, setModel] = useState<'gemini-helium' | 'gemini-3.5-flash-lite'>('gemini-helium');
  const [researchMode, setResearchMode] = useState<'auto' | 'on' | 'off'>('auto');
  const [sending, setSending] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [expandedProposals, setExpandedProposals] = useState<Record<string, boolean>>({});
  const [statusError, setStatusError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const popoverWrapRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const activeControllersRef = useRef<Set<AbortController>>(new Set());
  const sendControllerRef = useRef<AbortController | null>(null);
  const userCancelledSendRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const prevActiveIdRef = useRef(activeId);

  useEffect(() => {
    setAttachments([]);
    setStatusError('');
    setEditingMsgId(null);
    setEditingText('');
  }, [activeId]);

  useEffect(() => {
    const switchedChat = prevActiveIdRef.current !== activeId;
    prevActiveIdRef.current = activeId;
    threadEndRef.current?.scrollIntoView({
      behavior: switchedChat ? 'auto' : 'smooth',
      block: 'end',
    });
  }, [activeId, messages.length, sending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!input) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [input]);

  useEffect(() => {
    if (!settingsOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (popoverWrapRef.current && !popoverWrapRef.current.contains(event.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSettingsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [settingsOpen]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      activeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeControllersRef.current.clear();
      sendControllerRef.current = null;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  const copyMessageText = async (msgId: string, text: string) => {
    const fallbackCopy = (): boolean => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try {
        return document.execCommand('copy');
      } finally {
        document.body.removeChild(ta);
      }
    };
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      } else {
        ok = fallbackCopy();
      }
    } catch {
      ok = fallbackCopy();
    }
    if (!ok) {
      onNotify('Could not copy message');
      return;
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    setCopiedMsgId(msgId);
    onNotify('Message copied');
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedMsgId(null);
    }, 1800);
  };

  const cancelSending = () => {
    if (!sendControllerRef.current) return;
    userCancelledSendRef.current = true;
    sendControllerRef.current.abort();
  };

  const transcribeBlob = async (blob: Blob, label: string) => {
    if (blob.size > MAX_AUDIO_BYTES) {
      setStatusError('Audio file is too large. Please keep audio under 3 MB.');
      return;
    }
    setTranscribing(true);
    setStatusError('');
    try {
      const dataBase64 = await readFileAsBase64(blob);
      const rawMime = (blob.type || 'audio/webm').split(';')[0].trim().toLowerCase();
      const mimeType = rawMime === 'video/webm' ? 'audio/webm' : rawMime;
      const controller = new AbortController();
      activeControllersRef.current.add(controller);
      const timeoutId = window.setTimeout(() => controller.abort(), 55000);
      let response: Response;
      try {
        response = await fetch(apiUrl('/api/ai/transcribe'), {
          method: 'POST',
          headers: await aiHeaders(),
          body: JSON.stringify({ dataBase64, mimeType }),
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeoutId);
        activeControllersRef.current.delete(controller);
      }
      if (!mountedRef.current) return;
      const payload = await response.json().catch(() => ({}));
      if (!mountedRef.current) return;
      if (!response.ok) {
        if (typeof payload.error === 'string' && payload.error.trim()) {
          throw new Error(payload.error);
        }
        if (response.status === 413) {
          throw new Error('Audio file is too large for the server. Please use a shorter or smaller recording.');
        }
        if (response.status === 404) {
          throw new Error('The transcription API endpoint is unavailable. Please verify the backend deployment.');
        }
        if (response.status === 504 || response.status === 408) {
          throw new Error('Transcription timed out. Please try a shorter audio clip.');
        }
        throw new Error(`Could not transcribe audio (HTTP ${response.status}).`);
      }
      const transcript = typeof payload.text === 'string' ? payload.text.trim() : '';
      if (!transcript) {
        throw new Error('No speech was detected in that audio.');
      }
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
      onNotify(`Transcribed ${label}`);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Audio transcription timed out. Please try a shorter recording.'
          : err instanceof Error
            ? err.message
            : 'Audio transcription failed.';
      setStatusError(msg);
    } finally {
      if (mountedRef.current) setTranscribing(false);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    setStatusError('');

    const files = Array.from(fileList);
    event.target.value = '';
    let queuedCount = attachments.length;
    let queuedBytes = attachments.reduce((sum, a) => sum + (a.kind === 'text' ? 0 : a.sizeBytes), 0);

    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      const mime = (file.type || '').toLowerCase();

      // Audio files are transcribed into the message composer automatically
      if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|webm|aac|flac)$/.test(lowerName)) {
        await transcribeBlob(file, file.name);
        continue;
      }

      if (queuedCount >= MAX_ATTACHMENTS) {
        setStatusError(`You can attach up to ${MAX_ATTACHMENTS} files per message.`);
        break;
      }

      const inferredImageMime =
        mime.startsWith('image/')
          ? mime
          : lowerName.endsWith('.png')
            ? 'image/png'
            : lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')
              ? 'image/jpeg'
              : lowerName.endsWith('.webp')
                ? 'image/webp'
                : lowerName.endsWith('.gif')
                  ? 'image/gif'
                  : lowerName.endsWith('.heic')
                    ? 'image/heic'
                    : lowerName.endsWith('.heif')
                      ? 'image/heif'
                      : '';

      try {
        if (inferredImageMime) {
          const image = await shrinkImage(file, inferredImageMime);
          if (queuedBytes + image.blob.size > MAX_UPLOAD_BYTES) {
            setStatusError(`"${file.name}" is too big. Images and PDFs can total 2.7 MB per message.`);
            continue;
          }
          const dataBase64 = await readFileAsBase64(image.blob);
          queuedCount += 1;
          queuedBytes += image.blob.size;
          setAttachments((prev) => {
            if (prev.length >= MAX_ATTACHMENTS) return prev;
            return [
              ...prev,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                name: file.name,
                mimeType: image.mimeType,
                kind: 'image',
                dataBase64,
                sizeBytes: image.blob.size,
              },
            ];
          });
        } else if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
          if (queuedBytes + file.size > MAX_UPLOAD_BYTES) {
            setStatusError(`"${file.name}" is too big. Images and PDFs can total 2.7 MB per message.`);
            continue;
          }
          const dataBase64 = await readFileAsBase64(file);
          queuedCount += 1;
          queuedBytes += file.size;
          setAttachments((prev) => {
            if (prev.length >= MAX_ATTACHMENTS) return prev;
            return [
              ...prev,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                name: file.name,
                mimeType: 'application/pdf',
                kind: 'document',
                dataBase64,
                sizeBytes: file.size,
              },
            ];
          });
        } else if (
          mime.startsWith('text/') ||
          mime === 'application/json' ||
          /\.(txt|csv|json|md|tsv)$/.test(lowerName)
        ) {
          const textContent = (await readFileAsText(file)).slice(0, 40000);
          queuedCount += 1;
          setAttachments((prev) => {
            if (prev.length >= MAX_ATTACHMENTS) return prev;
            return [
              ...prev,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                name: file.name,
                mimeType: mime || 'text/plain',
                kind: 'text',
                textContent,
                sizeBytes: file.size,
              },
            ];
          });
        } else {
          setStatusError(
            `Unsupported file "${file.name}". Upload an image, PDF, TXT, CSV, JSON, or audio file.`
          );
        }
      } catch {
        setStatusError(`Could not read "${file.name}".`);
      }
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      mediaRecorderRef.current?.stop();
      setRecording(false);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setStatusError('Microphone recording is not supported on this device. You can upload an audio file instead.');
      return;
    }

    setStatusError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mimeType =
        typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : '';
      // Speech stays clear at 32 kbps and allows about ten minutes of recording.
      const options: MediaRecorderOptions = { audioBitsPerSecond: 32000, ...(mimeType ? { mimeType } : {}) };
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, options);
      } catch {
        recorder = new MediaRecorder(stream);
      }
      audioChunksRef.current = [];
      let recordedBytes = 0;
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
          recordedBytes += ev.data.size;
          // Stop early so what was said still fits in one upload.
          if (recordedBytes > MAX_AUDIO_BYTES * 0.95 && recorder.state === 'recording') {
            recorder.stop();
            setRecording(false);
            onNotify('Recording limit reached. Transcribing what you said.');
          }
        }
      };
      recorder.onstop = () => {
        const type = recorder.mimeType || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type });
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        if (blob.size > 0) {
          void transcribeBlob(blob, 'voice note');
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start(1000);
      setRecording(true);
    } catch (err) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      mediaRecorderRef.current = null;
      setRecording(false);
      const errName = err instanceof DOMException || err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setStatusError(
          Capacitor.isNativePlatform()
            ? 'Microphone permission was denied. To enable voice recording, go to Android Settings > Apps > StudyOrbit > Permissions > Microphone and choose Allow, or upload an audio file instead.'
            : 'Microphone permission was denied. Allow microphone access in your browser site settings, or upload an audio file instead.'
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setStatusError('No microphone was detected on this device. You can upload an audio file instead.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setStatusError('Microphone is currently in use by another app. Close it and try again, or upload an audio file instead.');
      } else {
        setStatusError('Microphone recording failed. Please check microphone access in Android Settings or upload an audio file.');
      }
    }
  };

  const sendMessage = async (
    overrideText?: string,
    options?: { retryErrorId?: string; editMessageId?: string }
  ) => {
    const isRetry = Boolean(options?.retryErrorId);
    const isEdit = Boolean(options?.editMessageId);
    const trimmed = (overrideText ?? input).trim();
    if (!isRetry && !isEdit && (!trimmed && attachments.length === 0)) return;
    if (isEdit && !trimmed) return;
    if (sending || transcribing) return;

    const currentAttachments = isRetry || isEdit ? [] : attachments;
    const attachmentNames = currentAttachments.map((a) => a.name);
    const chatId = activeId;
    const activeSession = sessions.find((s) => s.id === chatId);
    const restoreDraftText = !isRetry && !isEdit ? trimmed : '';
    let pendingUserMsgId: string | null = null;

    let nextHistory: ChatMessage[];
    if (isRetry) {
      nextHistory = messages.filter((m) => !m.isError && m.id !== options?.retryErrorId);
      if (nextHistory.length === 0) return;
      updateChat(chatId, (prev) => prev.filter((m) => m.id !== options?.retryErrorId));
    } else if (isEdit) {
      const editIdx = messages.findIndex((m) => m.id === options?.editMessageId && m.role === 'user');
      if (editIdx === -1) return;
      const updatedUserMsg: ChatMessage = {
        ...messages[editIdx],
        text: trimmed,
        createdAt: Date.now(),
      };
      nextHistory = [...messages.slice(0, editIdx).filter((m) => !m.isError), updatedUserMsg];
      updateChat(chatId, () => nextHistory);
      setEditingMsgId(null);
      setEditingText('');
    } else {
      const userMessage: ChatMessage = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        text: trimmed || 'Please create a balanced study routine from the attached file(s).',
        attachmentNames: attachmentNames.length > 0 ? attachmentNames : undefined,
        createdAt: Date.now(),
      };
      pendingUserMsgId = userMessage.id;
      nextHistory = [...messages.filter((m) => !m.isError), userMessage];
      updateChat(chatId, (prev) => [...prev, userMessage], true);
      setInput('');
      setAttachments([]);
    }

    // Deterministically extract and persist explicit student preferences immediately
    // BEFORE calling the AI so preferences survive even if the network fails or the
    // model forgets to emit a memory-json block.
    const latestUserText = isRetry
      ? nextHistory.filter((m) => m.role === 'user').slice(-1)[0]?.text || ''
      : trimmed;
    const explicitPrefs = latestUserText ? extractExplicitPreferences(latestUserText) : {};
    let effectiveMemory = memory;
    let effectiveMemoryMeta: ChatMemoryMeta = memoryMeta || {};
    if (Object.keys(explicitPrefs).length > 0) {
      const merged = applyMemoryUpdateWithMeta(
        effectiveMemory,
        effectiveMemoryMeta,
        { set: explicitPrefs },
        'user_explicit'
      );
      effectiveMemory = merged.memory;
      effectiveMemoryMeta = merged.meta;
      setMemory(merged.memory);
      setMemoryMeta?.(merged.meta);
      if (merged.changedKeys.length > 0) {
        const preview = merged.changedKeys
          .slice(0, 3)
          .map((k) => `${k.replace(/_/g, ' ')}: ${merged.memory[k]}`)
          .join(', ');
        onNotify(`Saved: ${preview}`);
      }
    }

    userCancelledSendRef.current = false;
    setSendingId(chatId);
    setStatusError('');
    setSending(true);

    try {
      const controller = new AbortController();
      sendControllerRef.current = controller;
      activeControllersRef.current.add(controller);
      const timeoutId = window.setTimeout(() => controller.abort(), 55000);
      let response: Response;
      try {
        response = await fetch(apiUrl('/api/ai/routine-chat'), {
          method: 'POST',
          headers: await aiHeaders(),
          body: JSON.stringify({
            model,
            researchMode: model === 'gemini-helium' ? researchMode : 'off',
            todayISO,
            nowTime: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
            currentRoutine: currentWeeklySystem,
            scheduleExceptions,
            customDayKeys,
            memory: effectiveMemory,
            memoryMeta: effectiveMemoryMeta,
            topic: activeSession?.topic,
            chatSummary: activeSession?.summary,
            recentTopics: sessions
              .filter((s) => s.id !== chatId && s.topic)
              .slice(0, 5)
              .map((s) => s.topic),
            recentChats: sessions
              .filter((s) => s.id !== chatId && (s.topic || s.summary || s.title))
              .slice(0, 4)
              .map((s) => ({
                title: s.title,
                topic: s.topic,
                summary: s.summary,
              })),
            examContext,
            upcomingTasks,
            recentSessions,
            messages: nextHistory.slice(-50).map((m) => ({
              role: m.role,
              text: m.text,
              attachmentNames: m.attachmentNames,
              planNote: planNote(m),
            })),
            attachments: currentAttachments.map((a) => ({
              name: a.name,
              mimeType: a.mimeType,
              kind: a.kind,
              dataBase64: a.dataBase64,
              textContent: a.textContent,
            })),
          }),
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeoutId);
        activeControllersRef.current.delete(controller);
        if (sendControllerRef.current === controller) {
          sendControllerRef.current = null;
        }
      }

      if (!mountedRef.current || userCancelledSendRef.current) return;
      const payload = await response.json().catch(() => ({}));
      if (!mountedRef.current || userCancelledSendRef.current) return;
      if (!response.ok) {
        if (typeof payload.error === 'string' && payload.error.trim()) {
          throw new Error(payload.error);
        }
        if (response.status === 413) {
          throw new Error('Attached files are too large for the server. Please upload smaller files.');
        }
        if (response.status === 404) {
          throw new Error('The AI backend endpoint is unavailable. Please verify the backend deployment.');
        }
        if (response.status === 504 || response.status === 408) {
          throw new Error('The AI request timed out. Please try again or switch to Fast mode.');
        }
        throw new Error(`Unable to generate a routine response (HTTP ${response.status}).`);
      }

      const validationWarnings = Array.isArray(payload.validationWarnings)
        ? payload.validationWarnings.filter((w: unknown): w is string => typeof w === 'string' && w.trim().length > 0)
        : [];
      const didFallback = Boolean(payload.didFallback);
      const fallbackReason =
        typeof payload.fallbackReason === 'string' && payload.fallbackReason.trim()
          ? payload.fallbackReason.trim()
          : undefined;
      const requestedModelUsed =
        typeof payload.requestedModel === 'string' ? payload.requestedModel : model;

      const assistantMessage: ChatMessage = {
        id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        text: typeof payload.reply === 'string' ? payload.reply : 'Here is your study plan update.',
        routineProposal: payload.routineProposal || null,
        examPlanProposal: payload.examPlanProposal || null,
        verificationStatus: payload.verificationStatus || 'none',
        verificationNotice:
          typeof payload.verificationNotice === 'string' ? payload.verificationNotice : undefined,
        examPlanApplied: false,
        sources: Array.isArray(payload.sources) ? payload.sources : [],
        requestedModel: requestedModelUsed,
        modelUsed: typeof payload.modelUsed === 'string' ? payload.modelUsed : model,
        didFallback,
        fallbackReason,
        validationWarnings: validationWarnings.length > 0 ? validationWarnings : undefined,
        appliedDays: [],
        createdAt: Date.now(),
      };

      // Merge confirmed user-extracted updates from server first (source: 'user_explicit'),
      // then AI-inferred updates from memory-json (source: 'ai_inferred' — never overwrites confirmed!).
      let nextMem = effectiveMemory;
      let nextMemMeta = effectiveMemoryMeta;
      const newlyChanged: string[] = [];

      if (
        payload.confirmedMemoryUpdate &&
        typeof payload.confirmedMemoryUpdate === 'object' &&
        !Array.isArray(payload.confirmedMemoryUpdate)
      ) {
        const res = applyMemoryUpdateWithMeta(
          nextMem,
          nextMemMeta,
          payload.confirmedMemoryUpdate,
          'user_explicit'
        );
        nextMem = res.memory;
        nextMemMeta = res.meta;
        newlyChanged.push(...res.changedKeys);
      }

      if (
        payload.memoryUpdate &&
        typeof payload.memoryUpdate === 'object' &&
        !Array.isArray(payload.memoryUpdate)
      ) {
        const res = applyMemoryUpdateWithMeta(
          nextMem,
          nextMemMeta,
          payload.memoryUpdate,
          'ai_inferred'
        );
        nextMem = res.memory;
        nextMemMeta = res.meta;
        newlyChanged.push(...res.changedKeys);
      }

      if (nextMem !== effectiveMemory || nextMemMeta !== effectiveMemoryMeta) {
        setMemory(nextMem);
        setMemoryMeta?.(nextMemMeta);
      }
      const uniqueChanged = Array.from(new Set(newlyChanged));
      if (uniqueChanged.length > 0 && Object.keys(explicitPrefs).length === 0) {
        const preview = uniqueChanged
          .slice(0, 3)
          .map((k) => k.replace(/_/g, ' '))
          .join(', ');
        onNotify(
          uniqueChanged.length > 3
            ? `Remembered: ${preview} +${uniqueChanged.length - 3}`
            : `Remembered: ${preview}`
        );
      }
      const nextTopic = typeof payload.topic === 'string' ? payload.topic.trim() : '';
      const summary = typeof payload.chatSummary === 'string' ? payload.chatSummary.trim() : '';
      updateChat(
        chatId,
        (prev) => [...prev, assistantMessage],
        false,
        nextTopic || summary ? { ...(nextTopic ? { topic: nextTopic } : {}), ...(summary ? { summary } : {}) } : undefined
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (userCancelledSendRef.current) {
        if (pendingUserMsgId) {
          updateChat(chatId, (prev) => prev.filter((m) => m.id !== pendingUserMsgId));
          if (restoreDraftText) setInput(restoreDraftText);
          if (currentAttachments.length > 0) setAttachments(currentAttachments);
          onNotify('Message canceled');
        } else {
          onNotify('Stopped reply');
        }
        return;
      }
      const msg =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'The AI request timed out. Please try again or switch to Fast mode.'
          : err instanceof Error
            ? err.message
            : 'Something went wrong.';
      updateChat(chatId, (prev) => [
        ...prev,
        {
          id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          text: msg,
          isError: true,
          createdAt: Date.now(),
        },
      ]);
    } finally {
      userCancelledSendRef.current = false;
      sendControllerRef.current = null;
      if (mountedRef.current) {
        setSending(false);
        setSendingId('');
      }
    }
  };

  const handleApplyProposal = (messageId: string, days: DayPlanData[]) => {
    const result = onApplyRoutineDays(days);
    if (!result.ok || result.appliedKeys.length === 0) {
      setStatusError(result.error || 'Could not apply this schedule update.');
      return;
    }
    setStatusError('');
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const merged = new Set<string>([
          ...(m.appliedDays || []),
          ...result.appliedKeys,
        ]);
        return { ...m, appliedDays: Array.from(merged) };
      })
    );
  };

  const handleApplyExamPlan = (messageId: string, proposal: ExamPlanProposal) => {
    const result = onApplyExamPlan(proposal);
    if (!result.ok) {
      setStatusError(result.error || 'Could not apply this exam plan.');
      return;
    }
    setStatusError('');
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const merged = new Set<string>([
          ...(m.appliedDays || []),
          ...result.appliedKeys,
        ]);
        return { ...m, examPlanApplied: true, appliedDays: Array.from(merged) };
      })
    );
  };

  // Puts the day's name in the composer so the student only types the change.
  const changeDay = (day: DayPlanData) => {
    setInput(`Change the ${day.date || day.label} plan: `);
    textareaRef.current?.focus();
  };

  const handleNewChat = () => {
    setActiveId(newSessionId());
    setAttachments([]);
    setStatusError('');
  };

  const activeModelLabel = model === 'gemini-helium' ? 'Balanced' : 'Fast';
  const activeResearchLabel =
    model !== 'gemini-helium' || researchMode === 'off'
      ? 'Offline'
      : researchMode === 'on'
        ? 'Web search'
        : 'Smart research';

  return (
    <div className="routine-chat-shell">
      <div className="routine-chat-topbar">
        <div className="routine-chat-selector-wrap" ref={popoverWrapRef}>
          <button
            type="button"
            className="routine-chat-selector-btn"
            aria-haspopup="menu"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <Sparkles size={15} className="routine-chat-brand-icon" aria-hidden="true" />
            <span className="routine-chat-selector-title">Study Chat</span>
            <span className="routine-chat-selector-meta">
              {activeModelLabel} · {activeResearchLabel}
            </span>
            <ChevronDown
              size={14}
              className={`routine-chat-chevron ${settingsOpen ? 'open' : ''}`}
              aria-hidden="true"
            />
          </button>

          {settingsOpen && (
            <div className="routine-chat-popover" role="menu" aria-label="Chat model and web research settings">
              <div className="routine-chat-popover-section">
                <div className="routine-chat-popover-label">Response mode</div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={model === 'gemini-helium'}
                  className={`routine-chat-popover-item ${model === 'gemini-helium' ? 'active' : ''}`}
                  onClick={() => {
                    setModel('gemini-helium');
                    setSettingsOpen(false);
                  }}
                >
                  <div className="routine-chat-popover-copy">
                    <span className="routine-chat-popover-name">Balanced</span>
                    <span className="routine-chat-popover-desc">Best quality for full exam plans</span>
                  </div>
                  {model === 'gemini-helium' && <Check size={15} className="routine-chat-popover-check" />}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={model === 'gemini-3.5-flash-lite'}
                  className={`routine-chat-popover-item ${model === 'gemini-3.5-flash-lite' ? 'active' : ''}`}
                  onClick={() => {
                    setModel('gemini-3.5-flash-lite');
                    setSettingsOpen(false);
                  }}
                >
                  <div className="routine-chat-popover-copy">
                    <span className="routine-chat-popover-name">Fast</span>
                    <span className="routine-chat-popover-desc">Quicker replies without web search</span>
                  </div>
                  {model === 'gemini-3.5-flash-lite' && <Check size={15} className="routine-chat-popover-check" />}
                </button>
              </div>

              <div className="routine-chat-popover-divider" />

              <div className="routine-chat-popover-section">
                <div className="routine-chat-popover-label">Web research</div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={model === 'gemini-helium' && researchMode === 'auto'}
                  disabled={model !== 'gemini-helium'}
                  className={`routine-chat-popover-item ${model === 'gemini-helium' && researchMode === 'auto' ? 'active' : ''}`}
                  onClick={() => {
                    setResearchMode('auto');
                    setSettingsOpen(false);
                  }}
                >
                  <div className="routine-chat-popover-copy">
                    <span className="routine-chat-popover-name">
                      <Globe size={12} /> Smart research
                    </span>
                    <span className="routine-chat-popover-desc">Searches for official public exam schedules</span>
                  </div>
                  {model === 'gemini-helium' && researchMode === 'auto' && (
                    <Check size={15} className="routine-chat-popover-check" />
                  )}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={model === 'gemini-helium' && researchMode === 'on'}
                  disabled={model !== 'gemini-helium'}
                  className={`routine-chat-popover-item ${model === 'gemini-helium' && researchMode === 'on' ? 'active' : ''}`}
                  onClick={() => {
                    setResearchMode('on');
                    setSettingsOpen(false);
                  }}
                >
                  <div className="routine-chat-popover-copy">
                    <span className="routine-chat-popover-name">Always search</span>
                    <span className="routine-chat-popover-desc">Verifies dates and facts online</span>
                  </div>
                  {model === 'gemini-helium' && researchMode === 'on' && (
                    <Check size={15} className="routine-chat-popover-check" />
                  )}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={model !== 'gemini-helium' || researchMode === 'off'}
                  className={`routine-chat-popover-item ${model !== 'gemini-helium' || researchMode === 'off' ? 'active' : ''}`}
                  onClick={() => {
                    setResearchMode('off');
                    setSettingsOpen(false);
                  }}
                >
                  <div className="routine-chat-popover-copy">
                    <span className="routine-chat-popover-name">Offline</span>
                    <span className="routine-chat-popover-desc">Uses chat and uploaded files only</span>
                  </div>
                  {(model !== 'gemini-helium' || researchMode === 'off') && (
                    <Check size={15} className="routine-chat-popover-check" />
                  )}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="routine-chat-topbar-actions">
          {customDayKeys.length > 0 && (
            <button
              type="button"
              className="routine-chat-top-btn"
              onClick={onResetRoutine}
              title="Clear saved weekly routine"
              aria-label={`Clear routine (${customDayKeys.length} day${customDayKeys.length === 1 ? '' : 's'})`}
            >
              <RotateCcw size={14} />
              <span className="routine-chat-top-btn-label">Clear ({customDayKeys.length})</span>
            </button>
          )}
          <button
            type="button"
            className="routine-chat-top-btn"
            onClick={handleNewChat}
            title="Start new chat"
            aria-label="Start new chat"
          >
            <SquarePen size={15} />
            <span className="routine-chat-top-btn-label">New chat</span>
          </button>
        </div>
      </div>

      <div className="routine-chat-thread" aria-live="polite">
        <div className="routine-chat-stream">
          {messages.length === 0 ? (
            <div className="routine-chat-empty">
              <div className="routine-chat-welcome-mark" aria-hidden="true">
                <Sparkles size={22} />
              </div>
              <h2 className="routine-chat-empty-title">How can I plan your studies?</h2>
              <p className="routine-chat-empty-sub">
                Tell me your class, exam dates, or subjects — or upload your timetable or voice note.
              </p>
              <div className="routine-chat-starters">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="routine-chat-starter-btn"
                    onClick={() => void sendMessage(item.prompt)}
                  >
                    <span className="routine-chat-starter-label">{item.label}</span>
                    <span className="routine-chat-starter-text">{item.prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`routine-chat-msg ${msg.role} ${msg.isError ? 'error' : ''}`}
              >
                {msg.role === 'assistant' && (
                  <div className="routine-chat-avatar" aria-hidden="true">
                    <Sparkles size={14} />
                  </div>
                )}
                <div className="routine-chat-bubble">
                  {msg.attachmentNames && msg.attachmentNames.length > 0 && (
                    <div className="routine-chat-msg-files">
                      {msg.attachmentNames.map((name, idx) => (
                        <span key={`${msg.id}-att-${idx}`} className="routine-chat-file-tag">
                          <Paperclip size={11} /> {name}
                        </span>
                      ))}
                    </div>
                  )}
                  {editingMsgId === msg.id ? (
                    <div className="routine-chat-edit-wrap">
                      <textarea
                        className="routine-chat-edit-input"
                        rows={2}
                        value={editingText}
                        autoFocus
                        onChange={(e) => setEditingText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setEditingMsgId(null);
                            setEditingText('');
                          } else if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void sendMessage(editingText, { editMessageId: msg.id });
                          }
                        }}
                        aria-label="Edit message"
                      />
                      <div className="routine-chat-edit-actions">
                        <button
                          type="button"
                          className="small-btn"
                          onClick={() => {
                            setEditingMsgId(null);
                            setEditingText('');
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="primary-btn small-btn"
                          disabled={!editingText.trim() || sending || transcribing}
                          onClick={() => void sendMessage(editingText, { editMessageId: msg.id })}
                        >
                          Save & send
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="routine-chat-msg-text">{renderFormattedText(msg.text)}</div>
                      {msg.role === 'user' && (
                        <div className="routine-chat-msg-actions">
                          <button
                            type="button"
                            className="routine-chat-action-btn"
                            disabled={sending || transcribing}
                            onClick={() => {
                              setEditingMsgId(msg.id);
                              setEditingText(msg.text);
                            }}
                            aria-label="Edit message"
                            title="Edit message"
                          >
                            <Pencil size={13} />
                            <span>Edit</span>
                          </button>
                        </div>
                      )}
                      {msg.role === 'assistant' && !msg.isError && (
                        <div className="routine-chat-msg-actions">
                          <button
                            type="button"
                            className="routine-chat-action-btn"
                            onClick={() => void copyMessageText(msg.id, buildAssistantCopyText(msg))}
                            aria-label={copiedMsgId === msg.id ? 'Copied' : 'Copy response'}
                            title="Copy response"
                          >
                            {copiedMsgId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                            <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {msg.isError && !sending && (
                    <button
                      type="button"
                      className="small-btn routine-chat-retry-btn"
                      onClick={() => void sendMessage(undefined, { retryErrorId: msg.id })}
                    >
                      <RotateCcw size={13} /> Retry
                    </button>
                  )}

                  {msg.didFallback && (
                    <div className="routine-chat-verify-notice">
                      <AlertTriangle size={12} />
                      <span>
                        {msg.fallbackReason ||
                          `Fallback used: replied with Fast mode instead of Balanced.`}
                      </span>
                      {!sending && (
                        <button
                          type="button"
                          className="small-btn"
                          onClick={() => {
                            const idx = messages.findIndex((item) => item.id === msg.id);
                            const prevUser =
                              idx > 0
                                ? messages
                                    .slice(0, idx)
                                    .reverse()
                                    .find((item) => item.role === 'user')
                                : undefined;
                            if (prevUser) {
                              setModel('gemini-helium');
                              void sendMessage(prevUser.text, { editMessageId: prevUser.id });
                            }
                          }}
                        >
                          Retry Balanced
                        </button>
                      )}
                    </div>
                  )}

                  {msg.verificationNotice && (
                  <div className="routine-chat-verify-notice">
                    <AlertTriangle size={12} />
                    <span>{msg.verificationNotice}</span>
                  </div>
                )}

                {msg.validationWarnings && msg.validationWarnings.length > 0 && (
                  <div className="routine-chat-verify-notice">
                    <AlertTriangle size={12} />
                    <span>
                      Schedule check: {msg.validationWarnings.slice(0, 2).join(' ')}
                    </span>
                  </div>
                )}

                {msg.sources && msg.sources.length > 0 && (
                  <div className="routine-chat-sources">
                    <div className="routine-chat-sources-label">Verified web sources</div>
                    <div className="routine-chat-sources-list">
                      {msg.sources
                        .filter((src) => isSafeExternalUrl(src.url))
                        .map((src) => (
                          <a
                            key={src.url}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="routine-chat-source-link"
                          >
                            {src.title} <ExternalLink size={10} />
                          </a>
                        ))}
                    </div>
                  </div>
                )}

                {msg.examPlanProposal && (() => {
                  const ep = msg.examPlanProposal;
                  const isExpanded = Boolean(expandedProposals[msg.id]);
                  const rawDaysLeft = daysBetweenISO(todayISO, ep.examStartDate);
                  const daysLeft = Math.max(0, rawDaysLeft);
                  const status = msg.verificationStatus || 'none';
                  const isVerified = status === 'web_verified';
                  const isLocal = ep.examType === 'local';
                  const curSecondary = examContext?.secondaryCount ?? 0;

                  return (
                    <div className="routine-proposal-card exam-plan-proposal-card">
                      <div className="routine-proposal-head">
                        <div>
                          <div className="routine-proposal-title exam-plan-proposal-badge-row">
                            <span className="exam-plan-proposal-kicker">
                              <CalendarDays size={12} />{' '}
                              {isLocal ? 'Secondary Test Plan' : 'Complete Exam Plan'}
                            </span>
                            <span
                              className={`exam-verify-pill ${
                                isVerified ? 'verified' : isLocal ? 'local' : 'tentative'
                              }`}
                            >
                              {isVerified ? (
                                <>
                                  <ShieldCheck size={11} /> Verified via web
                                </>
                              ) : isLocal ? (
                                'Local / School test'
                              ) : (
                                <>
                                  <AlertTriangle size={11} /> Verify dates
                                </>
                              )}
                            </span>
                          </div>
                          <div className="routine-proposal-summary">
                            <strong>{ep.examName}</strong> · Starts{' '}
                            {formatExamLongDate(ep.examStartDate)} (
                            {rawDaysLeft < 0
                              ? 'past date'
                              : `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`}
                            )
                          </div>
                          <div className="exam-plan-proposal-note">{ep.confidenceNote}</div>
                        </div>
                        <button
                          type="button"
                          className="routine-proposal-toggle"
                          onClick={() =>
                            setExpandedProposals((prev) => ({
                              ...prev,
                              [msg.id]: !prev[msg.id],
                            }))
                          }
                        >
                          {isExpanded ? 'Hide details' : 'Preview plan'}
                        </button>
                      </div>

                      <div className="diff-grid" aria-label="Comparison of current and proposed plan">
                        <div className="diff-col current">
                          <div className="diff-col-label">Current</div>
                          {isLocal ? (
                            <>
                              <div className="diff-item">
                                <span className="diff-key">Main exam</span>
                                <span className="diff-val diff-protected">
                                  {examContext?.examName || 'None yet'}
                                  {examContext?.examName ? ' (kept)' : ''}
                                </span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Secondary tests</span>
                                <span className="diff-val">{curSecondary}</span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Daily routine</span>
                                <span className="diff-val">Unchanged</span>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="diff-item">
                                <span className="diff-key">Exam</span>
                                <span className="diff-val">
                                  {examContext?.examName || 'None yet'}
                                </span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Start date</span>
                                <span className="diff-val">
                                  {examContext?.examStartDate || '—'}
                                </span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Countdown</span>
                                <span className="diff-val">
                                  {examContext?.examStartDate
                                    ? `${examContext.daysLeft}d left · ${examContext.papers?.length ?? 0} papers`
                                    : 'Not set yet'}
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                        <div className="diff-col proposed">
                          <div className="diff-col-label">
                            {isLocal ? 'Will Add' : 'Proposed'}
                          </div>
                          {isLocal ? (
                            <>
                              <div className="diff-item">
                                <span className="diff-key">Secondary test</span>
                                <span className="diff-val">{ep.examName}</span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Secondary tests</span>
                                <span className="diff-val diff-changed">
                                  {msg.examPlanApplied
                                    ? `${curSecondary} (added)`
                                    : `${curSecondary + 1} (+1 test)`}
                                </span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Milestones</span>
                                <span className="diff-val">
                                  +{ep.milestoneTasks.length} tasks added
                                </span>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="diff-item">
                                <span className="diff-key">Exam</span>
                                <span className="diff-val diff-changed">{ep.examName}</span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Start date</span>
                                <span className="diff-val diff-changed">{ep.examStartDate}</span>
                              </div>
                              <div className="diff-item">
                                <span className="diff-key">Countdown</span>
                                <span className="diff-val diff-changed">
                                  {rawDaysLeft < 0 ? 'Past date' : `${daysLeft}d left`} · {ep.exams.length} papers
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="exam-plan-proposal-stats">
                        <span>{ep.exams.length} paper{ep.exams.length === 1 ? '' : 's'}</span>
                        {!isLocal && ep.phases.length > 0 && (
                          <span>{ep.phases.length} phase{ep.phases.length === 1 ? '' : 's'}</span>
                        )}
                        {ep.milestoneTasks.length > 0 && (
                          <span>{ep.milestoneTasks.length} milestones</span>
                        )}
                        {isLocal && ep.days.some((d) => isValidExceptionDate(d.date)) && (
                          <span>
                            {ep.days.filter((d) => isValidExceptionDate(d.date)).length} dated prep day
                            {ep.days.filter((d) => isValidExceptionDate(d.date)).length === 1 ? '' : 's'}
                          </span>
                        )}
                        {!isLocal && ep.days.length > 0 && (
                          <span>{ep.days.length} routine day{ep.days.length === 1 ? '' : 's'}</span>
                        )}
                      </div>

                      <div className="exam-plan-papers-preview">
                        {ep.exams.map((paper, idx) => (
                          <div key={`${idx}-${paper.date}-${paper.subject}`} className="exam-plan-preview-chip">
                            <span className="exam-plan-preview-date">{paper.date.slice(5)}</span>
                            <span className="exam-plan-preview-subj">{paper.subject}</span>
                          </div>
                        ))}
                      </div>

                      {isExpanded && (
                        <div className="exam-plan-expanded-details">
                          {ep.phases.length > 0 && (
                            <div className="exam-plan-expanded-group">
                              <div className="exam-plan-expanded-label">Study roadmap</div>
                              {ep.phases.map((ph, idx) => (
                                <div key={`${idx}-${ph.phase}-${ph.title}`} className="routine-proposal-slot">
                                  <span className="routine-proposal-slot-time">
                                    Phase {ph.phase} · {ph.period}
                                  </span>
                                  <span className="routine-proposal-slot-title">
                                    {ph.title} — {ph.mission}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                          {ep.milestoneTasks.length > 0 && (
                            <div className="exam-plan-expanded-group">
                              <div className="exam-plan-expanded-label">Planner milestones</div>
                              {ep.milestoneTasks.slice(0, 8).map((t, idx) => (
                                <div key={`${t.date}-${idx}`} className="routine-proposal-slot">
                                  <span className="routine-proposal-slot-time">{t.date}</span>
                                  <span className="routine-proposal-slot-title">
                                    {t.subject}: {t.title}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}


                      {ep.days.length > 0 && (
                        <>
                          <PlanDaySwiper
                            days={ep.days}
                            todayISO={todayISO}
                            onChangeDay={changeDay}
                            onNotify={onNotify}
                          />
                          {ep.days.length === 1 && (
                            <div className="routine-proposal-day-meta">
                              Only {ep.days[0].label} is in this saved plan — ask for all 7 days to get the full week.
                            </div>
                          )}
                        </>
                      )}

                      <div className="routine-proposal-actions">
                        <button
                          type="button"
                          className={`primary-btn routine-proposal-apply-btn ${msg.examPlanApplied ? 'applied' : ''}`}
                          disabled={Boolean(msg.examPlanApplied)}
                          onClick={() => handleApplyExamPlan(msg.id, ep)}
                        >
                          {msg.examPlanApplied ? (
                            <>
                              <Check size={14} />{' '}
                              {isLocal ? 'Added to secondary tests' : 'Applied across app'}
                            </>
                          ) : isLocal ? (
                            'Add as secondary test (keep main exam)'
                          ) : (
                            'Apply full exam plan to app'
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {msg.routineProposal && msg.routineProposal.days.length > 0 && (() => {
                  const proposal = msg.routineProposal;
                  const appliedSet = new Set(msg.appliedDays || []);
                  const allApplied = proposal.days.every((d) =>
                    isRoutineProposalApplied(msg.appliedDays, d)
                  );
                  const formatProposalDate = (iso: string) =>
                    new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IN', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                      timeZone: 'UTC',
                    });

                  return (
                    <div className="routine-proposal-card">
                      <div className="routine-proposal-head">
                        <div>
                          <div className="routine-proposal-title">Suggested Routine</div>
                          <div className="routine-proposal-summary">{proposal.summary}</div>
                        </div>
                      </div>

                      <PlanDaySwiper
                        days={proposal.days}
                        todayISO={todayISO}
                        onChangeDay={changeDay}
                        onNotify={onNotify}
                        currentNote={(day) => {
                          const current =
                            day.date && scheduleExceptions?.[day.date]
                              ? scheduleExceptions[day.date]
                              : currentWeeklySystem[day.key];
                          return `Saved: ${current?.slots.length ?? 0} blocks · ${current?.selfStudyTarget || '—'} → new: ${day.slots.length} blocks`;
                        }}
                        renderAction={(day) => {
                          if (proposal.days.length === 1) return null;
                          const isApplied = appliedSet.has(getRoutineProposalKey(day));
                          return (
                            <button
                              type="button"
                              className={`small-btn ${isApplied ? 'applied' : ''}`}
                              onClick={() => handleApplyProposal(msg.id, [day])}
                            >
                              {isApplied ? (
                                <>
                                  <Check size={14} /> Applied
                                </>
                              ) : (
                                `Apply ${day.shortLabel}`
                              )}
                            </button>
                          );
                        }}
                      />

                      <div className="routine-proposal-actions">
                        <button
                          type="button"
                          className={`primary-btn routine-proposal-apply-btn ${allApplied ? 'applied' : ''}`}
                          onClick={() => handleApplyProposal(msg.id, proposal.days)}
                        >
                          {allApplied ? (
                            <>
                              <Check size={14} /> Applied to routine
                            </>
                          ) : proposal.days.length === 1 && isValidExceptionDate(proposal.days[0].date) ? (
                            `Apply for ${formatProposalDate(proposal.days[0].date)} only`
                          ) : proposal.days.length === 1 ? (
                            `Apply ${proposal.days[0].label} routine`
                          ) : (
                            `Apply all ${proposal.days.length} updates`
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          ))
        )}

          {sending && sendingId === activeId && (
            <div className="routine-chat-msg assistant">
              <div className="routine-chat-avatar" aria-hidden="true">
                <Sparkles size={14} />
              </div>
              <div className="routine-chat-bubble routine-chat-typing">
                <Loader2 size={14} className="routine-chat-spin" />
                <span>
                  {model === 'gemini-helium'
                    ? 'Understanding your message & memory…'
                    : 'Replying quickly…'}
                </span>
              </div>
            </div>
          )}
          <div ref={threadEndRef} />
        </div>
      </div>

      <div className="routine-chat-dock">
        <div className="routine-chat-dock-inner">
          {statusError && (
            <div className="routine-chat-inline-error" role="alert">
              <span>{statusError}</span>
              <button
                type="button"
                className="routine-chat-error-close"
                onClick={() => setStatusError('')}
                aria-label="Dismiss error"
              >
                <X size={13} />
              </button>
            </div>
          )}

          <div className="routine-chat-composer">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,application/pdf,.txt,.csv,.json,.md,.tsv,audio/*"
              className="hidden"
              aria-label="Upload timetable or audio file"
              onChange={handleFileChange}
            />

            {attachments.length > 0 && (
              <div className="routine-chat-attachments">
                {attachments.map((att) => (
                  <div key={att.id} className="routine-chat-att-chip">
                    {att.kind === 'image' ? <ImageIcon size={12} /> : <FileText size={12} />}
                    <span className="routine-chat-att-name">{att.name}</span>
                    <button
                      type="button"
                      className="routine-chat-att-remove"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      aria-label={`Remove ${att.name}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {transcribing && (
              <div className="routine-chat-transcribing">
                <Loader2 size={13} className="routine-chat-spin" />
                <span>Transcribing audio…</span>
              </div>
            )}

            <textarea
              ref={textareaRef}
              className="routine-chat-input"
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder={
                recording
                  ? 'Recording voice note… tap stop when finished'
                  : 'Ask about any exam, test, or routine…'
              }
              disabled={sending}
            />

            <div className="routine-chat-composer-bar">
              <div className="routine-chat-composer-left">
                <button
                  type="button"
                  className="routine-chat-tool-btn"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={sending || transcribing}
                  title="Attach image, PDF, text, CSV, JSON, or audio file"
                  aria-label="Attach file"
                >
                  <Plus size={18} />
                </button>
                <button
                  type="button"
                  className={`routine-chat-tool-btn ${recording ? 'recording' : ''}`}
                  onClick={() => void toggleRecording()}
                  disabled={sending || transcribing}
                  title={recording ? 'Stop recording and transcribe' : 'Record voice note'}
                  aria-label={recording ? 'Stop recording' : 'Record voice note'}
                >
                  {recording ? <Square size={14} /> : <Mic size={17} />}
                </button>
              </div>
              {sending && sendingId === activeId ? (
                <button
                  type="button"
                  className="routine-chat-send-btn routine-chat-cancel-btn"
                  onClick={cancelSending}
                  aria-label="Cancel sending"
                  title="Cancel sending"
                >
                  <Square size={13} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  className="routine-chat-send-btn"
                  onClick={() => void sendMessage()}
                  disabled={sending || transcribing || (!input.trim() && attachments.length === 0)}
                  aria-label="Send message"
                >
                  <ArrowUp size={18} />
                </button>
              )}
            </div>
          </div>

          <div className="routine-chat-hint">
            Supports images, PDFs, TXT/CSV/JSON timetables, and voice notes. Double-check official dates.
          </div>
        </div>
      </div>
    </div>
  );
};

export const RoutineAssistantChat = React.memo(RoutineAssistantChatInner);
